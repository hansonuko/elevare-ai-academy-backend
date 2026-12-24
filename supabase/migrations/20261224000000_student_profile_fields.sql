-- Student profile completion — adds demographic/bio fields students can optionally fill in
-- from the new /dashboard/profile page. See docs/08-session-handoff.md for the full design
-- rationale, including why "state" means state of residence (not state of origin) and why
-- this extends `profiles` directly rather than a new 1:1 table — same pattern `full_name`
-- already used (20261223020000_referral_names_and_nudges.sql).
--
-- Every column is nullable: nothing here gates course access or blocks the dashboard, per
-- the data-minimization principle already flagged in docs/04-gaps-and-risks.md. Enum-shaped
-- fields are plain `text`, validated against a literal union at the Zod boundary
-- (backend/src/schemas/profile.ts) rather than a Postgres `check` constraint — matches how
-- every other status-like column in this codebase (referrals.status, payout_requests.status)
-- is already done.
--
-- No new RLS policy needed: every write goes through the backend's service-role client
-- (bypasses RLS, see backend/CLAUDE.md), and the existing self-select policy from the Phase 3
-- migration already covers read access to these new columns.

alter table profiles
  add column avatar_url text,
  add column bio text,
  add column gender text,
  add column country text,
  add column state text,
  add column education_level text,
  add column phone text,
  add column occupation text;
