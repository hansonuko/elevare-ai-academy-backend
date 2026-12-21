-- Phase 2 — Core LMS schema (courses, modules, lessons, enrollments, lesson_progress,
-- certificates). Mirrors docs/06-database-schema.md. Not yet applied to a real project —
-- no Supabase project exists yet (see docs/08-session-handoff.md §4) — but kept here, ready
-- to run via `supabase db push` the moment one does, same pattern as Phase 1's app code.
--
-- Deliberately NOT included here: `users`, `wallets`, `wallet_transactions`, `referrals`,
-- `rooms`, `audit_logs` — those land with the phases that actually need them (3/4/5/6) so
-- each migration only introduces what its phase uses. `user_id` columns below reference
-- `auth.users` directly rather than a not-yet-existing `public.users` table.
--
-- `lessons.content_md` is a Phase 2 addition beyond docs/06-database-schema.md's original
-- conceptual column list — that doc explicitly defers "exact column types" to Phase 1/2, and
-- a `content_type = 'text'` lesson has nowhere to store its body without this. Plain
-- markdown text, rendered as-is on the frontend; no rich block editor in Phase 2.
--
-- Access-control decision (documented per root CLAUDE.md "living docs" rule, see also
-- docs/03-build-phases.md Phase 2 notes): lesson content is gated by auth only in Phase 2,
-- not by `enrollments.status`. There is no payment system yet (that's Phase 4), so an
-- `enrollments` row here just establishes that a user started a course — it is not yet a
-- paywall. Real enrollment-gated access control arrives with Paystack Checkout in Phase 4.

create extension if not exists "pgcrypto";

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- courses ---------------------------------------------------------------------------------

create table courses (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  slug text not null unique,
  description text not null default '',
  track text not null check (track in ('web_dev', 'app_dev', 'full_ai_stack')),
  price_ngn integer not null default 0 check (price_ngn >= 0),
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger courses_set_updated_at
  before update on courses
  for each row execute function set_updated_at();

alter table courses enable row level security;

create policy "published courses are publicly readable"
  on courses for select
  using (is_published = true);

-- modules -----------------------------------------------------------------------------------

create table modules (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references courses(id) on delete cascade,
  title text not null,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index modules_course_id_idx on modules(course_id);

create trigger modules_set_updated_at
  before update on modules
  for each row execute function set_updated_at();

alter table modules enable row level security;

create policy "modules of published courses are readable"
  on modules for select
  using (exists (
    select 1 from courses
    where courses.id = modules.course_id and courses.is_published = true
  ));

-- lessons -----------------------------------------------------------------------------------

create table lessons (
  id uuid primary key default gen_random_uuid(),
  module_id uuid not null references modules(id) on delete cascade,
  title text not null,
  content_type text not null check (content_type in ('video', 'text', 'quiz')),
  cloudinary_asset_id text,
  content_md text,
  duration_seconds integer check (duration_seconds >= 0),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index lessons_module_id_idx on lessons(module_id);

create trigger lessons_set_updated_at
  before update on lessons
  for each row execute function set_updated_at();

alter table lessons enable row level security;

create policy "lessons of published courses are readable"
  on lessons for select
  using (exists (
    select 1 from modules
    join courses on courses.id = modules.course_id
    where modules.id = lessons.module_id and courses.is_published = true
  ));

-- enrollments ---------------------------------------------------------------------------------

create table enrollments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id uuid not null references courses(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'paid', 'refunded')),
  amount_paid_ngn integer not null default 0 check (amount_paid_ngn >= 0),
  payment_reference text,
  paid_at timestamptz,
  refund_window_ends_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, course_id)
);

create index enrollments_user_id_idx on enrollments(user_id);

alter table enrollments enable row level security;

create policy "students read their own enrollments"
  on enrollments for select
  using (user_id = auth.uid());

-- lesson_progress -----------------------------------------------------------------------------

create table lesson_progress (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  lesson_id uuid not null references lessons(id) on delete cascade,
  completed_at timestamptz,
  quiz_score integer check (quiz_score between 0 and 100),
  created_at timestamptz not null default now(),
  unique (user_id, lesson_id)
);

create index lesson_progress_user_id_idx on lesson_progress(user_id);

alter table lesson_progress enable row level security;

create policy "students read their own lesson progress"
  on lesson_progress for select
  using (user_id = auth.uid());

-- certificates --------------------------------------------------------------------------------

create table certificates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id uuid not null references courses(id) on delete cascade,
  verification_code text not null unique,
  issued_at timestamptz not null default now(),
  pdf_url text,
  unique (user_id, course_id)
);

create index certificates_user_id_idx on certificates(user_id);

alter table certificates enable row level security;

create policy "students read their own certificates"
  on certificates for select
  using (user_id = auth.uid());

-- All writes to enrollments, lesson_progress, and certificates happen exclusively through
-- the Worker's service-role client (bypasses RLS by design) — no insert/update policies are
-- defined for the `authenticated` role on purpose, matching the wallet/ledger pattern in
-- backend/CLAUDE.md ("all wallet/commission math happens here... never split a client-side
-- call"), extended to progress/certificate writes so certificate issuance stays server-driven.
