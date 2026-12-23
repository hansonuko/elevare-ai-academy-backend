-- Phase 4 follow-up: the referral-dashboard payment-nudge feature (docs/01-blueprint.md
-- §3.5, founder-specified 2026-12-23) needs a referrer's downline shown by name, not just
-- email, and a way to send a one-off reminder to a specific unpaid referral.
--
-- `full_name` on profiles, not a new lookup: same reasoning as `email` already being
-- mirrored there (auth.users isn't joinable via PostgREST). The value already exists in
-- every signup's `user_metadata.full_name` (see frontend's signup-form.tsx); this just
-- makes it queryable for someone *other* than the account owner, which a JWT claim can't do.
--
-- `referral_nudges` is deliberately NOT a chat/room table. A "nudge" is a one-off email sent
-- via Resend on the referrer's behalf (see routes/referrals.ts's new POST /:referredId/nudge)
-- — this table exists purely as an audit/rate-limit log (docs/09-referral-program-agreement.md
-- §9: "no repeated messages after a reasonable number of reminders"), not a message inbox.
-- Building real in-app messaging is Phase 5's rooms/room_messages, not this.

alter table profiles add column full_name text;

create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  resolved_referrer_id uuid;
  code_used text;
begin
  insert into profiles (id, referral_code, email, full_name)
  values (new.id, generate_referral_code(), new.email, new.raw_user_meta_data ->> 'full_name');

  code_used := new.raw_user_meta_data ->> 'referral_code_used';
  if code_used is not null then
    select id into resolved_referrer_id from profiles where referral_code = code_used;
    if resolved_referrer_id is not null and resolved_referrer_id != new.id then
      insert into referrals (referrer_id, referred_id, code_used)
      values (resolved_referrer_id, new.id, code_used);
    end if;
  end if;

  return new;
end;
$$;

-- Backfill every profile created before this migration from its own auth.users row — same
-- one-time catch-up pattern as the referral_engine migration's own backfill block.
update profiles
  set full_name = auth.users.raw_user_meta_data ->> 'full_name'
  from auth.users
  where profiles.id = auth.users.id and profiles.full_name is null;

-- referral_nudges ----------------------------------------------------------------------------

create table referral_nudges (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references auth.users(id) on delete cascade,
  referred_id uuid not null references auth.users(id) on delete cascade,
  message text not null,
  created_at timestamptz not null default now()
);

create index referral_nudges_pair_idx on referral_nudges(referrer_id, referred_id, created_at);

alter table referral_nudges enable row level security;

create policy "referrer reads nudges they sent"
  on referral_nudges for select
  using (referrer_id = auth.uid());

create policy "referred user reads nudges sent to them"
  on referral_nudges for select
  using (referred_id = auth.uid());

-- Insert-only via the Worker's service-role client, after it validates the pair and the
-- rate limit — matches every other write-restricted table's pattern.
