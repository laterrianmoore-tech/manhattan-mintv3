import { NextResponse } from "next/server";
import sgMail from "@sendgrid/mail";
import { google } from "googleapis";
import Stripe from "stripe";
import { supabaseAdmin } from "@/lib/supabase/server";
import { sendSms } from "@/lib/openphone";
import { placeHold } from "@/lib/stripe-hold";
import { isReferralCode, referralCodeFor, referralLink, publicSiteUrl, REFERRAL_FRIEND_DISCOUNT, REFERRAL_REFERRER_CREDIT, isSecondCleanCode, secondCleanCodeFor, SECOND_PROMO_CODE, SECOND_PROMO_END, SECOND_WINDOW_DAYS } from "@/lib/referral";
import { accountUrl, cardUrl } from "@/lib/manage-token";
import { isTaxableBooking, quoteTax, taxMetadata } from "@/lib/stripe-tax";
import { SEASONAL_PROMOS, promoByCode, promoStatus } from "@/lib/promo";
import { isBlockedCustomer } from "@/lib/blocked-customers";
import { leadSourceValue, leadSourceLabel } from "@/lib/lead-source";
import { attributeBooking, attributeCustomer, getBrokerPartner, looksLikeBrokerCode } from "@/lib/brokers";

export const maxDuration = 30;

type SubmittedBooking = {
  frequency: string;
  bedrooms: number;
  bathrooms: number;
  selectedExtras: Array<{ label: string; price: number }>;
  serviceDate: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  smsReminder: boolean;
  address: string;
  aptNo: string;
  keyAccess: boolean;
  accessNotes: string;
  entryMethod?: string;
  hasPets?: "" | "yes" | "no";
  petDetails?: string;
  /** "How did you hear about us?" key from src/lib/lead-source.ts, plus their words for Other. */
  leadSource?: string;
  leadSourceOther?: string;
  cleaningNotes: string;
  couponCode: string;
  paymentMethod?: "card";
  termsAccepted: boolean;
  pricing: {
    total: number;
    subtotal: number;
    frequencyDiscount: number;
    coupon: number;
    nextCleanTotal?: number;
  };
  serviceSummary?: string;
  stripePaymentMethodId?: string;
  stripeCustomerId?: string;
  cardChargeTiming?: string;
  preferredTimeRanges?: string[];
  /** Broker referral code the quote page picked up from /quote/?code=OSUR (attribution only, no discount). */
  brokerCode?: string;
};

function getGoogleCredentials() {
  const jsonStr = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (jsonStr) {
    try {
      const parsed = JSON.parse(jsonStr);
      return { email: parsed.client_email as string, privateKey: parsed.private_key as string };
    } catch {
      console.error("Failed to parse GOOGLE_SERVICE_ACCOUNT_JSON");
    }
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || "";
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || "";
  return { email, privateKey: raw.replace(/\\n/g, "\n") };
}

const TIME_RANGE_MAP: Record<string, { start: string; end: string }> = {
  "Morning":   { start: "08:00", end: "12:00" },
  "Midday":    { start: "10:00", end: "14:00" },
  "Afternoon": { start: "12:00", end: "16:00" },
  "Evening":   { start: "16:00", end: "19:00" },
};

function getRecurrenceRule(frequency: string): string[] | undefined {
  if (frequency === "Weekly") return ["RRULE:FREQ=WEEKLY"];
  if (frequency === "Bi-Weekly") return ["RRULE:FREQ=WEEKLY;INTERVAL=2"];
  if (frequency === "Monthly") return ["RRULE:FREQ=WEEKLY;INTERVAL=4"];
  return undefined;
}

function getCalendarTimes(serviceDate: string, preferredTimeRanges?: string[]) {
  if (preferredTimeRanges?.length === 1) {
    const times = TIME_RANGE_MAP[preferredTimeRanges[0]];
    if (times) {
      return {
        start: { dateTime: `${serviceDate}T${times.start}:00`, timeZone: "America/New_York" },
        end:   { dateTime: `${serviceDate}T${times.end}:00`,   timeZone: "America/New_York" },
      };
    }
  }
  return {
    start: { date: serviceDate },
    end:   { date: addOneDay(serviceDate) },
  };
}

function addOneDay(dateStr: string) {
  const date = new Date(`${dateStr}T00:00:00`);
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}

// Earliest date bookable online, in New York time: tomorrow, or the day after
// once next-day booking has closed at 5pm (the form shows the same rule). The
// server allows 15 extra minutes for someone who opened the form before 5.
const NEXT_DAY_CUTOFF_MINUTES = 17 * 60 + 15;
function minAllowedServiceDate() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const n = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  const daysOut = n("hour") * 60 + n("minute") >= NEXT_DAY_CUTOFF_MINUTES ? 2 : 1;
  return new Date(Date.UTC(n("year"), n("month") - 1, n("day") + daysOut)).toISOString().slice(0, 10);
}

// How the cleaner gets in. Required on every online booking; code, key and
// "other" also need the details. Saved into access notes for the cleaner.
const ENTRY_LABELS: Record<string, string> = {
  home: "Customer will be home to let the cleaner in",
  doorman: "Doorman or front desk",
  code: "Door code or lockbox",
  key: "Key left for the cleaner",
  other: "Other (see details)",
};
const ENTRY_NEEDS_DETAILS = ["code", "key", "other"];

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as SubmittedBooking;

    if (!body.termsAccepted) {
      return NextResponse.json({ error: "Terms must be accepted" }, { status: 400 });
    }

    if (!body.firstName || !body.lastName || !body.email || !body.phone || !body.address || !body.serviceDate) {
      return NextResponse.json({ error: "Missing required booking fields" }, { status: 400 });
    }

    // Owner block list (src/lib/blocked-customers.ts): refuse quietly, notify no one.
    if (isBlockedCustomer(body)) {
      console.log("[submit] blocked customer refused");
      return NextResponse.json(
        { error: "We're unable to complete this booking online. Please contact us at hello@manhattanmintnyc.com." },
        { status: 403 }
      );
    }

    if (body.hasPets !== "yes" && body.hasPets !== "no") {
      return NextResponse.json({ error: "Please tell us whether there are any pets in the home." }, { status: 400 });
    }
    // The quote form requires this answer (2026-12-31). It is not enforced here,
    // so a page loaded before the deploy, without the question, can still book.
    const leadSource = leadSourceValue(body.leadSource || "", body.leadSourceOther);
    const petDetails = (body.petDetails || "").trim();
    if (body.hasPets === "yes" && !petDetails) {
      return NextResponse.json({ error: "Please tell us what pets you have." }, { status: 400 });
    }
    // The pets line rides at the top of access notes so the cleaner portal,
    // the calendar event and the owner alert all show it without a schema change.
    const petsLine = body.hasPets === "yes" ? `PETS: ${petDetails}` : "Pets: none";

    const entryMethod = body.entryMethod || "";
    const entryLabel = ENTRY_LABELS[entryMethod];
    if (!entryLabel) {
      return NextResponse.json({ error: "Please tell us how your cleaner will get in." }, { status: 400 });
    }
    const entryDetails = (body.accessNotes || "").trim();
    if (ENTRY_NEEDS_DETAILS.includes(entryMethod) && !entryDetails) {
      return NextResponse.json({ error: "Please add the entry details your cleaner will need (code, key location, or steps to get in)." }, { status: 400 });
    }
    const entryLine = `ENTRY: ${entryLabel}`;
    const accessNotesWithPets = [petsLine, entryLine, entryDetails].filter(Boolean).join("\n");

    if (body.serviceDate < minAllowedServiceDate()) {
      return NextResponse.json({ error: "That date isn't open online. Next-day booking closes at 5pm New York time. Please pick a later date, or call or text (914) 863-7902 and we'll check availability." }, { status: 400 });
    }

    // ── First-timer coupon guard ─────────────────────────────────────────────
    // MINT25 / WELCOME15 / MINTFREE are first-clean-only offers. If this email
    // already has a real booking (confirmed, in progress, or completed), reject
    // so the discount can't be reused on repeat cleans. MINTFREE makes the
    // whole first clean $0, so it especially must not be reusable.
    const FIRST_CLEAN_COUPONS = ["MINT25", "WELCOME15", "MINTFREE", "FB25", "LI25", ...SEASONAL_PROMOS.map((p) => p.code), SECOND_PROMO_CODE];
    let couponNormalized = (body.couponCode || "").trim().toUpperCase();

    // ── Broker referral code (2026-10-30) ───────────────────────────────────
    // /quote/?code=OSUR sends the code as brokerCode; someone who types it into
    // the coupon box instead is treated the same way. It is attribution only:
    // no discount, and it is never stored as the coupon. See src/lib/brokers.ts.
    let brokerPartner = await getBrokerPartner(body.brokerCode);
    if (!brokerPartner && looksLikeBrokerCode(couponNormalized) && !FIRST_CLEAN_COUPONS.includes(couponNormalized)) {
      brokerPartner = await getBrokerPartner(couponNormalized);
      if (brokerPartner) {
        couponNormalized = "";
        body.couponCode = "";
      }
    }

    // ── Make-good coupon guard ───────────────────────────────────────────────
    // Personal codes handed to one customer after a bad clean. Each is locked
    // to that customer's email and burns after one non-cancelled booking.
    // Quoted-total codes (app/quote/page.tsx QUOTED_TOTAL_COUPONS) use the
    // same lock: one email, one booking.
    const MAKE_GOOD_COUPONS: Record<string, string> = {
      LIAMFREE: "liamschorr@gmail.com",
      RAVIRESET: "ravi_nyc@yahoo.com", // $450 deep clean quoted 2026-10-26
    };
    if (couponNormalized in MAKE_GOOD_COUPONS) {
      const owner = MAKE_GOOD_COUPONS[couponNormalized];
      if (body.email.trim().toLowerCase() !== owner) {
        return NextResponse.json(
          { error: `Code ${couponNormalized} isn't valid for this email address.` },
          { status: 400 },
        );
      }
      const { data: used } = await supabaseAdmin
        .from("bookings")
        .select("id")
        .eq("coupon_code", couponNormalized)
        .neq("status", "cancelled")
        .limit(1);
      if (used?.length) {
        return NextResponse.json(
          { error: `Code ${couponNormalized} has already been used.` },
          { status: 400 },
        );
      }
    }

    // Seasonal promos (FALL50, INLAWS…) only work inside their window; see src/lib/promo.ts.
    const seasonal = promoByCode(couponNormalized);
    if (seasonal) {
      const status = promoStatus(couponNormalized);
      if (status === "expired") {
        return NextResponse.json(
          { error: `Code ${seasonal.code} expired on ${seasonal.endLabel}. Remove it to book at the regular price, or ask us about recurring plans that save up to 20% on every clean.` },
          { status: 400 },
        );
      }
      if (status === "upcoming") {
        return NextResponse.json(
          { error: `Code ${seasonal.code} isn't live yet. Remove it to book at the regular price.` },
          { status: 400 },
        );
      }
    }

    if (couponNormalized === SECOND_PROMO_CODE && new Date().toISOString().slice(0, 10) > SECOND_PROMO_END) {
      return NextResponse.json(
        { error: "Second Clean on Us ended on October 31. Remove the code to book at the regular price." },
        { status: 400 },
      );
    }

    // ── Free second clean (FREExxxxxx) guard ───────────────────────────────
    // Issued by text when a SECOND booking completes. Valid only for that
    // customer, at the same address, within SECOND_WINDOW_DAYS of that clean,
    // and once. The discount covers the standard clean; extras are paid.
    if (isSecondCleanCode(couponNormalized)) {
      const { data: allCustomers } = await supabaseAdmin.from("customers").select("id, email, address, apt_no");
      const owner = (allCustomers ?? []).find((c) => secondCleanCodeFor(c.id) === couponNormalized);
      const fail = (msg: string) => NextResponse.json({ error: msg }, { status: 400 });
      if (!owner) return fail(`Code ${couponNormalized} isn't one we recognize. Use the code from your Manhattan Mint text, or remove it to book at the regular price.`);
      if ((owner.email || "").toLowerCase() !== body.email.trim().toLowerCase()) return fail(`Code ${couponNormalized} belongs to a different account. Book with the same email you used for your first clean.`);
      const norm = (v: string | null | undefined) => (v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (norm(owner.address).slice(0, 12) !== norm(body.address).slice(0, 12)) return fail("Your free second clean is for the same apartment as your first. Use the same address, or remove the code to book a different place at the regular price.");
      const { data: firsts } = await supabaseAdmin.from("bookings").select("id, completed_at, service_date").eq("customer_id", owner.id).eq("coupon_code", SECOND_PROMO_CODE).eq("status", "completed").order("completed_at", { ascending: false }).limit(1);
      const first = firsts?.[0];
      if (!first) return fail("Your free second clean unlocks once your first clean is complete. Check back after it's done, or remove the code to book now at the regular price.");
      const doneAt = new Date(first.completed_at || `${first.service_date}T12:00:00`);
      const deadline = new Date(doneAt.getTime() + SECOND_WINDOW_DAYS * 86400000);
      if (new Date(`${body.serviceDate}T12:00:00`) > deadline) return fail(`Your free second clean had to be booked for a date by ${deadline.toISOString().slice(0, 10)}, within ${SECOND_WINDOW_DAYS} days of your first. Remove the code to book at the regular price, or text us and we'll see what we can do.`);
      const { data: used } = await supabaseAdmin.from("bookings").select("id").eq("coupon_code", couponNormalized).neq("status", "cancelled").limit(1);
      if (used?.length) return fail(`Code ${couponNormalized} has already been used for your free second clean.`);
    }

    // ── Friend (referral) code guard ────────────────────────────────────────
    // MINT + 6 hex is a customer's personal code (see src/lib/referral.ts). It
    // must belong to a real customer, can't be used by that customer on
    // themselves, and like the other first-clean codes only works for a new
    // booker. The referrer's $50 credit is applied after the friend's clean
    // completes (scripts/apply-referral-credits.mjs).
    if (isReferralCode(couponNormalized)) {
      const { data: allCustomers } = await supabaseAdmin.from("customers").select("id, email");
      const referrer = (allCustomers ?? []).find((c) => referralCodeFor(c.id) === couponNormalized);
      if (!referrer) {
        return NextResponse.json(
          { error: `Code ${couponNormalized} isn't a friend code we recognize. Double-check it with whoever sent it, or remove it to book at the regular price.` },
          { status: 400 },
        );
      }
      if ((referrer.email || "").toLowerCase() === body.email.trim().toLowerCase()) {
        return NextResponse.json(
          { error: `${couponNormalized} is your own friend code. It's for neighbors and friends: remove it to book, and you'll get $${REFERRAL_REFERRER_CREDIT} off your next clean when someone books with it.` },
          { status: 400 },
        );
      }
    }

    if (FIRST_CLEAN_COUPONS.includes(couponNormalized) || isReferralCode(couponNormalized)) {
      const { data: priorCustomer } = await supabaseAdmin
        .from("customers")
        .select("id")
        .eq("email", body.email.toLowerCase().trim())
        .maybeSingle();
      if (priorCustomer) {
        const { data: priorBookings } = await supabaseAdmin
          .from("bookings")
          .select("id")
          .eq("customer_id", priorCustomer.id)
          .in("status", ["confirmed", "in_progress", "completed"])
          .limit(1);
        if (priorBookings?.length) {
          return NextResponse.json(
            { error: `Code ${couponNormalized} is for first-time customers only. Remove it (or ask us about recurring plans — they save up to 20% on every clean) and try again.` },
            { status: 400 },
          );
        }
      }
    }

    const stripeKey = process.env.STRIPE_SECRET_KEY;
    const sendgridApiKey = process.env.SENDGRID_API_KEY;
    const sendgridFrom = process.env.SENDGRID_FROM_EMAIL;
    const calendarId = process.env.GOOGLE_CALENDAR_ID;
    const siteUrl = publicSiteUrl(process.env.NEXT_PUBLIC_SITE_URL);
    const { email: googleServiceEmail, privateKey: googlePrivateKey } = getGoogleCredentials();

    const integrations = {
      stripeConfigured: Boolean(stripeKey),
      emailConfigured: Boolean(sendgridApiKey && sendgridFrom),
      calendarConfigured: Boolean(calendarId && googleServiceEmail && googlePrivateKey),
    };

    // ── Duplicate guard ──────────────────────────────────────────────────────
    // If this customer already saved a booking for the same service date in the
    // last 2 hours, treat this as a retry of the same booking. Prevents the
    // duplicate calendar events / bookings that happen when a customer clicks
    // "Save Booking" again after a transient error.
    try {
      const { data: existingCustomer } = await supabaseAdmin
        .from("customers")
        .select("id")
        .eq("email", body.email)
        .maybeSingle();

      if (existingCustomer) {
        const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
        const { data: recentDup } = await supabaseAdmin
          .from("bookings")
          .select("id")
          .eq("customer_id", existingCustomer.id)
          .eq("service_date", body.serviceDate)
          .gte("created_at", twoHoursAgo)
          .limit(1);

        if (recentDup?.length) {
          console.log("Duplicate booking retry detected — returning existing booking", recentDup[0].id);
          return NextResponse.json({ ok: true, bookingId: recentDup[0].id, duplicate: true });
        }
      }
    } catch (dupErr) {
      console.error("Duplicate check failed (continuing with booking):", dupErr);
    }

    const fullName = `${body.firstName} ${body.lastName}`.trim();
    const fullAddress = `${body.address}${body.aptNo ? `, Apt ${body.aptNo}` : ""}`;
    const isHourlyBooking = Boolean(body.serviceSummary?.startsWith("Hourly clean"));
    const extrasLabel = body.selectedExtras.length
      ? body.selectedExtras.map((x) => `${x.label} ($${x.price})`).join(", ")
      : "None";

    const hasCardOnFile = Boolean(
      integrations.stripeConfigured && body.stripePaymentMethodId && body.stripeCustomerId
    );

    // ── Authorization hold ─────────────────────────────────────────────────
    // Reserve the full amount on the card now. A card with no funds fails
    // here, before anything is saved, instead of at Job Complete. Only a card
    // fault bounces the booking; a Stripe/network fault lets it through with a
    // loud warning to the owner, and the day-before reminder retries the hold.
    let holdId: string | null = null;
    let holdNote = hasCardOnFile ? "" : "no card on file";

    // NY sales tax on top for new customers (2026-10-10). A returning customer
    // (any booking before TAX_START_AT) keeps pre-tax pricing for now.
    const { data: priorCustomer } = await supabaseAdmin.from("customers").select("id").eq("email", body.email).maybeSingle();
    const taxable = body.pricing.total > 0 && (await isTaxableBooking({ customerId: priorCustomer?.id ?? null }));
    const tax = taxable ? await quoteTax({ amountDollars: body.pricing.total, address: body.address, aptNo: body.aptNo, reference: "booking" }) : null;
    const taxDollars = tax ? tax.taxCents / 100 : 0;
    const amountDue = Math.round((body.pricing.total + taxDollars) * 100) / 100;
    const taxRowHtml = tax && tax.taxCents > 0
      ? `<tr><td style="padding:5px 0;color:#555;font-size:14px;">Sales tax (${tax.jurisdiction ?? "NY"} ${tax.ratePct ?? ""}%)</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">$${taxDollars.toFixed(2)}</td></tr>`
      : "";
    const dueLabel = tax && tax.taxCents > 0 ? `$${amountDue.toFixed(2)}` : `$${body.pricing.total}`;

    if (hasCardOnFile && body.pricing.total > 0) {
      const hold = await placeHold({
        stripeCustomerId: body.stripeCustomerId as string,
        paymentMethodId: body.stripePaymentMethodId,
        amount: amountDue,
        description: `Manhattan Mint clean — ${body.serviceDate} (${body.serviceSummary || `${body.bedrooms} BR / ${body.bathrooms} BA`})`,
        metadata: tax ? taxMetadata(tax) : undefined,
      });
      if (hold.ok) {
        holdId = hold.paymentIntentId;
        holdNote = `$${hold.amount} hold placed`;
      } else if (hold.declined) {
        console.warn("booking refused — card declined at hold", hold.code);
        return NextResponse.json({ error: hold.error, cardDeclined: true, code: hold.code ?? null }, { status: 402 });
      } else {
        console.error("Hold could not be placed (booking continues):", hold.error);
        holdNote = `⚠️ hold NOT placed (${hold.error.slice(0, 120)}) — will retry the day before`;
      }
    } else if (hasCardOnFile) {
      holdNote = "$0 booking, no hold";
    }

    // ── Stripe + Google Calendar in parallel — non-fatal if either fails ────
    // Card saved at checkout: update the customer created in create-setup-intent
    // with full booking metadata and set the confirmed card as default.
    // No card saved (card entry failed / Stripe blocked in customer's browser):
    // create a customer anyway and generate a Checkout link (setup mode) so the
    // customer can add their card from a plain hosted Stripe page.
    let cardSetupUrl: string | undefined;

    const [stripeResult, calendarResult] = await Promise.allSettled([
      integrations.stripeConfigured
        ? (async () => {
            const stripe = new Stripe(stripeKey as string, { apiVersion: "2026-02-25.clover" });
            if (hasCardOnFile) {
              await stripe.customers.update(body.stripeCustomerId as string, {
                name: fullName,
                phone: body.phone,
                invoice_settings: { default_payment_method: body.stripePaymentMethodId },
                metadata: {
                  address: fullAddress,
                  serviceDate: body.serviceDate,
                  frequency: body.frequency,
                  bookingTotal: String(body.pricing.total),
                },
              });
              return body.stripeCustomerId;
            }
            const customer = await stripe.customers.create({
              email: body.email,
              name: fullName,
              phone: body.phone,
              metadata: {
                address: fullAddress,
                serviceDate: body.serviceDate,
                frequency: body.frequency,
                bookingTotal: String(body.pricing.total),
                cardCapture: "pending — link sent at booking",
              },
            });
            // Short, durable link (app/card/route.ts) instead of a 400-char Checkout URL that dies in 24h.
            cardSetupUrl = cardUrl(customer.id, siteUrl);
            return customer.id;
          })()
        : Promise.resolve(undefined),

      integrations.calendarConfigured
        ? (async () => {
            const auth = new google.auth.JWT({
              email: googleServiceEmail,
              key: googlePrivateKey,
              scopes: ["https://www.googleapis.com/auth/calendar"],
              subject: process.env.GOOGLE_CALENDAR_OWNER_EMAIL || "hello@manhattanmintnyc.com",
            });
            const calendar = google.calendar({ version: "v3", auth });
            const recurrence = getRecurrenceRule(body.frequency);
            const calendarDescription = [
              ...(!hasCardOnFile ? ["⚠️ NO CARD ON FILE — setup link sent to customer", ""] : []),
              `Customer: ${fullName}`,
              `Phone: ${body.phone}`,
              `Email: ${body.email}`,
              `Service: ${body.serviceSummary || `${body.bedrooms} BR / ${body.bathrooms} BA`}`,
              `Frequency: ${body.frequency}`,
              `Preferred Time: ${body.preferredTimeRanges?.length ? body.preferredTimeRanges.join(", ") : "Flexible"}`,
              `Extras: ${extrasLabel}`,
              ``,
              `Entry: ${entryLabel}`,
              `Entry Details: ${entryDetails || "-"}`,
              `${body.hasPets === "yes" ? "🐾 " : ""}${petsLine}`,
              `Cleaning Notes: ${body.cleaningNotes || "-"}`,
              ``,
              `Total: $${body.pricing.total}`,
            ].join("\n");
            await calendar.events.insert({
              calendarId,
              requestBody: {
                summary: `${body.frequency !== "One-Time" ? "🔁 " : ""}${!hasCardOnFile ? "⚠️ " : ""}New Cleaning Booking - ${fullName}`,
                location: fullAddress,
                description: calendarDescription,
                ...getCalendarTimes(body.serviceDate, body.preferredTimeRanges),
                ...(recurrence ? { recurrence } : {}),
              },
            });
          })()
        : Promise.resolve(undefined),
    ]);

    const stripeCustomerId =
      stripeResult.status === "fulfilled" ? (stripeResult.value as string | undefined) : undefined;

    if (stripeResult.status === "rejected") {
      console.error("Stripe step failed (booking still saved):", stripeResult.reason);
    }
    if (calendarResult.status === "rejected") {
      console.error("Google Calendar error (booking still saved):", calendarResult.reason);
    }

    // ── Supabase: upsert customer + insert booking ──────────────────────────
    let supabaseBookingId: string | undefined;
    let supabaseCustomerId: string | undefined;
    try {
      // Upsert customer by email — if they've booked before, update their latest info
      const { data: customer, error: customerError } = await supabaseAdmin
        .from("customers")
        .upsert(
          {
            first_name: body.firstName,
            last_name: body.lastName,
            email: body.email,
            phone: body.phone,
            address: body.address,
            apt_no: body.aptNo || null,
            key_access: body.keyAccess,
            access_notes: accessNotesWithPets,
            sms_reminder: body.smsReminder,
            stripe_customer_id: stripeCustomerId || null,
          },
          { onConflict: "email", ignoreDuplicates: false }
        )
        .select("id")
        .single();

      if (customerError || !customer) {
        console.error("Supabase customer upsert failed:", customerError);
      } else {
        supabaseCustomerId = customer.id;
        // Insert booking linked to this customer
        const { data: booking, error: bookingError } = await supabaseAdmin
          .from("bookings")
          .insert({
            customer_id: customer.id,
            status: "pending",
            frequency: body.frequency,
            bedrooms: body.bedrooms || null,
            bathrooms: body.bathrooms || null,
            service_summary: body.serviceSummary || null,
            service_date: body.serviceDate,
            preferred_time_ranges: body.preferredTimeRanges || [],
            selected_extras: body.selectedExtras || [],
            cleaning_notes: body.cleaningNotes || null,
            coupon_code: body.couponCode || null,
            pricing_total: body.pricing.total,
            pricing_subtotal: body.pricing.subtotal,
            pricing_next_clean_total: body.pricing.nextCleanTotal ?? null,
            stripe_payment_method_id: body.stripePaymentMethodId || null,
            stripe_customer_id: stripeCustomerId || null,
            // The hold's PaymentIntent; becomes the charge when captured at Job Complete.
            stripe_charge_id: holdId,
          })
          .select("id")
          .single();

        if (bookingError || !booking) {
          console.error("Supabase booking insert failed:", bookingError);
        } else {
          supabaseBookingId = booking.id;
          console.log("Supabase booking saved:", supabaseBookingId);
          // Lead source, written after the insert so a database that has not run
          // the 2026-12-31 migration still saves the booking.
          if (leadSource) {
            const { error: sourceError } = await supabaseAdmin.from("bookings").update({ lead_source: leadSource } as never).eq("id", booking.id);
            if (sourceError) console.error("[submit] lead_source not saved:", sourceError.message);
          }
          // Broker attribution, written after the insert so a database that
          // hasn't run the 2026-10-30 migration still saves the booking.
          if (brokerPartner) {
            await attributeBooking(booking.id, brokerPartner.code);
            const outcome = await attributeCustomer(customer.id, brokerPartner.code, booking.id);
            console.log(`[brokers] ${brokerPartner.code} booking ${booking.id}: customer ${outcome}`);
          }
        }
      }
    } catch (supabaseError) {
      // Non-fatal: notifications still go out even if Supabase write fails
      console.error("Supabase error (booking still processed):", supabaseError);
    }
    // ── End Supabase ────────────────────────────────────────────────────────

    // ── Notifications — ALL non-fatal, owner + customer, email + SMS ────────
    // The booking is already saved above. Nothing past this point may throw the
    // request into a 500: a notification failure must never make the customer
    // see an error (that is what caused retry-duplicates and missed jobs).
    const serviceLabel = body.serviceSummary || `${body.bedrooms} BR / ${body.bathrooms} BA`;
    const eventDescription = [
      ...(!hasCardOnFile ? ["⚠️ NO CARD ON FILE — customer was sent a secure card setup link", ""] : []),
      `Customer: ${fullName}`,
      `Email: ${body.email}`,
      `Phone: ${body.phone}`,
      `SMS Reminder: ${body.smsReminder ? "Yes" : "No"}`,
      `Address: ${fullAddress}`,
      `Frequency: ${body.frequency}`,
      `Service: ${serviceLabel}`,
      ...(!isHourlyBooking ? [`Bedrooms: ${body.bedrooms}`, `Bathrooms: ${body.bathrooms}`] : []),
      `Extras: ${extrasLabel}`,
      `Preferred Time: ${body.preferredTimeRanges?.length ? body.preferredTimeRanges.join(", ") : "Flexible"}`,
      `Entry: ${entryLabel}`,
      `Entry Details: ${entryDetails || "-"}`,
      `${body.hasPets === "yes" ? "🐾 " : ""}${petsLine}`,
      `Cleaning Notes: ${body.cleaningNotes || "-"}`,
      `Coupon: ${body.couponCode || "None"}`,
      `Heard about us: ${leadSourceLabel(leadSource)}`,
      ...(brokerPartner ? [`Referred by: ${brokerPartner.name} (broker code ${brokerPartner.code}, fee on completion)`] : []),
      `Payment Method: card`,
      `Card On File: ${hasCardOnFile ? "Yes" : "NO — setup link sent"}`,
      `Card Hold: ${holdNote}${holdId ? ` (${holdId})` : ""}`,
      ...(cardSetupUrl ? [`Card Setup Link: ${cardSetupUrl}`] : []),
      `Stripe Payment Method ID: ${body.stripePaymentMethodId || "n/a"}`,
      `Stripe Customer ID: ${stripeCustomerId || "n/a"}`,
      `Card Charge Timing: ${body.cardChargeTiming || "AFTER appointment"}`,
      `Booking Total: $${body.pricing.total}${tax && tax.taxCents > 0 ? ` + $${taxDollars.toFixed(2)} NY sales tax = $${amountDue.toFixed(2)}` : ""}`,
      `Next Clean Total: $${body.pricing.nextCleanTotal ?? body.pricing.total}`,
    ].join("\n");

    if (integrations.emailConfigured) {
      sgMail.setApiKey(sendgridApiKey as string);
    }
    const internalRecipients = (process.env.SENDGRID_TO_EMAIL || sendgridFrom || "")
      .split(",")
      .map((e) => e.trim())
      .filter(Boolean);
    const ownerPhones = (process.env.OWNER_NOTIFY_PHONE || "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);

    const paymentLineHtml = hasCardOnFile
      ? holdId
        ? `<p style="margin:0 0 6px;color:#555;font-size:14px;">💳 <strong>Payment:</strong> We placed a temporary ${dueLabel} hold on your card to reserve your spot — it may show as pending at your bank. Your card is only charged after your appointment is complete.</p>`
        : `<p style="margin:0 0 6px;color:#555;font-size:14px;">💳 <strong>Payment:</strong> Your card is on file and will be charged after your appointment is complete. The day before your clean we place a temporary hold for the amount, which may show as pending at your bank.</p>`
      : `<p style="margin:0 0 6px;color:#555;font-size:14px;">💳 <strong>Payment:</strong> We couldn't save a card during booking. Please add one securely here: <a href="${cardSetupUrl || `${siteUrl}/quote`}" style="color:#2d6a4f;">Add card</a>. Your card is only charged after your appointment.</p>`;

    // Every customer gets a personal friend code in the confirmation: $50 off
    // a neighbor's first clean, $50 off the customer's next one when it's done.
    const friendCode = supabaseCustomerId ? referralCodeFor(supabaseCustomerId) : null;
    const friendLink = friendCode ? referralLink(friendCode, siteUrl) : null;
    const referralHtml = friendCode
      ? `<table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7f5;border-radius:8px;padding:18px 24px;margin-bottom:24px;">
            <tr><td>
              <p style="margin:0 0 8px;color:#0f0f0f;font-size:14px;font-weight:600;">🏢 Know a neighbor who needs a cleaner?</p>
              <p style="margin:0 0 6px;color:#555;font-size:13px;">Your friend code is <strong style="color:#2d6a4f;letter-spacing:0.04em;">${friendCode}</strong>. Anyone who books with it gets <strong>$${REFERRAL_FRIEND_DISCOUNT} off their first clean</strong>, and you get <strong>$${REFERRAL_REFERRER_CREDIT} off your next one</strong> once theirs is done.</p>
              <p style="margin:0;color:#555;font-size:13px;">Same building, same day is our favorite kind of booking. Share this link: <a href="${friendLink}" style="color:#2d6a4f;">${friendLink}</a></p>
            </td></tr>
          </table>`
      : "";
    const referralSms = friendCode
      ? ` Know a neighbor who needs a cleaner? Your friend code ${friendCode} gets them $${REFERRAL_FRIEND_DISCOUNT} off their first clean and you $${REFERRAL_REFERRER_CREDIT} off your next: ${friendLink}`
      : "";
    // Account link (2026-10-09): visits, move/skip, card, friend code, one page, no login.
    const accountSms = supabaseCustomerId ? ` Your account (visits, card, friend code): ${accountUrl(supabaseCustomerId, siteUrl)}` : "";

    const notificationResults = await Promise.allSettled([
      // 1. Owner alert email — FIRST priority
      integrations.emailConfigured && internalRecipients.length
        ? sgMail.send({
            to: internalRecipients,
            from: { email: sendgridFrom as string, name: process.env.SENDGRID_FROM_NAME || "Manhattan Mint" },
            subject: `${hasCardOnFile ? "" : "⚠️ NO CARD — "}New Booking — ${fullName} · ${body.serviceDate} · $${body.pricing.total}`,
            text: eventDescription,
          })
        : Promise.reject(new Error("email not configured")),

      // 2. Owner alert SMS — independent of SendGrid, so booking alerts survive email outages.
      // OWNER_NOTIFY_PHONE supports a comma-separated list (e.g. personal cell + company line).
      ownerPhones.length
        ? Promise.all(
            ownerPhones.map((phone) =>
              sendSms({
                to: phone,
                body: `NEW BOOKING${hasCardOnFile ? (holdId ? " (hold ✓)" : " (⚠️ NO HOLD)") : " (NO CARD!)"}: ${fullName}, ${body.serviceDate}, ${serviceLabel}, $${body.pricing.total}${tax && tax.taxCents > 0 ? ` + $${taxDollars.toFixed(2)} tax` : ""}, ${fullAddress}. Ph: ${body.phone}. Heard via: ${leadSourceLabel(leadSource)}.${brokerPartner ? ` Referred by ${brokerPartner.name} (${brokerPartner.code}).` : ""}`,
                bookingId: supabaseBookingId ?? null,
                cleanerId: null,
                recipientType: "customer",
                eventType: "other",
              }).then((r) => {
                if (!r.ok) throw new Error(r.errorMessage || `owner SMS to ${phone} failed`);
              })
            )
          )
        : Promise.reject(new Error("OWNER_NOTIFY_PHONE not set")),

      // 3. Customer confirmation email
      integrations.emailConfigured
        ? sgMail.send({
            to: body.email,
            from: { email: sendgridFrom as string, name: process.env.SENDGRID_FROM_NAME || "Manhattan Mint" },
            subject: "Booking received, one step left — Manhattan Mint",
            html: `
<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#f7f7f5;font-family:'DM Sans',Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7f5;padding:40px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
        <tr><td style="background:#2d6a4f;padding:32px 40px;">
          <h1 style="margin:0;color:#fff;font-size:22px;font-weight:600;letter-spacing:-0.3px;">Manhattan Mint</h1>
          <p style="margin:6px 0 0;color:rgba(255,255,255,0.8);font-size:13px;">NYC Residential Cleaning</p>
        </td></tr>
        <tr><td style="padding:36px 40px;">
          <h2 style="margin:0 0 8px;color:#0f0f0f;font-size:20px;font-weight:600;">We got your booking, ${body.firstName}!</h2>
          <p style="margin:0 0 14px;color:#555;font-size:15px;">We're holding <strong>${body.serviceDate}</strong> for you. One step left: we'll text you at ${body.phone} with your cleaner's arrival time.</p>
          <p style="margin:0 0 28px;color:#0f0f0f;font-size:15px;background:#fff8e6;border-radius:8px;padding:12px 16px;"><strong>Please reply to that text (or to this email) by 8pm the evening before your clean</strong> so we can lock it in. If we can't reach you by then, we'll move your clean to the next open day and release the card hold.</p>

          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7f5;border-radius:8px;padding:20px 24px;margin-bottom:24px;">
            <tr><td style="padding:5px 0;color:#555;font-size:14px;width:140px;">Service</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">${serviceLabel}</td></tr>
            <tr><td style="padding:5px 0;color:#555;font-size:14px;">Frequency</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">${body.frequency}</td></tr>
            <tr><td style="padding:5px 0;color:#555;font-size:14px;">Date</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">${body.serviceDate}</td></tr>
            <tr><td style="padding:5px 0;color:#555;font-size:14px;">Preferred Time</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">${body.preferredTimeRanges?.length ? body.preferredTimeRanges.join(", ") : "Flexible"}</td></tr>
            <tr><td style="padding:5px 0;color:#555;font-size:14px;">Address</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">${fullAddress}</td></tr>
            ${body.selectedExtras.length ? `<tr><td style="padding:5px 0;color:#555;font-size:14px;vertical-align:top;">Extras</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">${extrasLabel}</td></tr>` : ""}
            ${taxRowHtml ? `<tr><td style="padding:5px 0;color:#555;font-size:14px;">Clean</td><td style="padding:5px 0;color:#0f0f0f;font-size:14px;font-weight:500;">$${body.pricing.total}</td></tr>${taxRowHtml}` : ""}
            <tr><td style="padding:8px 0 0;color:#555;font-size:14px;border-top:1px solid #e0e0e0;">Total</td><td style="padding:8px 0 0;color:#2d6a4f;font-size:16px;font-weight:700;border-top:1px solid #e0e0e0;">${dueLabel}</td></tr>
          </table>

          ${paymentLineHtml}
          ${body.frequency !== "One-Time" ? `<p style="margin:0 0 24px;color:#555;font-size:14px;">🔁 <strong>Recurring rate:</strong> $${body.pricing.nextCleanTotal ?? body.pricing.total} per clean starting with your second visit.</p>` : `<p style="margin:0 0 24px;"></p>`}

          ${referralHtml}
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f0f7f4;border-radius:8px;padding:18px 24px;margin-bottom:24px;">
            <tr><td>
              <p style="margin:0 0 10px;color:#0f0f0f;font-size:14px;font-weight:600;">✨ How to prep for your clean</p>
              <p style="margin:0 0 6px;color:#555;font-size:13px;">💎 To keep your treasured items safe, please store away jewelry, cash, and fragile valuables — it lets your cleaner work confidently in every corner.</p>
              <p style="margin:0 0 6px;color:#555;font-size:13px;">🐶 If you have pets, let us know how they like to say hello (or set them up in a comfy spot).</p>
              <p style="margin:0;color:#555;font-size:13px;">🔑 Getting in: we have "${entryMethod === "home" ? "You'll be home to let the cleaner in" : entryLabel.replace(" (see details)", ", with your notes")}". If that changes, reply to this email so your cleaner isn't left outside.</p>
            </td></tr>
          </table>

          <p style="margin:0;color:#888;font-size:13px;">Questions? Reply to this email or text us at <a href="tel:+19148637902" style="color:#2d6a4f;">(914) 863-7902</a>.</p>
        </td></tr>
        <tr><td style="background:#f7f7f5;padding:20px 40px;text-align:center;">
          <p style="margin:0;color:#aaa;font-size:12px;">Manhattan Mint NYC LLC · New York, NY · <a href="https://manhattanmintnyc.com" style="color:#aaa;">manhattanmintnyc.com</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
          })
        : Promise.reject(new Error("email not configured")),

      // 4. Customer confirmation SMS (includes card setup link when no card saved)
      body.phone
        ? sendSms({
            to: body.phone,
            body: hasCardOnFile
              ? `Thanks for booking Manhattan Mint, ${body.firstName}. One step left: we'll text you your cleaner's arrival time. Please reply by 8pm the evening before your clean so we can lock it in, or we'll need to move it to the next open day. If you need to cancel or reschedule, please give us at least 24 hours notice.${accountSms}${referralSms} — Manhattan Mint NYC`
              : `Thanks for booking Manhattan Mint, ${body.firstName}! One last step — add your card securely here (charged only after your clean): ${cardSetupUrl || siteUrl} — Manhattan Mint NYC`,
            bookingId: supabaseBookingId ?? null,
            cleanerId: null,
            recipientType: "customer",
            eventType: "other",
          }).then((r) => {
            if (!r.ok) throw new Error(r.errorMessage || "customer SMS failed");
          })
        : Promise.reject(new Error("no customer phone")),
    ]);

    const [ownerEmail, ownerSms, customerEmail, customerSms] = notificationResults.map((r) =>
      r.status === "fulfilled" ? "sent" : `failed: ${(r as PromiseRejectedResult).reason?.message || r}`
    );
    const notifications = { ownerEmail, ownerSms, customerEmail, customerSms };

    for (const [channel, result] of Object.entries(notifications)) {
      if (result !== "sent") console.error(`Notification ${channel} — ${result}`);
    }

    // If the owner alert email failed, warn by SMS so an email outage is
    // discovered at the first affected booking — not weeks later in dispatch.
    if (ownerEmail !== "sent" && ownerSms === "sent" && ownerPhones.length) {
      try {
        await sendSms({
          to: ownerPhones[0],
          body: `⚠️ Manhattan Mint: booking alert EMAILS are failing (${ownerEmail.slice(0, 100)}). Check SendGrid. SMS alerts still working — booking details in admin dispatch.`,
          bookingId: supabaseBookingId ?? null,
          cleanerId: null,
          recipientType: "customer",
          eventType: "other",
        });
      } catch (warnErr) {
        console.error("Email-outage warning SMS failed:", warnErr);
      }
    }

    console.log("booking submitted", {
      customer: fullName,
      serviceDate: body.serviceDate,
      address: fullAddress,
      total: body.pricing.total,
      hasCardOnFile,
      hold: holdNote,
      cardSetupUrl: cardSetupUrl ? "generated" : "n/a",
      stripeCustomerId,
      supabaseBookingId,
      calendarCreated: calendarResult.status === "fulfilled",
      notifications,
      integrations,
    });

    return NextResponse.json({ ok: true, integrations, notifications, bookingId: supabaseBookingId });
  } catch (error) {
    console.error("booking submit error", error);
    return NextResponse.json({ error: "Failed to submit booking" }, { status: 500 });
  }
}
