// 2026-12-31: read-only check that the lead_source column, the job_photos
// table and the job-photos bucket exist after the owner pasted the two
// migrations. Also looks for a test cleaner with a job to upload against.
// Prints no customer details. Usage: node scripts/check-photos-leadsource-1231.mjs
import { createClient } from "@supabase/supabase-js";
import fs from "fs";

for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const col = await db.from("bookings").select("id, lead_source").limit(1);
console.log("bookings.lead_source:", col.error ? `MISSING (${col.error.message})` : "ok");

const filled = await db.from("bookings").select("id", { count: "exact", head: true }).not("lead_source", "is", null);
console.log("bookings with a source:", filled.error ? filled.error.message : filled.count);

const tbl = await db.from("job_photos").select("id", { count: "exact", head: true });
console.log("job_photos table:", tbl.error ? `MISSING (${tbl.error.message})` : `ok, ${tbl.count} rows`);

const bucket = await db.storage.getBucket("job-photos");
console.log("job-photos bucket:", bucket.error ? `MISSING (${bucket.error.message})` : `ok, public=${bucket.data.public}, limit=${bucket.data.file_size_limit}`);

const { data: cleaners } = await db.from("cleaners").select("id, first_name, last_name, status").ilike("first_name", "%test%");
for (const c of cleaners ?? []) {
  const { data: jobs } = await db
    .from("bookings")
    .select("id, status, service_date")
    .or(`assigned_cleaner_id.eq.${c.id},second_cleaner_id.eq.${c.id}`)
    .order("service_date", { ascending: false })
    .limit(5);
  console.log(`test cleaner "${c.first_name} ${c.last_name}" (${c.status}): ${jobs?.length ?? 0} jobs`, (jobs ?? []).map((j) => `${j.id.slice(0, 8)} ${j.status} ${j.service_date}`));
}
