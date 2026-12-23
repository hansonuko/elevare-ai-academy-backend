-- Phase 4 — Payments & Payouts. Mirrors docs/06-database-schema.md's wallets/
-- wallet_transactions/payout_requests, plus a webhook idempotency store and the audit log
-- promised in docs/05-security-and-compliance.md §6. All money math lives in the RPC
-- functions below, called via supabase.rpc(...) from the Worker — see backend/CLAUDE.md's
-- money rules (one DB transaction per operation, never orchestrated client-side).
--
-- Business-rule numbers (commission %, refund window days) are deliberately NOT baked into
-- this SQL — every RPC that needs one takes it as a parameter, supplied by the Worker from
-- cloudflare.config.ts env vars, so changing a rule never requires a migration.

create extension if not exists "pgcrypto";

-- A real payment reference must be unique across every enrollment — extra DB-level defense
-- alongside the webhook_events idempotency table below.
alter table enrollments add constraint enrollments_payment_reference_key unique (payment_reference);

-- webhook_events -----------------------------------------------------------------------------
--
-- Dedicated idempotency store, keyed by the payment provider's own event id — the Worker
-- upserts into this with ignoreDuplicates before processing a webhook; an empty result means
-- "already processed, short-circuit" (see backend/CLAUDE.md: "every webhook handler is
-- idempotent... store processed IDs and short-circuit on repeat delivery").

create table webhook_events (
  provider text not null,
  event_id text not null,
  created_at timestamptz not null default now(),
  primary key (provider, event_id)
);

-- Service-role only — no RLS policies needed since this table is never read/written by a
-- client role, but RLS is still enabled so a future policy mistake can't accidentally expose it.
alter table webhook_events enable row level security;

-- wallets ------------------------------------------------------------------------------------

create table wallets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade unique,
  available_balance_ngn numeric(12, 2) not null default 0,
  pending_balance_ngn numeric(12, 2) not null default 0,
  lifetime_earned_ngn numeric(12, 2) not null default 0,
  updated_at timestamptz not null default now()
);

create trigger wallets_set_updated_at
  before update on wallets
  for each row execute function set_updated_at();

alter table wallets enable row level security;

create policy "users read their own wallet"
  on wallets for select
  using (user_id = auth.uid());

-- wallet_transactions --------------------------------------------------------------------------

create table wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  wallet_id uuid not null references wallets(id) on delete cascade,
  type text not null check (type in (
    'referral_commission', 'withdrawal', 'enrollment_payment', 'internal_transfer', 'adjustment'
  )),
  amount_ngn numeric(12, 2) not null,
  status text not null check (status in (
    'pending', 'available', 'completed', 'failed', 'reversed'
  )),
  related_enrollment_id uuid references enrollments(id),
  related_referral_id uuid references referrals(id),
  -- When this becomes eligible to move pending -> available (refund-window close). Null for
  -- transaction types that never sit in PENDING (e.g. a withdrawal debit).
  available_at timestamptz,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);

create index wallet_transactions_wallet_id_idx on wallet_transactions(wallet_id);
create index wallet_transactions_release_idx
  on wallet_transactions(available_at)
  where status = 'pending' and type = 'referral_commission';

alter table wallet_transactions enable row level security;

create policy "users read their own wallet transactions"
  on wallet_transactions for select
  using (wallet_id in (select id from wallets where user_id = auth.uid()));

-- payout_requests -------------------------------------------------------------------------------

create table payout_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_ngn numeric(12, 2) not null,
  paystack_recipient_code text,
  paystack_transfer_reference text,
  status text not null default 'pending' check (status in (
    'pending', 'auto_approved', 'admin_approved', 'rejected', 'paid', 'failed'
  )),
  approved_by uuid references auth.users(id),
  kyc_verified boolean not null default false,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index payout_requests_user_id_idx on payout_requests(user_id);
create index payout_requests_status_idx on payout_requests(status);

alter table payout_requests enable row level security;

create policy "users read their own payout requests"
  on payout_requests for select
  using (user_id = auth.uid());

-- audit_logs --------------------------------------------------------------------------------
--
-- Append-only; every admin financial decision (payout approve/reject, manual wallet
-- adjustment) writes one row here. No update/delete policy for any role, including
-- service_role at the application level (nothing in route code ever updates/deletes a row).

create table audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id),
  action text not null,
  target_table text not null,
  target_id text not null,
  before_json jsonb,
  after_json jsonb,
  reason text,
  created_at timestamptz not null default now()
);

create index audit_logs_target_idx on audit_logs(target_table, target_id);

alter table audit_logs enable row level security;

create policy "admins read audit logs"
  on audit_logs for select
  using (
    coalesce((auth.jwt() -> 'app_metadata' ->> 'role') in ('admin', 'super_admin'), false)
  );

-- All writes to wallets/wallet_transactions/payout_requests/audit_logs happen exclusively
-- through the Worker's service-role client or the RPC functions below — no insert/update
-- policies for authenticated/anon, matching every other money-adjacent table's write pattern.

-- process_paystack_payment --------------------------------------------------------------------
--
-- Called once per verified `charge.success` webhook, after the Worker's webhook_events
-- idempotency check already passed. Still idempotent on its own (the `for update` row lock +
-- status check below means a duplicate call, however it happens, is a safe no-op) — belt and
-- braces for money code, per backend/CLAUDE.md.

create or replace function process_paystack_payment(
  p_enrollment_id uuid,
  p_payment_reference text,
  p_amount_paid_ngn numeric,
  p_refund_window_days int,
  p_commission_percent numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_already_paid boolean;
  v_referrer_id uuid;
  v_referral_id uuid;
  v_commission_ngn numeric;
  v_wallet_id uuid;
begin
  select user_id, (status = 'paid')
    into v_user_id, v_already_paid
    from enrollments
    where id = p_enrollment_id
    for update;

  if v_user_id is null then
    raise exception 'enrollment % not found', p_enrollment_id;
  end if;

  if v_already_paid then
    return;
  end if;

  update enrollments
    set status = 'paid',
        amount_paid_ngn = p_amount_paid_ngn,
        payment_reference = p_payment_reference,
        paid_at = now(),
        refund_window_ends_at = now() + (p_refund_window_days || ' days')::interval
    where id = p_enrollment_id;

  select referrer_id, id
    into v_referrer_id, v_referral_id
    from referrals
    where referred_id = v_user_id and status in ('signed_up', 'verified')
    limit 1;

  if v_referrer_id is not null then
    v_commission_ngn := round(p_amount_paid_ngn * p_commission_percent / 100.0, 2);

    insert into wallets (user_id) values (v_referrer_id)
      on conflict (user_id) do nothing;

    select id into v_wallet_id from wallets where user_id = v_referrer_id;

    insert into wallet_transactions (
      wallet_id, type, amount_ngn, status,
      related_enrollment_id, related_referral_id, available_at, idempotency_key
    )
    values (
      v_wallet_id, 'referral_commission', v_commission_ngn, 'pending',
      p_enrollment_id, v_referral_id,
      now() + (p_refund_window_days || ' days')::interval,
      p_enrollment_id::text || ':commission'
    );

    update wallets
      set pending_balance_ngn = pending_balance_ngn + v_commission_ngn,
          lifetime_earned_ngn = lifetime_earned_ngn + v_commission_ngn
      where id = v_wallet_id;

    update referrals set status = 'paid' where id = v_referral_id;
  end if;
end;
$$;

-- claw_back_commission ---------------------------------------------------------------------
--
-- Called on a Paystack refund webhook. Reverses whatever's left of the referral commission
-- tied to this enrollment, wherever it currently sits (still pending, already available, or
-- already withdrawn) — see docs/09-referral-program-agreement.md §6's clawback clause.
-- Idempotent: a transaction already 'reversed' is left alone.

create or replace function claw_back_commission(p_enrollment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx record;
begin
  update enrollments set status = 'refunded' where id = p_enrollment_id and status = 'paid';

  select * into v_tx
    from wallet_transactions
    where related_enrollment_id = p_enrollment_id
      and type = 'referral_commission'
      and status in ('pending', 'available')
    limit 1;

  if v_tx.id is null then
    return;
  end if;

  update wallet_transactions set status = 'reversed' where id = v_tx.id;

  if v_tx.status = 'pending' then
    update wallets
      set pending_balance_ngn = pending_balance_ngn - v_tx.amount_ngn,
          lifetime_earned_ngn = lifetime_earned_ngn - v_tx.amount_ngn
      where id = v_tx.wallet_id;
  else
    -- Already available (or already withdrawn and spent) — claw back from available balance.
    -- Allowed to go negative; recovered from the referrer's future earnings, per the
    -- Referral Program Agreement's clawback clause.
    update wallets
      set available_balance_ngn = available_balance_ngn - v_tx.amount_ngn,
          lifetime_earned_ngn = lifetime_earned_ngn - v_tx.amount_ngn
      where id = v_tx.wallet_id;
  end if;
end;
$$;

-- release_refund_window_commissions -----------------------------------------------------------
--
-- The refund-window cron job's only job: move every commission whose window has closed from
-- PENDING to AVAILABLE. Set-based on purpose (one statement per run, not a per-row loop).

create or replace function release_refund_window_commissions()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  with released as (
    update wallet_transactions
      set status = 'available'
      where status = 'pending'
        and type = 'referral_commission'
        and available_at <= now()
      returning wallet_id, amount_ngn
  ),
  totals as (
    select wallet_id, sum(amount_ngn) as total from released group by wallet_id
  )
  update wallets w
    set pending_balance_ngn = w.pending_balance_ngn - t.total,
        available_balance_ngn = w.available_balance_ngn + t.total
    from totals t
    where w.id = t.wallet_id;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- request_withdrawal -------------------------------------------------------------------------
--
-- Debits available_balance and opens a payout_requests row in one transaction, so a user
-- can never request two withdrawals that together exceed their real available balance (the
-- `for update` row lock on wallets serializes concurrent requests from the same user).
-- Threshold/ceiling checks (minimum withdrawal, KYC, auto-approve) happen in the Worker route
-- before this is called — those are config-driven business rules, not SQL.

create or replace function request_withdrawal(p_user_id uuid, p_amount_ngn numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet_id uuid;
  v_available numeric;
  v_request_id uuid;
begin
  select id, available_balance_ngn into v_wallet_id, v_available
    from wallets where user_id = p_user_id for update;

  if v_wallet_id is null then
    raise exception 'wallet not found for user %', p_user_id;
  end if;

  if v_available < p_amount_ngn then
    raise exception 'insufficient available balance';
  end if;

  update wallets set available_balance_ngn = available_balance_ngn - p_amount_ngn
    where id = v_wallet_id;

  insert into payout_requests (user_id, amount_ngn, status)
    values (p_user_id, p_amount_ngn, 'pending')
    returning id into v_request_id;

  insert into wallet_transactions (wallet_id, type, amount_ngn, status, idempotency_key)
    values (v_wallet_id, 'withdrawal', p_amount_ngn, 'pending', v_request_id::text || ':withdrawal');

  return v_request_id;
end;
$$;

-- resolve_withdrawal -----------------------------------------------------------------------
--
-- One function for every terminal state a payout_requests row can reach after
-- request_withdrawal opened it. 'paid' and 'failed'/'rejected' are mutually exclusive outcomes
-- of the same debited amount: 'paid' completes the matching wallet_transactions row,
-- 'failed'/'rejected' reverses it and credits the amount back to available_balance (the
-- Paystack transfer never happened, or an admin rejected the request before it did).

create or replace function resolve_withdrawal(
  p_request_id uuid,
  p_status text,
  p_paystack_recipient_code text default null,
  p_paystack_transfer_reference text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request record;
begin
  if p_status not in ('paid', 'failed', 'rejected') then
    raise exception 'invalid terminal status %', p_status;
  end if;

  select * into v_request from payout_requests where id = p_request_id for update;

  if v_request.id is null then
    raise exception 'payout request % not found', p_request_id;
  end if;

  if v_request.status in ('paid', 'failed', 'rejected') then
    return; -- already resolved, idempotent no-op
  end if;

  update payout_requests
    set status = p_status,
        paystack_recipient_code = coalesce(p_paystack_recipient_code, paystack_recipient_code),
        paystack_transfer_reference = p_paystack_transfer_reference,
        processed_at = now()
    where id = p_request_id;

  if p_status = 'paid' then
    update wallet_transactions
      set status = 'completed'
      where idempotency_key = p_request_id::text || ':withdrawal';
  else
    update wallet_transactions
      set status = 'reversed'
      where idempotency_key = p_request_id::text || ':withdrawal';

    update wallets
      set available_balance_ngn = available_balance_ngn + v_request.amount_ngn
      where user_id = v_request.user_id;
  end if;
end;
$$;
