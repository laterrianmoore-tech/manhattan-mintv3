// Read-only: which of tomorrow's bookings would trigger the night-before NO CARD owner text
// (same rule as the hold pass in app/api/reminders/route.ts). Sends nothing, places no holds.
//   npx tsx scripts/no-card-alert-preview.mts [YYYY-MM-DD]
import { readFileSync } from "node:fs";
const env: Record<string, string> = {};
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].replace(/^"|"$/g, ""); }
for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;
const { createClient } = await import("@supabase/supabase-js");
const { hasCardOnFile, isInvoicePayCustomer } = await import("../src/lib/stripe-invoice");
const { noCardAlertBody } = await import("../src/lib/no-card-alert");
const day = process.argv[2] || new Date(Date.now() + 864e5).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY);
const { data } = await sb.from("bookings").select("id, pricing_total, stripe_customer_id, customers(first_name, last_name, email, stripe_customer_id)").eq("service_date", day).in("status", ["pending", "confirmed"]);
console.log(day, "open bookings:", data?.length ?? 0);
for (const b of data ?? []) {
  const c: any = b.customers; const cus = b.stripe_customer_id || c?.stripe_customer_id || null;
  const name = `${c?.first_name ?? ""} ${(c?.last_name ?? "")[0] ?? ""}.`.trim();
  if (!(b.pricing_total > 0)) { console.log(` ${b.id.slice(0, 8)} ${name}: $0, no alert`); continue; }
  if (cus && (await hasCardOnFile(cus))) { console.log(` ${b.id.slice(0, 8)} ${name}: card on file`); continue; }
  if (isInvoicePayCustomer(cus)) { console.log(` ${b.id.slice(0, 8)} ${name}: invoice-pay, no alert`); continue; }
  console.log(` ${b.id.slice(0, 8)} WOULD TEXT OWNER: ` + noCardAlertBody({ name, total: b.pricing_total, stripeCustomerId: cus, email: c?.email ? "<email on file>" : null, siteUrl: "https://manhattanmintnyc.com" }).replace(/t=[0-9a-f]+/, "t=…"));
}
process.exit(0);
