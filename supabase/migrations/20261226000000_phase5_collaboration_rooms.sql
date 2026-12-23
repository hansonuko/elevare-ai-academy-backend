-- Phase 5 — Collaboration Rooms (docs/01-blueprint.md §3.7). Every Team Lead (a referrer
-- with ≥1 *paid* direct referral — docs/05-security-and-compliance.md §1's definition) gets
-- a shared `referral_branch` room; `project` rooms are ad hoc, admin-created (mentors don't
-- exist as a role yet, so "mentor-assigned capstone team" rooms are admin-created for now).
--
-- Realtime is Supabase Realtime (Presence + Broadcast + Postgres Changes) straight from the
-- browser — no custom WebSocket infra (docs/02-architecture-and-stack.md). That means the
-- frontend's own Supabase client (anon key + the user's session JWT, never the service role
-- key) subscribes directly to Postgres Changes on room_messages/room_tasks, so those two
-- tables need real SELECT RLS policies for `authenticated` — every other write in this phase
-- still goes through the Worker's service-role client, same as every table before this one.

-- rooms --------------------------------------------------------------------------------------

create table rooms (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('referral_branch', 'project')),
  name text not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- One referral_branch room per referrer — ensure_referral_branch_room below relies on this
-- to stay a safe get-or-create even if it's ever called concurrently for the same referrer.
create unique index rooms_referral_branch_owner_idx on rooms(owner_id) where type = 'referral_branch';

alter table rooms enable row level security;

-- room_members -------------------------------------------------------------------------------

create table room_members (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  unique (room_id, user_id)
);

create index room_members_user_id_idx on room_members(user_id);

alter table room_members enable row level security;

-- A member reading their own membership rows is what makes the subquery-based policies
-- below ("which rooms/messages/tasks belong to a room *I'm* in") resolve correctly under
-- RLS — same pattern Phase 4's wallet_transactions policy uses via wallets
-- (`wallet_id in (select id from wallets where user_id = auth.uid())`).
create policy "members read their own membership rows"
  on room_members for select
  using (user_id = auth.uid());

create policy "members read a room's full member list"
  on rooms for select
  using (id in (select room_id from room_members where user_id = auth.uid()));

-- room_messages --------------------------------------------------------------------------------
--
-- Realtime via Postgres Changes on this table (frontend subscribes directly, filtered by
-- room_id) plus a Presence/Broadcast channel per room for online members and typing
-- indicators — neither of those touch Postgres at all, so there's nothing to model for them
-- here.

create table room_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index room_messages_room_id_idx on room_messages(room_id, created_at);

alter table room_messages enable row level security;

create policy "members read messages in their rooms"
  on room_messages for select
  using (room_id in (select room_id from room_members where user_id = auth.uid()));

alter publication supabase_realtime add table room_messages;

-- room_tasks -----------------------------------------------------------------------------------
--
-- Lightweight kanban (docs/01-blueprint.md §3.7: "lightweight" is load-bearing — status
-- moves are a button/select, not a drag-and-drop library). Realtime-enabled for the same
-- reason as messages: a task another member moves should update live without a manual
-- refresh.

create table room_tasks (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  assignee_id uuid references auth.users(id) on delete set null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index room_tasks_room_id_idx on room_tasks(room_id);

create trigger room_tasks_set_updated_at
  before update on room_tasks
  for each row execute function set_updated_at();

alter table room_tasks enable row level security;

create policy "members read tasks in their rooms"
  on room_tasks for select
  using (room_id in (select room_id from room_members where user_id = auth.uid()));

alter publication supabase_realtime add table room_tasks;

-- room_files -----------------------------------------------------------------------------------
--
-- The shared file/resource shelf. Uploaded via the Worker (Cloudinary signed raw upload,
-- reusing lib/cloudinary-upload.ts — the same pattern certificate PDFs already use, not a
-- new storage provider), listed via a plain Worker GET. No realtime needed here: unlike chat
-- or a kanban board, a new file showing up a page-load late isn't disruptive enough to
-- justify a live subscription.

create table room_files (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  filename text not null,
  url text not null,
  content_type text not null,
  size_bytes bigint not null,
  created_at timestamptz not null default now()
);

create index room_files_room_id_idx on room_files(room_id, created_at);

alter table room_files enable row level security;

create policy "members read files in their rooms"
  on room_files for select
  using (room_id in (select room_id from room_members where user_id = auth.uid()));

-- All inserts/updates/deletes above happen exclusively through the Worker's service-role
-- client — no insert/update/delete policies for authenticated/anon, matching every other
-- table's write pattern in this project. The SELECT policies exist specifically so the
-- frontend's own (anon-key + user-JWT) Realtime subscriptions and direct reads only ever see
-- rooms the current user actually belongs to.

-- ensure_referral_branch_room ------------------------------------------------------------------
--
-- Get-or-create for a referrer's referral_branch room, plus a membership sync: every direct
-- referral (any status, not just paid — the room is partly how an unpaid referral gets
-- mentored into paying, so it shouldn't be gated the same way the room's *existence* is).
-- A no-op, not an error, when the referrer isn't a Team Lead yet (no paid referral) — called
-- from two places in the Worker: after a referral's own `/referrals/verify` call (syncs a
-- *new* referral into an *already-existing* room) and after a `charge.success` webhook marks
-- a referral paid (the only place a room's *first* creation actually happens, since that's
-- the moment Team Lead status is first reached). See docs/08-session-handoff.md for why both
-- call sites are needed, not just one.
create or replace function ensure_referral_branch_room(p_referrer_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room_id uuid;
  v_has_paid_referral boolean;
  v_referrer_name text;
begin
  select exists(
    select 1 from referrals where referrer_id = p_referrer_id and status = 'paid'
  ) into v_has_paid_referral;

  if not v_has_paid_referral then
    return null;
  end if;

  select id into v_room_id from rooms where owner_id = p_referrer_id and type = 'referral_branch';

  if v_room_id is null then
    select coalesce(full_name, email, 'Team Lead') into v_referrer_name
      from profiles where id = p_referrer_id;

    insert into rooms (type, name, owner_id)
    values ('referral_branch', v_referrer_name || '''s Team', p_referrer_id)
    returning id into v_room_id;
  end if;

  insert into room_members (room_id, user_id)
  values (v_room_id, p_referrer_id)
  on conflict (room_id, user_id) do nothing;

  insert into room_members (room_id, user_id)
  select v_room_id, referred_id from referrals where referrer_id = p_referrer_id
  on conflict (room_id, user_id) do nothing;

  return v_room_id;
end;
$$;
