-- Referral engine — Phase 3. Every new user gets a profile + permanent referral code; using
-- someone else's code at signup attributes a `referrals` row. See docs/08-session-handoff.md
-- for the full design rationale.
--
-- Deliberately a hybrid: a trigger on `auth.users` owns bootstrap (profile + code) and the
-- initial `signed_up` attribution, because no authenticated session exists yet at raw
-- signup (email confirmation is required before any session is issued) — a trigger is the
-- only thing that can reliably fire here. The Worker separately owns the `verified`
-- transition (`POST /referrals/verify`), because that needs request-time context (the
-- caller's IP, for fraud heuristics) that a DB trigger doesn't have.
--
-- `profiles` is a deliberate reversal of the Phase 2 migration's "no profiles table yet"
-- call — that could get away without one (certificate names came straight from the JWT).
-- Referral codes need a unique index and relational joins (resolve code -> referrer, list a
-- referrer's downline) that `auth.users.raw_user_meta_data` genuinely can't do.

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  referral_code text not null unique,
  email text not null,
  last_signup_ip text,
  created_at timestamptz not null default now()
);

alter table profiles enable row level security;

create policy "users read their own profile"
  on profiles for select
  using (id = auth.uid());

-- referrals --------------------------------------------------------------------------------

create table referrals (
  id uuid primary key default gen_random_uuid(),
  referrer_id uuid not null references auth.users(id) on delete cascade,
  referred_id uuid not null references auth.users(id) on delete cascade unique,
  code_used text not null,
  status text not null default 'signed_up' check (status in ('signed_up', 'verified', 'paid')),
  fraud_flag boolean not null default false,
  fraud_reason text,
  fraud_cleared_by uuid references auth.users(id),
  fraud_cleared_at timestamptz,
  ip text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index referrals_referrer_id_idx on referrals(referrer_id);
create index referrals_ip_idx on referrals(ip);

create trigger referrals_set_updated_at
  before update on referrals
  for each row execute function set_updated_at();

alter table referrals enable row level security;

create policy "referrer reads their own referrals"
  on referrals for select
  using (referrer_id = auth.uid());

-- All writes to referrals happen exclusively through the Worker's service-role client
-- (bypasses RLS) or the trigger below — no insert/update policies for authenticated/anon,
-- matching every other Phase 2 table's write pattern.

-- generate_referral_code ---------------------------------------------------------------------
--
-- Alphabet and length mirror backend/src/lib/referral-code.ts exactly (excludes visually
-- ambiguous characters: 0/O, 1/I/L) — keep both in sync if either changes. Collision
-- probability at 8 chars from a 32-char alphabet is astronomically small; the retry loop is
-- a safety net, not a load-bearing expectation. Shared by the trigger below and the
-- one-time backfill for accounts created before this migration existed.

create or replace function generate_referral_code()
returns text
language plpgsql
as $$
declare
  alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  code text;
begin
  loop
    select string_agg(substr(alphabet, (floor(random() * 32))::int + 1, 1), '')
    into code
    from generate_series(1, 8);

    exit when not exists (select 1 from profiles where referral_code = code);
  end loop;
  return code;
end;
$$;

-- handle_new_user ---------------------------------------------------------------------------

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
  insert into profiles (id, referral_code, email)
  values (new.id, generate_referral_code(), new.email);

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

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- Backfill: the trigger above only fires for signups from this point forward. Any account
-- created before this migration (e.g. accounts from earlier testing sessions) has no profile
-- row yet, which would 404 on GET /referrals/me. One-time catch-up, no referral attribution
-- (we don't know what code, if any, those accounts used at signup — only new signups get
-- attributed).
do $$
declare
  existing_user record;
begin
  for existing_user in
    select id, email from auth.users where id not in (select id from profiles)
  loop
    insert into profiles (id, referral_code, email)
    values (existing_user.id, generate_referral_code(), existing_user.email);
  end loop;
end;
$$;
