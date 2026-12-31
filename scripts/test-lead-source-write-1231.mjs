// 2026-12-31: confirms bookings.lead_source accepts a write, on the owner's
// own completed June 2 test job (Test Cleaner), then sets it back to empty.
import { createClient } from "@supabase/supabase-js";
import fs from "fs";
for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const { data: c } = await db.from("cleaners").select("id").eq("first_name", "Test").eq("last_name", "Cleaner").single();
const { data: job } = await db.from("bookings").select("id, lead_source").eq("assigned_cleaner_id", c.id).eq("status", "completed").limit(1).single();
const w = await db.from("bookings").update({ lead_source: "other: write test" }).eq("id", job.id).select("lead_source").single();
console.log("write:", w.error ? w.error.message : w.data.lead_source);
const r = await db.from("bookings").update({ lead_source: job.lead_source }).eq("id", job.id).select("lead_source").single();
console.log("restored to:", r.error ? r.error.message : r.data.lead_source);
