-- Cleaner week confirmations (2026-12-31).
-- Every Sunday evening each working cleaner is texted her jobs for the coming
-- Monday-to-Sunday week with her portal link. In the portal she marks the days
-- she can work and taps "Confirm my week". One row per cleaner per week:
-- text_sent_at = the Sunday text went out, confirmed_at = she confirmed,
-- free_days = the days she said she can work (mon..sun), note = anything she
-- typed. Shown on /admin/dispatch. Run once in the Supabase SQL editor. Safe
-- to re-run. Until it runs, no Sunday text is sent and the portal shows no
-- week panel.

create table if not exists cleaner_weeks (
  cleaner_id uuid not null references cleaners(id),
  week_start date not null,
  text_sent_at timestamptz,
  confirmed_at timestamptz,
  free_days text[] not null default '{}',
  note text,
  created_at timestamptz not null default now(),
  primary key (cleaner_id, week_start)
);
comment on table cleaner_weeks is 'Sunday week text + portal confirmation, one row per cleaner per Monday-start week';

-- New tables get no default grants in this project; the site uses the service role only.
alter table cleaner_weeks enable row level security;
grant all on table cleaner_weeks to service_role;

-- Who gets the Sunday text. Off for everyone by default, so placeholders
-- ("External", "Test Cleaner") and people who no longer work are never texted.
alter table cleaners add column if not exists week_text boolean not null default false;
comment on column cleaners.week_text is 'true = gets the Sunday week text (see /api/reports/cleaner-week)';

-- The working bench as of 2026-12-31. Edit this list before running if it is wrong.
update cleaners set week_text = true
where status = 'active' and first_name in ('Erika', 'Veronica', 'Alyssa', 'Zara');
