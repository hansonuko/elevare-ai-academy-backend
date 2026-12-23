-- Phase 4 follow-up: request_withdrawal needs to store the Paystack transfer recipient code
-- at creation time, not add it in a second round-trip — the Worker creates the recipient
-- (harmless metadata registration, no money movement) before calling this, and the resulting
-- code is the only bank detail backend/CLAUDE.md allows storing at all. Every subsequent
-- approval path (auto-approve or admin-approve) reuses this same stored code to initiate the
-- actual transfer, so the account number/bank code never need to be collected a second time.

create or replace function request_withdrawal(
  p_user_id uuid,
  p_amount_ngn numeric,
  p_paystack_recipient_code text
)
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

  insert into payout_requests (user_id, amount_ngn, status, paystack_recipient_code)
    values (p_user_id, p_amount_ngn, 'pending', p_paystack_recipient_code)
    returning id into v_request_id;

  insert into wallet_transactions (wallet_id, type, amount_ngn, status, idempotency_key)
    values (v_wallet_id, 'withdrawal', p_amount_ngn, 'pending', v_request_id::text || ':withdrawal');

  return v_request_id;
end;
$$;
