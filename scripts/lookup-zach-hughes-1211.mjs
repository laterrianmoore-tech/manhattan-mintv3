// 2026-12-11: read-only. Zach Hughes booking(s) + his OpenPhone thread and calls.
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const env = {};
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)/); if (m) env[m[1]] = m[2].replace(/^"|"$/g, ""); }
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY);
const { data: custs } = await sb.from("customers").select("*").ilike("last_name", "hughes%");
const H = { Authorization: env.OPENPHONE_API_KEY };
const pn = await (await fetch("https://api.openphone.com/v1/phone-numbers", { headers: H })).json();
const pid = (pn.data || []).find(p => p.number === env.OPENPHONE_FROM_NUMBER)?.id;
async function thread(label, raw, since) {
  let phone = String(raw).replace(/\D/g, ""); phone = "+" + (phone.length === 10 ? "1" + phone : phone);
  const m = await (await fetch(`https://api.openphone.com/v1/messages?phoneNumberId=${pid}&participants[]=${encodeURIComponent(phone)}&maxResults=100`, { headers: H })).json();
  const all = (m.data || []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  console.log(`\n== ${label} ==`);
  for (const x of all) { const t = String(x.text || x.content || "").trim(); if (x.createdAt >= since) console.log(`  ${x.createdAt} ${x.direction}: ${t.slice(0, 900) || "[media]"}`); }
  const calls = await (await fetch(`https://api.openphone.com/v1/calls?phoneNumberId=${pid}&participants[]=${encodeURIComponent(phone)}&maxResults=20`, { headers: H })).json();
  for (const c of (calls.data || [])) if (c.createdAt >= since) console.log(`  CALL ${c.createdAt} ${c.direction} ${c.status} ${c.duration}s`);
}
for (const cust of custs || []) {
  const o = {}; for (const [k, v] of Object.entries(cust)) if (v !== null && v !== "" && !/stripe|payment_method/.test(k)) o[k] = v;
  console.log("CUSTOMER", JSON.stringify(o, null, 1));
  const { data: bks, error } = await sb.from("bookings").select("*").eq("customer_id", cust.id);
  if (error) console.log(error);
  for (const b of bks || []) {
    const p = {}; for (const [k, v] of Object.entries(b)) if (v !== null && v !== "" && !/stripe|payment_method/.test(k)) p[k] = v;
    console.log("BOOKING", JSON.stringify(p, null, 1));
    if (b.assigned_cleaner_id) {
      const { data: c } = await sb.from("cleaners").select("first_name, last_name, phone").eq("id", b.assigned_cleaner_id).single();
      console.log("cleaner:", c?.first_name, c?.last_name);
      if (c?.phone) await thread("cleaner " + c.first_name, c.phone, "2026-12-10");
    }
  }
  if (cust.phone) await thread(cust.first_name + " " + cust.last_name, cust.phone, "2026-11-25");
}
