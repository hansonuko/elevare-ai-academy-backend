-- Phase 6 — Admin & Analytics (docs/01-blueprint.md §3.8). Platform analytics and the audit
-- log viewer are pure reads over tables that already exist (enrollments, referrals,
-- payout_requests, certificates, audit_logs) — nothing new to add here for those. Admin user
-- management (search/suspend/verify/wallet-adjust/impersonate) operates on `auth.users` via
-- Supabase's Admin API (`backend/src/lib/supabase-admin.ts`), not PostgREST, since
-- `auth.users` isn't exposed through it — also nothing new to add here for that. What this
-- migration actually adds: support tickets, and the audited wallet-adjustment RPC.

-- support_tickets ------------------------------------------------------------------------

create table support_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  subject text not null check (char_length(subject) between 1 and 200),
  status text not null default 'open' check (status in ('open', 'pending', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index support_tickets_user_id_idx on support_tickets(user_id);
create index support_tickets_status_idx on support_tickets(status);

create trigger support_tickets_set_updated_at
  before update on support_tickets
  for each row execute function set_updated_at();

alter table support_tickets enable row level security;

create policy "users read their own support tickets"
  on support_tickets for select
  using (user_id = auth.uid());

create policy "admins read every support ticket"
  on support_tickets for select
  using (
    coalesce((auth.jwt() -> 'app_metadata' ->> 'role') in ('admin', 'super_admin'), false)
  );

-- support_ticket_messages ----------------------------------------------------------------
--
-- A simple thread per ticket — the student's opening message is the ticket's first row
-- here too, not a separate `body` column on support_tickets, so the whole conversation
-- (student messages and admin replies alike) lives in one place with one shape.

create table support_ticket_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references support_tickets(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index support_ticket_messages_ticket_id_idx on support_ticket_messages(ticket_id, created_at);

alter table support_ticket_messages enable row level security;

create policy "users read messages on their own tickets"
  on support_ticket_messages for select
  using (ticket_id in (select id from support_tickets where user_id = auth.uid()));

create policy "admins read every ticket's messages"
  on support_ticket_messages for select
  using (
    coalesce((auth.jwt() -> 'app_metadata' ->> 'role') in ('admin', 'super_admin'), false)
  );

-- All writes to both tables happen exclusively through the Worker's service-role client —
-- no insert/update policies for authenticated/anon, matching every other table's write
-- pattern in this project.

-- admin_adjust_wallet ----------------------------------------------------------------------
--
-- Manual wallet correction (docs/01-blueprint.md §3.8: "adjust wallet (with audit log)") —
-- `amount_ngn` is a signed delta (positive credits, negative debits), reusing the existing
-- `wallet_transactions.type = 'adjustment'` value Phase 4 already defined but never wrote to.
-- Writes the audit_logs row in the same transaction as the balance change, not as a
-- follow-up call from the Worker — an adjustment without its audit trail landing is worse
-- than the adjustment not happening at all.

create or replace function admin_adjust_wallet(
  p_user_id uuid,
  p_amount_ngn numeric,
  p_actor_id uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet_id uuid;
  v_balance_before numeric;
  v_balance_after numeric;
begin
  select id, available_balance_ngn into v_wallet_id, v_balance_before
    from wallets where user_id = p_user_id for update;

  if v_wallet_id is null then
    raise exception 'wallet not found for user %', p_user_id;
  end if;

  v_balance_after := v_balance_before + p_amount_ngn;

  update wallets set available_balance_ngn = v_balance_after where id = v_wallet_id;

  insert into wallet_transactions (wallet_id, type, amount_ngn, status, idempotency_key)
    values (v_wallet_id, 'adjustment', p_amount_ngn, 'completed', gen_random_uuid()::text);

  insert into audit_logs (actor_id, action, target_table, target_id, before_json, after_json, reason)
    values (
      p_actor_id,
      'wallet_adjustment',
      'wallets',
      v_wallet_id::text,
      jsonb_build_object('available_balance_ngn', v_balance_before),
      jsonb_build_object('available_balance_ngn', v_balance_after),
      p_reason
    );
end;
$$;
