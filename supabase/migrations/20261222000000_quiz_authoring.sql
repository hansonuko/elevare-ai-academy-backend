-- Quiz authoring — real question bank for `lessons.content_type = 'quiz'`, replacing the
-- Phase 2 placeholder (student self-enters a 0-100 score with no real questions behind it).
-- See docs/08-session-handoff.md §0 / docs/03-build-phases.md Phase 2 for context.
--
-- Two question types for this first pass: `multiple_choice` (single correct option) and
-- `short_answer` (exact, case-insensitive text match). The CHECK constraint below enforces
-- that exactly the right column is populated for each type; "exactly one option marked
-- correct" for multiple_choice is enforced in the Zod schema at the API boundary
-- (`src/schemas/quiz.ts`), not here — Postgres CHECK constraints can't run a subquery over
-- a jsonb array, and every write to this table already goes through the Worker's
-- service-role client, never a direct client insert.
--
-- Access-control decision, deliberately DIFFERENT from every other table in the Phase 2
-- migration: there is NO select policy here for `anon`/`authenticated`, even for questions
-- that belong to a published course. `lessons`/`modules`/`courses` intentionally allow
-- public reads because their content is meant to be shown. This table's `options`/
-- `correct_answer` columns hold the correct answers — the anon key ships to every browser,
-- so a public/authenticated RLS policy here would let a student query PostgREST directly
-- and read answers, bypassing the Worker's sanitization in `src/routes/courses.ts`. Only
-- the service-role client (bypasses RLS) ever reads or writes this table.

create table quiz_questions (
  id uuid primary key default gen_random_uuid(),
  lesson_id uuid not null references lessons(id) on delete cascade,
  question_type text not null check (question_type in ('multiple_choice', 'short_answer')),
  prompt text not null,
  options jsonb,
  correct_answer text,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (question_type = 'multiple_choice' and options is not null and correct_answer is null)
    or
    (question_type = 'short_answer' and correct_answer is not null and options is null)
  )
);

create index quiz_questions_lesson_id_idx on quiz_questions(lesson_id);

create trigger quiz_questions_set_updated_at
  before update on quiz_questions
  for each row execute function set_updated_at();

alter table quiz_questions enable row level security;

-- No select/insert/update/delete policies defined for anon/authenticated, on purpose — see
-- the header comment above. RLS being enabled with zero policies denies every direct client
-- request by default; only the service-role client (which bypasses RLS entirely) can touch
-- this table.
