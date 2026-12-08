import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { supabaseAdmin } from "@/lib/supabase";
import { sendSms } from "@/lib/openphone";
import { chargeCustomer } from "@/lib/stripe-charge";
import { captureHold, hasActiveSubscription, inspectHold, releaseHold } from "@/lib/stripe-hold";
import { recordCollection } from "@/lib/stripe-accounting";
import { ensureReviewToken, reviewUrlFor, stampReview } from "@/lib/review-tracking";
import { referralCodeFor, referralLink, publicSiteUrl, REFERRAL_FRIEND_DISCOUNT, REFERRAL_REFERRER_CREDIT, secondCleanCodeFor, SECOND_PROMO_CODE, SECOND_WINDOW_DAYS } from "@/lib/referral";
import { accountUrl } from "@/lib/manage-token";
import { fmtTax, isTaxableBooking, quoteTax, recordTaxTransaction, taxMetadata } from "@/lib/stripe-tax";
import { createBookingInvoice, hasCardOnFile, invoiceSmsBody, isInvoicePayCustomer, type BookingInvoiceResult, type InvoiceCustomer } from "@/lib/stripe-invoice";
import { isOpenLockout, lockoutAlertFor, lockoutColumnsPresent, lockoutWarningSms, ownerPhones } from "@/lib/lockout";
import { resetJobStart } from "@/lib/reset-start";
import { completeOpensAt, finishLocked, finishLockNote, MIN_MINUTES_ON_SITE, nyClock, onTheWayOpensAt } from "@/lib/tap-guards";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const ORDINALS = ["1st", "2nd", "3rd", "4th"];

// A monthly customer on a weekday cadence ("2nd Wednesday each month") has it
// written in cleaning_notes, the same place the arrival window lives. Returns
// { nth, weekday } or null when the notes don't name one.
function monthlyCadence(notes: string | null | undefined) {
  const m = (notes ?? "").match(
    /\b(1st|2nd|3rd|4th|last)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i
  );
  if (!m) return null;
  return { nth: m[1].toLowerCase(), weekday: WEEKDAYS.indexOf(m[2].toLowerCase()) };
}

// The Nth (or last) given weekday of a month. Computed in UTC so the answer
// doesn't depend on the server's timezone.
function nthWeekdayOfMonth(year: number, monthIndex: number, nth: string, weekday: number): Date {
  if (nth === "last") {
    const end = new Date(Date.UTC(year, monthIndex + 1, 0));
    end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() - weekday + 7) % 7));
    return end;
  }
  const first = new Date(Date.UTC(year, monthIndex, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, monthIndex, 1 + offset + 7 * ORDINALS.indexOf(nth)));
}

// Next service date for a recurring frequency, from the just-completed date.
// Monthly follows a weekday cadence when the notes give one (Katherine C. is
// "2nd Wednesday" — adding a calendar month put her on the 3rd Wednesday);
// otherwise it's the same day next month.
function nextServiceDate(serviceDate: string, frequency: string, notes?: string | null): string | null {
  const d = new Date(serviceDate + "T12:00:00Z");
  if (frequency === "Weekly") d.setUTCDate(d.getUTCDate() + 7);
  else if (frequency === "Bi-Weekly") d.setUTCDate(d.getUTCDate() + 14);
  else if (frequency === "Monthly") {
    const cadence = monthlyCadence(notes);
    if (cadence) {
      const next = nthWeekdayOfMonth(d.getUTCFullYear(), d.getUTCMonth() + 1, cadence.nth, cadence.weekday);
      return next.toISOString().slice(0, 10);
    }
    d.setUTCMonth(d.getUTCMonth() + 1);
  } else return null;
  return d.toISOString().slice(0, 10);
}

// Invoice-pay fallback (2026-10-20): no usable card → Stripe invoice + card
// link, texted to the customer. Returns the owner's JOB DONE line and the
// text to send the customer (sent after the completion texts so the invoice
// doesn't land before "your clean is complete").
async function invoiceInsteadOfCharge(opts: {
  bookingId: string;
  booking: { service_date: string; service_summary?: string | null; frequency?: string | null; stripe_customer_id?: string | null };
  customer: InvoiceCustomer;
  stripeCustomerId: string | null;
  amountDollars: number; // before tax
  taxable: boolean;
  reason: string;
  dryRun?: boolean;
}): Promise<{ line: string; sms: string | null; result: BookingInvoiceResult }> {
  const { booking, customer } = opts;
  const result = await createBookingInvoice({
    bookingId: opts.bookingId,
    customer,
    stripeCustomerId: opts.stripeCustomerId,
    amountDollars: opts.amountDollars,
    serviceDate: booking.service_date,
    summary: booking.service_summary || booking.frequency || "",
    taxable: opts.taxable,
    dryRun: opts.dryRun,
  });
  if (!result.ok) {
    return { line: `⚠️ ${opts.reason} — collect $${opts.amountDollars} manually (invoice failed: ${result.error}).`, sms: null, result };
  }
  // The booking may carry no stripe_customer_id while the customer row does;
  // stamp it so the ledger + next visit find the same Stripe customer.
  if (!opts.dryRun && result.stripeCustomerId && !booking.stripe_customer_id) {
    await supabaseAdmin.from("bookings").update({ stripe_customer_id: result.stripeCustomerId }).eq("id", opts.bookingId);
  }
  const sms = invoiceSmsBody({
    firstName: customer.first_name || "there",
    amount: result.amount,
    hostedUrl: result.hostedUrl ?? "<hosted invoice link>",
    cardLink: result.cardLink,
  });
  const amt = Number.isInteger(result.amount) ? `$${result.amount}` : `$${result.amount.toFixed(2)}`;
  const how = [result.emailed ? "emailed" : null, "link texted"].filter(Boolean).join(" + ");
  const line = result.dryRun
    ? `🧾 Would create an invoice for ${amt} (${how}${result.hasCard ? "" : ", card-on-file link included"}).`
    : `🧾 Invoice #${result.number ?? result.invoiceId} for ${amt} ${result.existing ? "already existed," : "sent"} (${how}${result.hasCard ? "" : ", card-on-file link included"}).`;
  return { line, sms, result };
}

export async function POST(req: Request) {
  const { token, bookingId, event, dryRun: bodyDryRun } = await req.json();
  // ?dryRun=1 (or { dryRun: true }) on a "completed" event previews the billing
  // decision — hold / card / subscription / invoice — without writing anything,
  // charging, or texting. Skips the order/date guards so an upcoming job can be
  // checked ahead of time.
  const dryRun = new URL(req.url).searchParams.get("dryRun") === "1" || bodyDryRun === true;

  if (!bookingId || !event) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  // Two ways in: the cleaner's own portal token, or an admin session from
  // /admin/dispatch. The admin path exists so the owner can advance a job on
  // behalf of a cleaner who has no portal token — an outside cover such as a
  // TaskRabbit booking, or a cleaner whose phone is dead mid-job.
  const cookieStore = await cookies();
  const isAdmin = cookieStore.get("mm_admin")?.value === process.env.ADMIN_PASSWORD;

  let cleaner: { id: string; first_name: string; phone: string | null } | null = null;
  let booking: any = null;

  if (token) {
    const { data: c, error: cleanerErr } = await supabaseAdmin
      .from("cleaners")
      .select("id, first_name, phone")
      .eq("portal_token", token)
      .single();

    if (cleanerErr || !c) {
      return NextResponse.json({ ok: false }, { status: 401 });
    }
    cleaner = c;

    // Either cleaner on a 2-person job may advance it.
    const { data: b, error: bookingErr } = await supabaseAdmin
      .from("bookings")
      .select("*, customers(*)")
      .eq("id", bookingId)
      .or(`assigned_cleaner_id.eq.${c.id},second_cleaner_id.eq.${c.id}`)
      .single();

    if (bookingErr || !b) {
      return NextResponse.json({ ok: false }, { status: 403 });
    }
    booking = b;
  } else if (isAdmin) {
    const { data: b, error: bookingErr } = await supabaseAdmin
      .from("bookings")
      .select("*, customers(*)")
      .eq("id", bookingId)
      .single();

    if (bookingErr || !b) {
      return NextResponse.json({ ok: false, error: "Booking not found" }, { status: 404 });
    }
    booking = b;

    // The assigned cleaner may have no cleaners row (outside cover). That is
    // fine — sendSms takes a null cleanerId.
    if (b.assigned_cleaner_id) {
      const { data: c } = await supabaseAdmin
        .from("cleaners")
        .select("id, first_name, phone")
        .eq("id", b.assigned_cleaner_id)
        .single();
      cleaner = c ?? null;
    }
  } else {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const customer = booking.customers as any;
  const now = new Date().toISOString();

  // ── Dry run: preview the billing decision, write nothing ───────────
  if (dryRun) {
    if (event === "locked_out") {
      // Lockout preview: the two texts "Can't get in" would send.
      const alert = lockoutAlertFor({
        bookingId,
        customerName: `${customer.first_name} ${customer.last_name || ""}`.trim(),
        address: [String(customer.address ?? "").trim(), customer.apt_no ? `Apt ${String(customer.apt_no).trim()}` : ""].filter(Boolean).join(" "),
        cleanerName: cleaner?.first_name ?? "Your cleaner",
        lockedOutAt: now,
      });
      return NextResponse.json({
        ok: true,
        dryRun: true,
        event,
        bookingId,
        customer: `${customer.first_name} ${customer.last_name || ""}`.trim(),
        serviceDate: booking.service_date,
        migrated: lockoutColumnsPresent(booking),
        alreadyLockedOut: lockoutColumnsPresent(booking) && isOpenLockout(booking),
        customerSms: lockoutWarningSms({ firstName: customer.first_name, cleanerName: cleaner?.first_name ?? "Your cleaner" }),
        ownerSms: alert.sms,
        resolveUrl: alert.url,
      });
    }
    if (event !== "completed") {
      return NextResponse.json({ ok: false, error: "dryRun previews the completed and locked_out events only" }, { status: 400 });
    }
    const stripeCustomerId = booking.stripe_customer_id || customer.stripe_customer_id || null;
    const price: number = booking.pricing_total ?? 0;
    const taxable = price > 0 && (await isTaxableBooking({ customerId: booking.customer_id, createdAt: booking.created_at }));
    const hold = booking.stripe_charge_id ? await inspectHold(booking.stripe_charge_id) : { state: "none" as const };
    const preview: Record<string, unknown> = {
      ok: true,
      dryRun: true,
      bookingId,
      customer: `${customer.first_name} ${customer.last_name || ""}`.trim(),
      serviceDate: booking.service_date,
      alreadyCompleted: !!booking.completed_at,
      price,
      taxable,
      stripeCustomerId,
      hold: hold.state,
    };
    if (hold.state === "captured") {
      preview.decision = "already charged earlier";
    } else if (hold.state === "held") {
      preview.decision = price > 0 ? `capture hold ($${hold.amount} held)` : "release hold ($0 booking)";
    } else if (price <= 0) {
      preview.decision = "$0 booking, nothing to charge";
    } else if (stripeCustomerId && (await hasActiveSubscription(stripeCustomerId))) {
      preview.decision = "billed by subscription";
    } else if (await hasCardOnFile(stripeCustomerId)) {
      preview.decision = `charge card off-session ($${price}${taxable ? " + tax" : ""})`;
    } else if (!isInvoicePayCustomer(stripeCustomerId)) {
      preview.decision = "no card: owner warned to collect manually (not an invoice-pay customer)";
      preview.ownerLine = stripeCustomerId
        ? `⚠️ AUTO-CHARGE FAILED ($${price}): No payment method on file for this customer — collect manually via /api/bookings/charge.`
        : `⚠️ Payment: NO CARD ON FILE — collect $${price} manually.`;
    } else {
      const inv = await invoiceInsteadOfCharge({
        bookingId, booking, customer, stripeCustomerId, amountDollars: price, taxable,
        reason: "Payment: NO CARD ON FILE", dryRun: true,
      });
      preview.decision = "invoice (invoice-pay customer, no card)";
      preview.ownerLine = inv.line;
      preview.customerSms = inv.sms;
      preview.invoice = inv.result;
    }
    return NextResponse.json(preview);
  }

  // ── Undo "On the way" (2026-12-08), owner only ─────────────────────
  // The customer called it off after the cleaner left (Omid). Puts the job
  // back to not-started without a new date, so it stops showing "On the way"
  // and stops blocking the cleaner's other jobs. Nothing is texted.
  if (event === "reset_start") {
    if (token || !isAdmin) {
      return NextResponse.json({ ok: false, error: "Only the owner can undo a start." }, { status: 403 });
    }
    if (booking.completed_at || ["completed", "cancelled", "lockout"].includes(booking.status)) {
      return NextResponse.json({ ok: false, error: `This job is already ${booking.status}.` }, { status: 409 });
    }
    if (booking.locked_out_at && !booking.lockout_resolved_at) {
      return NextResponse.json({ ok: false, error: "Resolve the lockout first." }, { status: 409 });
    }
    const ok = await resetJobStart(bookingId, "job-event");
    return ok
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ ok: false, error: "Could not reset the job. Try again." }, { status: 500 });
  }

  // ── Order + date guards ────────────────────────────────────────────
  // The portal lists every job a cleaner has, so a mis-tap on the wrong card
  // is one thumb away. On 2026-09-11 a "Mark complete" on a job two days out
  // charged a live card $350 and texted the customer a review link. Enforce
  // the tap order here, not just in the UI, and never start or complete a
  // job before its service date. Dates compare in New York time — the
  // server runs in UTC, where "today" flips at 8pm ET.
  const todayNy = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const isFuture = booking.service_date > todayNy;
  const refuse = (error: string) => NextResponse.json({ ok: false, error }, { status: 409 });

  if (event === "on_the_way" && isFuture) {
    return refuse(`This job is on ${booking.service_date} — it can't be started yet.`);
  }
  if (event === "arrived" && !booking.on_the_way_at) {
    return refuse(`Tap "On the way" first.`);
  }
  if (event === "completed" && (!booking.on_the_way_at || !booking.arrived_at)) {
    return refuse(`Tap "On the way" and "Arrived" before marking the job complete.`);
  }
  if (event === "completed" && isFuture) {
    return refuse(`This job is on ${booking.service_date} — it can't be completed yet.`);
  }
  if (event === "locked_out" && (!booking.arrived_at || isFuture)) {
    return refuse(`Tap "Arrived" first — "Can't get in" is for a cleaner standing at the door.`);
  }
  if (event === "locked_out" && (booking.completed_at || booking.status === "completed" || booking.status === "lockout" || booking.status === "cancelled")) {
    return refuse(`This job is already ${booking.status === "lockout" ? "resolved as a lockout" : booking.status}.`);
  }

  // ── Timing guards (2026-11-06), cleaner taps only ──────────────────
  // Erika's history: "On the way" tapped on every job of the day at 8am
  // (afternoon customers texted hours early) and "Mark complete" tapped the
  // moment she arrived (completion text + charge while walking in). The
  // portal greys the buttons; the API refuses anyway. The owner's admin
  // taps from /admin/dispatch skip these so a stuck job can still be moved.
  if (token) {
    if (event === "on_the_way") {
      const opens = onTheWayOpensAt(booking);
      if (opens && Date.now() < opens.getTime()) {
        return refuse(`Too early — "On the way" unlocks at ${nyClock(opens)} for this job. Tap it when you actually leave.`);
      }
      // One job in flight at a time: a started job that isn't complete yet
      // has to be closed out before the next customer is told she's coming.
      const { data: inFlight } = await supabaseAdmin
        .from("bookings")
        .select("id, cleaning_notes, arrived_at, customers(first_name)")
        .or(`assigned_cleaner_id.eq.${cleaner!.id},second_cleaner_id.eq.${cleaner!.id}`)
        .neq("id", bookingId)
        .not("on_the_way_at", "is", null)
        .is("completed_at", null)
        .not("status", "in", "(completed,cancelled,lockout)")
        .limit(10);
      // A finish-locked job she has already arrived at is parked for another
      // day, not in flight: it must not block the follow-on visit.
      const blocking = (inFlight ?? []).find((j: any) => !(finishLocked(j) && j.arrived_at)) as
        | { customers?: { first_name?: string } | null }
        | undefined;
      if (blocking) {
        return refuse(`Finish ${blocking.customers?.first_name ?? "your current job"} first — tap Mark complete there before starting the next one.`);
      }
    }
    if (event === "completed" && finishLocked(booking)) {
      // Multi-day job (2026-11-11): the owner closes it out, not the cleaner.
      return refuse(`This job isn't finished yet — it ${finishLockNote(booking.cleaning_notes)}. Mark complete is locked; Manhattan Mint will close it out.`);
    }
    if (event === "completed") {
      const opens = completeOpensAt(booking.arrived_at);
      if (opens && Date.now() < opens.getTime()) {
        return refuse(`Too soon — you arrived at ${nyClock(new Date(booking.arrived_at))}. Mark complete unlocks at ${nyClock(opens)} (${MIN_MINUTES_ON_SITE} minutes on site). Tap it when the clean is finished.`);
      }
    }
  }

  if (event === "on_the_way") {
    await supabaseAdmin.from("bookings").update({ on_the_way_at: now }).eq("id", bookingId);
    await sendSms({
      to: customer.phone,
      body: `Hi ${customer.first_name} — your Manhattan Mint cleaner is on the way.`,
      cleanerId: cleaner?.id ?? null,
      bookingId,
      recipientType: "customer",
      eventType: "on_the_way",
    });
    // Extra recipients (2026-11-03): bookings.notify_phones lists people besides
    // the customer who need to know the cleaner is coming — a sister meeting
    // the cleaner at the door, a roommate. Guarded so an unmigrated database
    // (no column yet) just sends the customer text. Skips the customer's own
    // number so nobody gets it twice.
    const digits = (p: unknown) => String(p ?? "").replace(/[^0-9]/g, "").replace(/^1(?=[0-9]{10}$)/, "");
    const extras: string[] = Array.isArray(booking.notify_phones)
      ? Array.from(new Set(booking.notify_phones.map(digits).filter((p: string) => p.length === 10 && p !== digits(customer.phone))))
      : [];
    if (extras.length) {
      const where = [String(customer.address ?? "").trim(), customer.apt_no ? `Apt ${String(customer.apt_no).trim()}` : ""].filter(Boolean).join(", ");
      for (const to of extras) {
        await sendSms({
          to,
          body: `Manhattan Mint here — the cleaner for ${customer.first_name}'s clean is on the way${where ? ` to ${where}` : ""}.`,
          cleanerId: cleaner?.id ?? null,
          bookingId,
          recipientType: "customer",
          eventType: "on_the_way",
        });
      }
    }
    await supabaseAdmin.from("bookings").update({ on_the_way_sms_sent_at: now }).eq("id", bookingId);
  } else if (event === "arrived") {
    await supabaseAdmin
      .from("bookings")
      .update({ arrived_at: now, status: "in_progress" })
      .eq("id", bookingId);
    await sendSms({
      to: customer.phone,
      body: `Your cleaner has arrived. We'll text again when the clean is complete.`,
      cleanerId: cleaner?.id ?? null,
      bookingId,
      recipientType: "customer",
      eventType: "arrived",
    });
    await supabaseAdmin.from("bookings").update({ arrival_sms_sent_at: now }).eq("id", bookingId);
  } else if (event === "locked_out") {
    // ── Can't get in (2026-10-28) ──────────────────────────────────────
    // Stamp the timer, give the customer the 10-minute final warning, and
    // hand the owner a signed link to resolve it. A second tap while the
    // timer is running does nothing (no second warning text).
    if (!lockoutColumnsPresent(booking)) {
      return NextResponse.json(
        { ok: false, error: "Lockouts aren't set up in the database yet — run lib/supabase/migrations/2026-10-28-lockout.sql." },
        { status: 503 },
      );
    }
    if (isOpenLockout(booking)) {
      return NextResponse.json({ ok: true, alreadyLockedOut: true, lockedOutAt: booking.locked_out_at });
    }
    const { error: lockErr } = await supabaseAdmin
      .from("bookings")
      .update({ locked_out_at: now, lockout_resolved_at: null, lockout_resolution: null })
      .eq("id", bookingId);
    if (lockErr) {
      return NextResponse.json({ ok: false, error: lockErr.message }, { status: 500 });
    }
    const cleanerName = cleaner?.first_name ?? "Your cleaner";
    const warning = await sendSms({
      to: customer.phone,
      body: lockoutWarningSms({ firstName: customer.first_name, cleanerName }),
      cleanerId: cleaner?.id ?? null,
      bookingId,
      recipientType: "customer",
      eventType: "other",
    });
    const alert = lockoutAlertFor({
      bookingId,
      customerName: `${customer.first_name} ${customer.last_name || ""}`.trim(),
      address: [String(customer.address ?? "").trim(), customer.apt_no ? `Apt ${String(customer.apt_no).trim()}` : ""].filter(Boolean).join(" "),
      cleanerName,
      lockedOutAt: now,
    });
    for (const phone of ownerPhones()) {
      await sendSms({
        to: phone,
        body: warning.ok ? alert.sms : `${alert.sms} ⚠️ The customer's warning text FAILED (${warning.errorMessage ?? "SMS error"}) — call them.`,
        cleanerId: cleaner?.id ?? null,
        bookingId,
        recipientType: "customer",
        eventType: "other",
      });
    }
    return NextResponse.json({ ok: true, lockedOutAt: now, customerTexted: warning.ok });
  } else if (event === "completed") {
    // Idempotency: a second "Job Complete" tap must not re-charge the card
    // or re-send the follow-up texts.
    if (booking.completed_at) {
      return NextResponse.json({ ok: true, alreadyCompleted: true });
    }

    await supabaseAdmin
      .from("bookings")
      .update({ completed_at: now, status: "completed" })
      .eq("id", bookingId);
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://manhattanmintnyc.com";

    // ── Auto-charge the saved card ─────────────────────────────────────
    // Phase 2 goal: owner never charges a card manually. Failure never
    // blocks the rest of the flow — the owner is told to collect manually.
    let chargeLine = "";
    const stripeCustomerId = booking.stripe_customer_id || customer.stripe_customer_id;
    const chargeDescription = `Manhattan Mint clean — ${booking.service_date} (${booking.service_summary || booking.frequency})`;
    const price: number = booking.pricing_total ?? 0;
    // Sales tax on top for taxable (new-customer) bookings (2026-10-10). Quoted
    // fresh here because a calculation made at booking time can expire. The
    // tax is part of what the card pays and is netted back out in accounting.
    const taxable = price > 0 && (await isTaxableBooking({ customerId: booking.customer_id, createdAt: booking.created_at }));
    const tax = taxable
      ? await quoteTax({ amountDollars: price, address: customer?.address, aptNo: customer?.apt_no, reference: bookingId })
      : null;
    const taxDollars = tax ? tax.taxCents / 100 : 0;
    const total = Math.round((price + taxDollars) * 100) / 100;
    const taxLine = tax && tax.taxCents > 0 ? ` incl. ${fmtTax(tax)}` : tax?.error ? ` (⚠️ tax not calculated: ${tax.error})` : "";
    const taxMeta = tax ? taxMetadata(tax) : {};
    let paidPaymentIntentId: string | null = null;

    // stripe_charge_id is the hold's PaymentIntent (placed at booking or by
    // the day-before reminder). Capture it; charge any shortfall separately.
    // Only when the hold is gone (expired, released) or never existed do we
    // fall back to a fresh off-session charge.
    let needFreshCharge = false;
    let freshAmount = total;
    if (booking.stripe_charge_id) {
      const hold = await inspectHold(booking.stripe_charge_id);
      if (hold.state === "captured") {
        chargeLine = `Payment: already charged earlier ($${hold.amount}).`;
      } else if (hold.state === "held") {
        if (total <= 0) {
          await releaseHold(booking.stripe_charge_id);
          chargeLine = `Payment: $0 booking — $${hold.amount} hold released.`;
        } else {
          const cap = await captureHold({ paymentIntentId: booking.stripe_charge_id, amount: total });
          if (cap.ok) {
            paidPaymentIntentId = cap.paymentIntentId;
            chargeLine = `💳 Card charged $${cap.captured} from the hold${taxLine}.`;
            if (cap.shortfall > 0) {
              needFreshCharge = true;
              freshAmount = cap.shortfall;
            }
          } else if (cap.gone) {
            needFreshCharge = true;
          } else {
            chargeLine = `⚠️ HOLD CAPTURE FAILED ($${total}): ${cap.error} — collect manually via /api/bookings/charge.`;
          }
        }
      } else if (hold.state === "gone") {
        needFreshCharge = true;
      } else {
        // Pre-hold era: a plain charge id we can't inspect. Treat as paid.
        chargeLine = `Payment: already charged earlier.`;
      }
    } else {
      needFreshCharge = true;
    }

    // Invoice-pay fallback (2026-10-20): ONLY the customers in
    // INVOICE_PAY_CUSTOMERS (Rebecca, Melissa) get a Stripe invoice + card
    // link when their charge finds no card. Everyone else keeps the
    // "collect manually" warning. Full amount only — a shortfall after a
    // captured hold still means a card existed minutes ago.
    let invoiceSms: string | null = null;

    if (needFreshCharge) {
      if (!stripeCustomerId) {
        chargeLine = `⚠️ Payment: NO CARD ON FILE — collect $${freshAmount} manually.`;
      } else if (freshAmount <= 0) {
        chargeLine = chargeLine || `Payment: $0 booking, nothing to charge.`;
      } else if (await hasActiveSubscription(stripeCustomerId)) {
        chargeLine = `Payment: billed by subscription, no per-clean charge.`;
      } else {
        const charge = await chargeCustomer({
          stripeCustomerId,
          amount: freshAmount,
          description: freshAmount < total ? `${chargeDescription} — balance after hold` : chargeDescription,
          metadata: { supabase_booking_id: bookingId, ...(freshAmount === total ? taxMeta : {}) },
        });
        if (charge.ok) {
          if (freshAmount === total) paidPaymentIntentId = charge.paymentIntentId;
          if (!booking.stripe_charge_id || freshAmount === total) {
            await supabaseAdmin
              .from("bookings")
              .update({ stripe_charge_id: charge.paymentIntentId })
              .eq("id", bookingId);
          }
          chargeLine = freshAmount < total
            ? `${chargeLine} Plus $${charge.amount} charged for the price increase (${charge.paymentIntentId}).`
            : `💳 Card charged $${charge.amount} automatically (${charge.status}).`;
        } else if (charge.noPaymentMethod && freshAmount === total && isInvoicePayCustomer(stripeCustomerId)) {
          const inv = await invoiceInsteadOfCharge({
            bookingId, booking, customer, stripeCustomerId, amountDollars: price, taxable, reason: "Payment: NO CARD ON FILE",
          });
          chargeLine = inv.line;
          invoiceSms = inv.sms;
        } else {
          chargeLine = freshAmount < total
            ? `${chargeLine} ⚠️ The extra $${freshAmount} FAILED: ${charge.error} — collect manually.`
            : `⚠️ AUTO-CHARGE FAILED ($${freshAmount}): ${charge.error} — collect manually via /api/bookings/charge.`;
        }
      }
    }

    // Tax report: once the full amount is in, record the Stripe Tax
    // transaction against the PaymentIntent that carried it.
    if (tax && tax.taxCents > 0 && paidPaymentIntentId) {
      const txId = await recordTaxTransaction(tax.calculationId, paidPaymentIntentId);
      if (!txId) chargeLine += " ⚠️ Tax transaction not recorded in Stripe Tax.";
    }

    // ── Ledger (2026-10-08) ────────────────────────────────────────────
    // Copy what was actually collected + Stripe's fee onto the booking so
    // /admin/accounting is a plain read. Invoice-paid jobs are picked up
    // later by the same helper when the invoice settles.
    await recordCollection(bookingId);

    // ── Auto-create the next recurring booking ─────────────────────────
    // Recurring customers should never need a manual booking created.
    let recurringLine = "";
    const nextDate = nextServiceDate(booking.service_date, booking.frequency, booking.cleaning_notes);
    if (nextDate) {
      // Dedupe: skip if this customer already has a future booking on the books
      const { data: future } = await supabaseAdmin
        .from("bookings")
        .select("id, service_date")
        .eq("customer_id", booking.customer_id)
        .in("status", ["pending", "confirmed"])
        .gt("service_date", booking.service_date)
        .limit(1);
      if (future?.length) {
        recurringLine = `Next recurring visit already booked (${future[0].service_date}).`;
      } else {
        const nextTotal = booking.pricing_next_clean_total ?? booking.pricing_total;
        // Deep-clean starter (quote page): on weekly / bi-weekly plans the first
        // visit's deep clean is free and later visits are standard cleans, so
        // the extra must not roll into the auto-created booking. Monthly keeps
        // whatever extras were booked.
        const starterPlan = booking.frequency === "Weekly" || booking.frequency === "Bi-Weekly";
        const nextExtras = starterPlan
          ? (booking.selected_extras ?? []).filter((x: { label?: string }) => x?.label !== "Deep Cleaning")
          : booking.selected_extras ?? [];
        const { error: createErr } = await supabaseAdmin.from("bookings").insert({
          customer_id: booking.customer_id,
          status: "pending",
          frequency: booking.frequency,
          bedrooms: booking.bedrooms,
          bathrooms: booking.bathrooms,
          service_summary: booking.service_summary,
          service_date: nextDate,
          preferred_time_ranges: booking.preferred_time_ranges ?? [],
          selected_extras: nextExtras,
          cleaning_notes: booking.cleaning_notes,
          pricing_total: nextTotal,
          pricing_subtotal: booking.pricing_subtotal,
          pricing_next_clean_total: booking.pricing_next_clean_total,
          stripe_payment_method_id: booking.stripe_payment_method_id,
          stripe_customer_id: stripeCustomerId,
        });
        recurringLine = createErr
          ? `⚠️ Failed to auto-create next ${booking.frequency} booking: ${createErr.message}`
          : `🔁 Next ${booking.frequency} visit auto-created for ${nextDate} (pending — assign a cleaner in dispatch).`;
      }
    }

    // ── Post-clean texts ───────────────────────────────────────────────
    // Recurring / repeat customers (Jody, Katherine, Skye, Melissa…) get ONE
    // plain "clean is complete" text — no review ask, no upsell. They already
    // book with us; asking for a review + a plan every visit is noise
    // (owner decision 2026-09-15). First-time one-off customers still get the
    // review ask, then the recurring upsell + referral as two texts.
    // Stored values are inconsistent ("One-Time" and "one_time" both exist),
    // so compare on a stripped form — same rule as app/api/reminders/route.ts.
    const freqNorm = String(booking.frequency ?? "").toLowerCase().replace(/[^a-z]/g, "");
    const isRecurringPlan = freqNorm.length > 0 && freqNorm !== "onetime";
    let isRepeatCustomer = false;
    if (!isRecurringPlan) {
      const { count } = await supabaseAdmin
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("customer_id", booking.customer_id)
        .eq("status", "completed")
        .neq("id", bookingId);
      isRepeatCustomer = (count ?? 0) > 0;
    }
    const skipReviewAndUpsell = isRecurringPlan || isRepeatCustomer;
    // Referral ask goes to everyone at the moment of the win (2026-09-22):
    // the friend code is minted from the customer id, nothing to store.
    const friendCode = referralCodeFor(booking.customer_id);
    const friendLink = referralLink(friendCode, siteUrl);

    if (skipReviewAndUpsell) {
      // Repeat and recurring customers are asked for a Google review exactly
      // once (owner decision 2026-10-09): they were never asked before, and
      // they are the happiest customers. Any earlier ask or a recorded review
      // on any of their bookings means no ask here.
      let askOnce = false;
      const { count: askedBefore } = await supabaseAdmin
        .from("bookings")
        .select("id", { count: "exact", head: true })
        .eq("customer_id", booking.customer_id)
        .or("review_link_sent_at.not.is.null,review_received_at.not.is.null");
      if ((askedBefore ?? 0) === 0) askOnce = true;
      const reviewLink = askOnce ? reviewUrlFor(await ensureReviewToken(bookingId)) : null;
      const accountLink = accountUrl(booking.customer_id, siteUrl);
      const repeatText = await sendSms({
        to: customer.phone,
        body: reviewLink
          ? `Hi ${customer.first_name} — your Manhattan Mint clean is complete! 💚 Thank you for having us back. One favor, just once: a quick Google review helps us more than anything, 30 seconds: ${reviewLink} Your visits, card and friend code are here: ${accountLink}`
          : `Hi ${customer.first_name} — your Manhattan Mint clean is complete! 💚 Thank you for having us back. Your next visits, card and friend code (${friendCode}, $${REFERRAL_FRIEND_DISCOUNT} off a neighbor's first clean, $${REFERRAL_REFERRER_CREDIT} off your next) are all here: ${accountLink} — Manhattan Mint NYC`,
        cleanerId: cleaner?.id ?? null,
        bookingId,
        recipientType: "customer",
        eventType: "completed",
      });
      if (reviewLink && repeatText.ok) {
        await stampReview(bookingId, { review_link_sent_at: now });
      }
    } else {
      // Review tracking (2026-09-18): mint this booking's review_token now so
      // the feedback page's "Share it on Google" button — and the day-3 nudge
      // in /api/reminders — can use the tracked /api/r/<token>/ link. Returns
      // null (and logs) if the columns don't exist yet; nothing below depends
      // on it, so Complete keeps working before the migration has run.
      // One step (owner decision 2026-10-09): the text carries the tracked
      // Google link itself. The feedback form in between produced zero reviews.
      // Unhappy customers are pointed at a reply instead.
      const reviewLink = reviewUrlFor(await ensureReviewToken(bookingId));

      // Sent as two texts — a single message with every ask buries the review link.
      const reviewText = await sendSms({
        to: customer.phone,
        body: `Hi ${customer.first_name} — your Manhattan Mint clean is complete! 💚 If you're happy with it, a quick Google review helps us more than anything, 30 seconds: ${reviewLink} Anything not right? Reply here and we'll fix it.`,
        cleanerId: cleaner?.id ?? null,
        bookingId,
        recipientType: "customer",
        eventType: "completed",
      });
      if (reviewText.ok) {
        await stampReview(bookingId, { review_link_sent_at: now });
      }
      const isSecondPromo = String(booking.coupon_code ?? "").trim().toUpperCase() === SECOND_PROMO_CODE;
      const freeCode = secondCleanCodeFor(booking.customer_id);
      const freeBy = new Date(Date.now() + SECOND_WINDOW_DAYS * 86400000).toLocaleDateString("en-US", { month: "long", day: "numeric" });
      await sendSms({
        to: customer.phone,
        body: isSecondPromo
          ? `Your second clean is on us. Book it any time before ${freeBy} with code ${freeCode}: ${publicSiteUrl(siteUrl)}/quote/?code=${freeCode} — same apartment, standard clean, add-ons priced normally. Loved having the same cleaner? Reply WEEKLY, BIWEEKLY, or MONTHLY after your free one to keep them and save up to 20%. — Manhattan Mint NYC`
          : `Loved the clean? Reply WEEKLY, BIWEEKLY, or MONTHLY to keep the same cleaner and save up to 20% on every visit. And your friend code is ${friendCode}: a neighbor who books with it gets $${REFERRAL_FRIEND_DISCOUNT} off their first clean, and you get $${REFERRAL_REFERRER_CREDIT} off your next one once theirs is done. ${friendLink} Your account (visits, card, friend code): ${accountUrl(booking.customer_id, siteUrl)} — Manhattan Mint NYC`,
        cleanerId: cleaner?.id ?? null,
        bookingId,
        recipientType: "customer",
        eventType: "other",
      });
    }
    await supabaseAdmin.from("bookings").update({ complete_sms_sent_at: now }).eq("id", bookingId);

    // Invoice-pay customer: the invoice + card-on-file text goes after the
    // completion text, so it reads "clean done" → "here's the bill".
    if (invoiceSms) {
      const sent = await sendSms({
        to: customer.phone,
        body: invoiceSms,
        cleanerId: cleaner?.id ?? null,
        bookingId,
        recipientType: "customer",
        eventType: "other",
      });
      if (!sent.ok) chargeLine += ` ⚠️ Invoice text FAILED (${sent.errorMessage ?? "SMS error"}) — send the link by hand.`;
    }
    const customerTextLine = skipReviewAndUpsell
      ? "Customer texted a plain completion note (recurring/repeat — no review or upsell)."
      : "Customer texted review link + recurring/referral offers.";

    // Alert the owner that the job is done and the follow-ups went out.
    const ownerPhones = (process.env.OWNER_NOTIFY_PHONE || "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    for (const phone of ownerPhones) {
      await sendSms({
        to: phone,
        body: `✅ JOB DONE: ${cleaner?.first_name ?? "A cleaner"} completed ${customer.first_name} ${customer.last_name || ""}'s clean (${booking.service_date}). ${chargeLine}${recurringLine ? ` ${recurringLine}` : ""} ${customerTextLine}`,
        cleanerId: cleaner?.id ?? null,
        bookingId,
        recipientType: "customer",
        eventType: "other",
      });
    }
  } else {
    return NextResponse.json({ ok: false, error: "Unknown event" }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
