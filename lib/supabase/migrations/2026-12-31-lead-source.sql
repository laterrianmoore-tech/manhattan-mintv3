-- Lead source on bookings (2026-12-31).
-- bookings.lead_source holds the customer's answer to "How did you hear about
-- us?" on the quote form, or the source the owner picks on /admin/dispatch for
-- a hand-made booking. Values are the keys in src/lib/lead-source.ts
-- (google_search, google_maps, friend, building, yelp, social, nextdoor,
-- email, returning, other) or "other: <their words>". Run once in the
-- Supabase SQL editor. Safe to re-run. Until it runs, bookings still save and
-- the answer still reaches the owner alert email and text.

alter table bookings add column if not exists lead_source text;
comment on column bookings.lead_source is 'How the customer heard about us (key from src/lib/lead-source.ts, or "other: ...")';
