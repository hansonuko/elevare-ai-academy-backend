-- Lets a referrer view their own direct referrals' profile details (bio, gender, country,
-- state, education, occupation, avatar) from the team roster on /dashboard/referrals — see
-- docs/08-session-handoff.md for the full design rationale. Phone number is deliberately
-- excluded from that view by default: it's direct contact info, a step more sensitive than
-- the rest, so it's opt-in per user via this new flag rather than visible by default.
alter table profiles
  add column phone_visible_to_team boolean not null default false;
