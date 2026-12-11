// Ask a customer to confirm their arrival time, by TEXT and EMAIL together
// (some customers only answer one). Reusable; dry run unless --apply.
//
//   node scripts/confirm-time.mjs "<last name or email>" "<arrival window>"            (dry run)
//   node scripts/confirm-time.mjs "<last name or email>" "<arrival window>" --apply    (sends both)
//   e.g. node scripts/confirm-time.mjs hughes "8:30 to 9am"
//
// Picks the customer's next pending/confirmed booking from today on. The
// message carries the reply-by deadline: 8pm the evening before the clean,
// or the clean moves to the next open day and the card hold is released.
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import sgMail from "@sendgrid/mail";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const APPLY = process.argv.includes("--apply");
const [who, window_] = args;
if (!who || !window_) { console.log('Usage: node scripts/confirm-time.mjs "<last name or email>" "<arrival window>" [--apply]'); process.exit(1); }

const env = {};
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m) env[m[1]] = m[2].replace(/^"|"$/g, ""); }
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY);

const col = who.includes("@") ? "email" : "last_name";
const { data: custs } = await sb.from("customers").select("id, first_name, last_name, email, phone").ilike(col, who.includes("@") ? who : `${who}%`);
if (!custs?.length) { console.log(`No customer matches "${who}".`); process.exit(1); }
if (custs.length > 1) { console.log(`More than one match for "${who}", use the email instead:`); for (const c of custs) console.log(`  ${c.first_name} ${c.last_name}  ${c.email}`); process.exit(1); }
const cust = custs[0];

const nyToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const { data: bks } = await sb.from("bookings").select("id, service_date, status, service_summary").eq("customer_id", cust.id).in("status", ["pending", "confirmed"]).gte("service_date", nyToday).order("service_date").limit(1);
const bk = bks?.[0];
if (!bk) { console.log(`${cust.first_name} ${cust.last_name} has no upcoming pending/confirmed booking.`); process.exit(1); }

const d = new Date(`${bk.service_date}T12:00:00Z`);
const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "numeric", day: "numeric" }).format(d);
const eve = new Date(d.getTime() - 86400000);
const eveIso = eve.toISOString().slice(0, 10);
const eveLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" }).format(eve);
// Deadline wording: "by 8pm tonight" when the clean is tomorrow, "as soon as
// you can" when it is already the day of, else "by 8pm <weekday>".
const deadline = bk.service_date === nyToday ? "as soon as you can" : eveIso === nyToday ? "by 8pm tonight" : `by 8pm ${eveLabel}`;

const TEXT = `Hi ${cust.first_name}, it's Manhattan Mint. For your clean on ${dayLabel}, does an arrival time of ${window_} work for you? Please reply ${deadline} so we can lock it in. If we can't reach you by then, we'll move your clean to the next open day and release the card hold.`;
const SUBJECT = `Please confirm your arrival time for ${dayLabel}`;
const EMAIL_TEXT = `Hi ${cust.first_name},\n\nFor your clean on ${dayLabel}, does an arrival time of ${window_} work for you?\n\nPlease reply to this email, or to the text we just sent, ${deadline} so we can lock it in. If we can't reach you by then, we'll move your clean to the next open day and release the card hold.\n\nThank you,\nManhattan Mint\n(914) 863-7902`;

let phone = String(cust.phone || "").replace(/\D/g, ""); phone = phone ? "+" + (phone.length === 10 ? "1" + phone : phone) : "";
console.log(`Booking ${bk.id.slice(0, 8)}  ${bk.service_date}  ${bk.status}  ${bk.service_summary || ""}`);
console.log(`\nTEXT to ${cust.first_name} ***${phone.slice(-4) || "(no phone)"}:\n${TEXT}`);
console.log(`\nEMAIL to ${cust.email || "(no email)"}\nSubject: ${SUBJECT}\n\n${EMAIL_TEXT}`);
if (!APPLY) { console.log("\nDry run only, nothing sent. Re-run with --apply."); process.exit(0); }

if (phone) {
  const r = await fetch("https://api.openphone.com/v1/messages", { method: "POST", headers: { Authorization: env.OPENPHONE_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ from: env.OPENPHONE_FROM_NUMBER, to: [phone], content: TEXT }) });
  const j = await r.json().catch(() => ({}));
  console.log(r.ok ? `\ntext -> sent id=${j?.data?.id}` : `\ntext -> FAILED ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
} else console.log("\ntext -> skipped, no phone on file");
if (cust.email) {
  sgMail.setApiKey(env.SENDGRID_API_KEY);
  try {
    const [res] = await sgMail.send({ to: cust.email, bcc: env.SENDGRID_FROM_EMAIL, from: { email: env.SENDGRID_FROM_EMAIL, name: env.SENDGRID_FROM_NAME || "Manhattan Mint" }, subject: SUBJECT, text: EMAIL_TEXT, trackingSettings: { clickTracking: { enable: false }, openTracking: { enable: false } } });
    console.log(`email -> sent ${res.statusCode} ${res.headers["x-message-id"]}`);
  } catch (e) { console.log(`email -> FAILED ${e?.code || ""} ${e?.message || e}`); }
} else console.log("email -> skipped, no email on file");
