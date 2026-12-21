import Stripe from "stripe";
import { supabaseAdmin } from "@/lib/supabase";
import { sendSms, alreadyTexted } from "@/lib/openphone";
import { cardUrl } from "@/lib/manage-token";
import { arrivalTagFor, isPlaceholderEmail } from "@/lib/arrival-window";
import { hasActiveSubscription, hasCardOnFile, inspectHold } from "@/lib/stripe-hold";
import { isInvoicePayCustomer } from "@/lib/stripe-invoice";

// Card requests before the clean (owner decision 2026-12-21).
//
// A booking with no card on file ends in an invoice the owner has to chase.
// So the nightly run asks the customer for a card ahead of time:
//   - two days before the clean: one text with their save-your-card link
//   - the day before, if there is still no card: one reminder
// Once a card is saved, the /card route stamps it on the booking and the
// day-before hold pass in /api/reminders places the hold as usual.
//
// Nobody is cancelled for ignoring these (card is not required to book, owner
// 2026-10-18). The invoice-pay allow-list and subscription customers are never
// asked. Each text names the clean's date, and the text thread is checked for
// that exact wording first, so a repeated run cannot ask twice.
//
// Set CARD_REQUEST_ENABLED=false in Netlify to pause all customer card texts.

export const SIGN_OFF = "Manhattan Mint Luxury Cleaning";

export function cardRequestsEnabled(): boolean {
  return process.env.CARD_REQUEST_ENABLED !== "false";
}

const nyDate = (daysAhead: number) =>
  new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

const longDate = (isoDate: string) =>
  new Date(isoDate + "T12:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

/** The date phrase is also the dedupe key, so both texts for one clean stay distinct from any other clean's. */
export function cardRequestBody(opts: { firstName: string; serviceDate: string; arrival: string | null; link: string }): { body: string; needle: string } {
  const needle = `clean is ${longDate(opts.serviceDate)}`;
  const when = opts.arrival ? `${needle}, arriving ${opts.arrival}` : needle;
  return {
    needle,
    body: `Hi ${opts.firstName}, your Manhattan Mint ${when}. Please add a card here before then: ${opts.link} Nothing is charged until the clean is complete.\n${SIGN_OFF}`,
  };
}

export function cardNudgeBody(opts: { firstName: string; serviceDate: string; link: string }): { body: string; needle: string } {
  const needle = `add a card before tomorrow's clean (${longDate(opts.serviceDate)})`;
  return {
    needle,
    body: `Hi ${opts.firstName}, a reminder to ${needle}: ${opts.link}\n${SIGN_OFF}`,
  };
}

export function cardDeclinedBody(opts: { firstName: string; serviceDate: string; link: string }): { body: string; needle: string } {
  const needle = `was declined for tomorrow's clean (${longDate(opts.serviceDate)})`;
  return {
    needle,
    body: `Hi ${opts.firstName}, the card on file with Manhattan Mint ${needle}. Please add another card here before the clean: ${opts.link}\n${SIGN_OFF}`,
  };
}

/** Texts the customer once that tomorrow's hold was declined. Returns whether a text went out (now or earlier). */
export async function textCardDeclined(opts: {
  bookingId: string;
  firstName: string | null | undefined;
  phone: string | null | undefined;
  serviceDate: string;
  stripeCustomerId: string;
  siteUrl: string;
}): Promise<boolean> {
  if (!cardRequestsEnabled() || !opts.phone) return false;
  const { body, needle } = cardDeclinedBody({
    firstName: opts.firstName || "there",
    serviceDate: opts.serviceDate,
    link: cardUrl(opts.stripeCustomerId, opts.siteUrl),
  });
  if (await alreadyTexted(opts.phone, needle)) return true;
  const res = await sendSms({ to: opts.phone, body, bookingId: opts.bookingId, recipientType: "customer", eventType: "other" });
  return res.ok;
}

// A hand-booked customer may have no Stripe customer at all; the card link
// needs one to save the card against.
async function ensureStripeCustomer(customer: any, bookingId: string): Promise<string | null> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const stripe = new Stripe(key, { apiVersion: "2026-02-25.clover" });
  const email = isPlaceholderEmail(customer?.email) ? null : customer?.email || null;
  try {
    let id: string | null = null;
    if (email) {
      const found = await stripe.customers.list({ email, limit: 1 });
      id = found.data[0]?.id ?? null;
    }
    if (!id) {
      const created = await stripe.customers.create({
        name: `${customer?.first_name ?? ""} ${customer?.last_name ?? ""}`.trim() || undefined,
        ...(email ? { email } : {}),
        ...(customer?.phone ? { phone: customer.phone } : {}),
        metadata: { cardCapture: "card request text", supabase_customer_id: String(customer?.id ?? "") },
      });
      id = created.id;
    }
    const { error } = await supabaseAdmin.from("customers").update({ stripe_customer_id: id }).eq("id", customer.id);
    if (error) console.error("[card-request] could not save Stripe customer on", customer.id, error.message);
    await supabaseAdmin.from("bookings").update({ stripe_customer_id: id }).eq("id", bookingId);
    return id;
  } catch (err: any) {
    console.error("[card-request] Stripe customer lookup/create failed:", err?.message ?? err);
    return null;
  }
}

export type CardRequestResult = {
  bookingId: string;
  customer: string;
  serviceDate: string;
  kind: "first" | "nudge";
  action: "sent" | "would send" | "skipped" | "failed";
  reason?: string;
  body?: string;
};

export async function runCardRequests(opts: { dryRun: boolean; siteUrl: string }) {
  const enabled = cardRequestsEnabled();
  const results: CardRequestResult[] = [];
  let sent = 0;

  // Day before first, then two days out.
  for (const [kind, daysAhead] of [["nudge", 1], ["first", 2]] as const) {
    const serviceDate = nyDate(daysAhead);
    const { data: jobs, error } = await supabaseAdmin
      .from("bookings")
      .select("id, created_at, customer_id, service_date, pricing_total, cleaning_notes, preferred_time_ranges, stripe_charge_id, stripe_customer_id, stripe_payment_method_id, customers(id, first_name, last_name, email, phone, stripe_customer_id)")
      .eq("service_date", serviceDate)
      .in("status", ["pending", "confirmed"]);
    if (error) {
      console.error("[card-request] lookup failed:", error.message);
      return { ok: false, enabled, dryRun: opts.dryRun, error: error.message, sent, results };
    }

    const seenCustomers = new Set<string>();
    for (const job of jobs ?? []) {
      const customer = job.customers as any;
      const first = customer?.first_name || "there";
      const push = (action: CardRequestResult["action"], extra: Partial<CardRequestResult> = {}) =>
        results.push({ bookingId: job.id, customer: first, serviceDate, kind, action, ...extra });
      const skip = (reason: string) => push("skipped", { reason });

      if ((job.pricing_total ?? 0) <= 0) { skip("$0 clean"); continue; }
      let stripeCustomerId: string | null = job.stripe_customer_id || customer?.stripe_customer_id || null;
      if (isInvoicePayCustomer(stripeCustomerId)) { skip("invoice-pay customer"); continue; }
      if (stripeCustomerId) {
        const held = await inspectHold(job.stripe_charge_id);
        if (held.state === "captured") { skip("already paid"); continue; }
        if (held.state === "held") { skip("hold already in place"); continue; }
        if (await hasCardOnFile(stripeCustomerId, job.stripe_payment_method_id)) { skip("card on file"); continue; }
        if (await hasActiveSubscription(stripeCustomerId)) { skip("subscription"); continue; }
      }
      if (!customer?.phone) { skip("no phone on file"); continue; }
      if (seenCustomers.has(job.customer_id)) { skip("second clean the same day"); continue; }
      seenCustomers.add(job.customer_id);
      // The booking form texts the card link itself when someone books without
      // a card; don't follow it with another text the same afternoon.
      if (Date.now() - new Date(job.created_at).getTime() < 6 * 60 * 60 * 1000) { skip("booked in the last 6 hours"); continue; }

      const live = enabled && !opts.dryRun;
      if (!stripeCustomerId && live) {
        stripeCustomerId = await ensureStripeCustomer(customer, job.id);
        if (!stripeCustomerId) { push("failed", { reason: "could not create a Stripe customer for the card link" }); continue; }
      }
      const link = stripeCustomerId ? cardUrl(stripeCustomerId, opts.siteUrl) : "<card link, made when the text is sent>";
      const { body, needle } =
        kind === "first"
          ? cardRequestBody({ firstName: first, serviceDate, arrival: arrivalTagFor(job, "card request"), link })
          : cardNudgeBody({ firstName: first, serviceDate, link });

      if (await alreadyTexted(customer.phone, needle)) { skip("already sent (found in the text thread)"); continue; }
      if (!live) { push("would send", { body }); continue; }

      const res = await sendSms({ to: customer.phone, body, bookingId: job.id, recipientType: "customer", eventType: "other" });
      if (res.ok) { sent++; push("sent"); }
      else push("failed", { reason: res.errorMessage ?? "send failed" });
    }
  }

  console.log(`[card-request]${opts.dryRun ? " (dry run)" : ""}${enabled ? "" : " (disabled)"}: ${sent} sent, ${results.length} looked at`);
  return { ok: true, enabled, dryRun: opts.dryRun, sent, results };
}
