-- Backend CLAUDE.md's "Jobs (Cron Triggers)" list, second item: payout reconciliation
-- against Paystack's own transfer status. settleWithdrawal() (src/routes/wallet.ts) marks a
-- payout_requests row 'paid' as soon as Paystack *accepts* a transfer request, not once the
-- transfer actually settles -- Paystack transfers are asynchronous and can still resolve to
-- 'failed'/'reversed' afterwards (bad account, bank-side rejection). reconciled_at tracks
-- which 'paid' rows have already been checked against Paystack's real status, so the
-- reconciliation job only ever scans the unreconciled tail instead of rescanning every payout
-- forever.

alter table payout_requests add column reconciled_at timestamptz;

create index payout_requests_unreconciled_idx
  on payout_requests (created_at)
  where status = 'paid' and reconciled_at is null;

-- reconcile_failed_transfer --------------------------------------------------------------
--
-- Corrects a payout_requests row that was optimistically marked 'paid' but whose transfer
-- later actually resolved to 'failed'/'reversed': reverses the wallet debit back to
-- available_balance and flips wallet_transactions/payout_requests to their failure states --
-- the same correction resolve_withdrawal's own 'failed' branch makes, but resolve_withdrawal
-- itself can't be reused here, since its idempotency guard treats 'paid' as already-terminal
-- and returns before doing anything (correct for its own synchronous caller, wrong for a
-- reconciliation job that needs to act specifically *because* a row is 'paid'). Only acts
-- when the row is currently 'paid', so re-running this against the same row twice (a retried
-- cron invocation, or the same row surviving an earlier partial failure) is a safe no-op.

create or replace function reconcile_failed_transfer(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request record;
begin
  select * into v_request from payout_requests where id = p_request_id for update;

  if v_request.id is null then
    raise exception 'payout request % not found', p_request_id;
  end if;

  if v_request.status != 'paid' then
    return; -- already corrected, or never actually reached 'paid' -- nothing to reverse
  end if;

  update payout_requests
    set status = 'failed',
        reconciled_at = now()
    where id = p_request_id;

  update wallet_transactions
    set status = 'reversed'
    where idempotency_key = p_request_id::text || ':withdrawal';

  update wallets
    set available_balance_ngn = available_balance_ngn + v_request.amount_ngn
    where user_id = v_request.user_id;
end;
$$;
