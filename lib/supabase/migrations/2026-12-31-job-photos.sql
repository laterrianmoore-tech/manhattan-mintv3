-- Job photos from the cleaner portal (2026-12-31).
-- Cleaners add before / after photos on the job card in their portal instead
-- of texting them to the 914 line. Files go in the private Storage bucket
-- "job-photos" (path <booking id>/<kind>-<time>-<rand>.jpg); one row per photo
-- lands here. The owner sees them at /admin/photos. Run once in the Supabase
-- SQL editor. Safe to re-run. Until it runs, the portal simply shows no photo
-- buttons.

create table if not exists job_photos (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references bookings(id),
  cleaner_id uuid references cleaners(id),
  kind text not null check (kind in ('before', 'after', 'issue')),
  storage_path text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists job_photos_booking_idx on job_photos (booking_id, created_at);
comment on table job_photos is 'Before/after photos a cleaner uploaded from her portal; files live in Storage bucket job-photos';

-- New tables get no default grants in this project; the site reads and writes
-- with the service role only.
alter table job_photos enable row level security;
grant all on table job_photos to service_role;

-- Private bucket: nothing is public, the admin page shows photos through
-- short-lived signed links.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('job-photos', 'job-photos', false, 6291456, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
