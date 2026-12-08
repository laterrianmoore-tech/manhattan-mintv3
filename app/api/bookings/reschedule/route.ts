import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { supabaseAdmin } from "@/lib/supabase";
import { sendSms } from "@/lib/openphone";
import { daysUntil, HOLD_REFRESH_AFTER_DAYS, releaseHold } from "@/lib/stripe-hold";
import { resetJobStart } from "@/lib/reset-start";

export async function POST(req: Request) {
  const cookieStore = await cookies();
  const adminCookie = cookieStore.get("mm_admin")?.value;
  if (adminCookie !== process.env.ADMIN_PASSWORD) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const { bookingId, newDate, newTimeRanges } = await req.json();
  if (!bookingId || !newDate) {
    return NextResponse.json({ ok: false, error: "Missing fields" }, { status: 400 });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) {
    return NextResponse.json({ ok: false, error: "Bad date format" }, { status: 400 });
  }

  const VALID_RANGES = ["Morning", "Midday", "Afternoon", "Evening"];
  if (
    newTimeRanges !== undefined &&
    (!Array.isArray(newTimeRanges) || newTimeRanges.some((r) => !VALID_RANGES.includes(r)))
  ) {
    return NextResponse.json({ ok: false, error: "Bad time ranges" }, { status: 400 });
  }

  const { data: booking, error: bookingErr } = await supabaseAdmin
    .from("bookings")
    .select(
      "id, service_date, service_summary, bedrooms, status, assigned_cleaner_id, second_cleaner_id, dispatch_sms_sent_at, preferred_time_ranges, stripe_charge_id, customers(first_name, last_name, address, apt_no)"
    )
    .eq("id", bookingId)
    .single();

  if (bookingErr || !booking) {
    return NextResponse.json({ ok: false, error: "Booking not found" }, { status: 404 });
  }

  if (booking.status === "cancelled" || booking.status === "completed") {
    return NextResponse.json(
      { ok: false, error: `Can't reschedule a ${booking.status} job.` },
      { status: 400 }
    );
  }

  const oldDate = booking.service_date;

  const updates: Record<string, unknown> = { service_date: newDate };
  if (newTimeRanges !== undefined) {
    updates.preferred_time_ranges = newTimeRanges;
  }

  const { error: updateErr } = await supabaseAdmin
    .from("bookings")
    .update(updates)
    .eq("id", bookingId);

  if (updateErr) {
    console.error("[reschedule] UPDATE failed:", updateErr);
    return NextResponse.json({ ok: false, error: updateErr.message }, { status: 500 });
  }

  // A job called off after "On the way" was tapped must start fresh on its new
  // day: clear the start stamps so the cleaner isn't locked out of her other
  // jobs and the customer gets the "on the way" text next time.
  if (newDate !== oldDate) await resetJobStart(bookingId, "reschedule");

  // A moved job needs a fresh day-before reminder, so release the claim on the
  // old date. Kept separate and best-effort: the column may not exist yet, and
  // that must not fail a reschedule.
  const clearReminder = await supabaseAdmin
    .from("bookings")
    .update({ reminder_email_sent_at: null })
    .eq("id", bookingId);
  if (clearReminder.error) {
    console.warn("[reschedule] could not clear reminder stamp:", clearReminder.error.message);
  }

  // A card hold only lives 7 days. If the job moved further out than that,
  // release the money now; the day-before reminder places a fresh hold.
  if (booking.stripe_charge_id && daysUntil(newDate) > HOLD_REFRESH_AFTER_DAYS) {
    const hold = await releaseHold(booking.stripe_charge_id);
    if (hold.released) {
      await supabaseAdmin.from("bookings").update({ stripe_charge_id: null }).eq("id", bookingId);
    }
  }

  // Alert the cleaner(s) only if they were actually dispatched for this job.
  // A 2-person job texts both.
  let cleanerNotified = false;
  const cleanerIds = [booking.assigned_cleaner_id, booking.second_cleaner_id].filter(
    (id): id is string => !!id
  );
  if (cleanerIds.length && booking.dispatch_sms_sent_at) {
    const { data: jobCleaners } = await supabaseAdmin
      .from("cleaners")
      .select("id, first_name, phone, portal_token")
      .in("id", cleanerIds);

    const customer = booking.customers as any;
    const fmt = (d: string) =>
      new Date(d + "T12:00:00").toLocaleDateString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
      });
    const oldTimeRange = Array.isArray(booking.preferred_time_ranges)
      ? booking.preferred_time_ranges.join(", ")
      : booking.preferred_time_ranges || "";
    const effectiveRanges = newTimeRanges !== undefined ? newTimeRanges : null;
    const newTimeRange = effectiveRanges ? effectiveRanges.join(", ") : oldTimeRange;
    const aptSuffix = customer?.apt_no ? ` Apt ${customer.apt_no}` : "";
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "https://manhattanmintnyc.com";

    for (const cleaner of jobCleaners ?? []) {
      if (!cleaner?.phone) continue;
      const result = await sendSms({
        to: cleaner.phone,
        body: `RESCHEDULED — ${customer?.first_name}'s job is now ${fmt(newDate)}${
          newTimeRange ? ` ${newTimeRange}` : ""
        } (was ${fmt(oldDate)}${oldTimeRange ? ` ${oldTimeRange}` : ""})
${customer?.address}${aptSuffix}
View: ${siteUrl}/cleaner/${cleaner.portal_token}`,
        cleanerId: cleaner.id,
        bookingId: booking.id,
        recipientType: "cleaner",
        eventType: "rescheduled",
      });
      if (result.ok) cleanerNotified = true;
    }
  }

  return NextResponse.json({ ok: true, cleanerNotified });
}
