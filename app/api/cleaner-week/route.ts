import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { sendSms } from "@/lib/openphone";
import { DAY_KEYS, isDayKey, isMonday, mondayOf, nextMonday, nyToday, shortDate } from "@/lib/cleaner-week";

// POST /api/cleaner-week/ (2026-12-31): a cleaner confirms her week from the
// portal. Body: { token, weekStart, freeDays: ["mon", ...], note? }. Saves to
// cleaner_weeks. The owner is texted only when she typed a note; a plain
// confirmation is silent and shows on /admin/dispatch.

function fail(error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const token = String(body?.token || "");
  const weekStart = String(body?.weekStart || "");
  const freeDays = Array.isArray(body?.freeDays) ? DAY_KEYS.filter((d) => body.freeDays.some((x: unknown) => isDayKey(x) && x === d)) : null;
  const note = String(body?.note || "").replace(/\s+/g, " ").trim().slice(0, 400);

  if (!token || !isMonday(weekStart) || !freeDays) return fail("Missing week details.");

  // Only this week or next week can be confirmed.
  const today = nyToday();
  if (weekStart !== mondayOf(today) && weekStart !== nextMonday(today)) return fail("That week can't be confirmed any more. Refresh the page.");

  const { data: cleaner } = await supabaseAdmin.from("cleaners").select("id, first_name").eq("portal_token", token).single();
  if (!cleaner) return fail("Not found.", 404);

  const { data: before } = await supabaseAdmin
    .from("cleaner_weeks" as never)
    .select("note")
    .eq("cleaner_id", cleaner.id)
    .eq("week_start", weekStart)
    .maybeSingle();
  const previousNote = ((before as unknown as { note: string | null } | null)?.note ?? "").trim();

  const confirmedAt = new Date().toISOString();
  const { error } = await supabaseAdmin
    .from("cleaner_weeks" as never)
    .upsert({ cleaner_id: cleaner.id, week_start: weekStart, confirmed_at: confirmedAt, free_days: freeDays, note: note || null } as never, { onConflict: "cleaner_id,week_start" });
  if (error) {
    console.error("[cleaner-week] save failed:", error.message);
    return fail("That didn't save. Please try again.", 500);
  }

  // A note is something the owner has to read, so it is the one thing that texts him.
  if (note && note !== previousNote) {
    const phones = (process.env.OWNER_NOTIFY_PHONE || "").split(",").map((p) => p.trim()).filter(Boolean);
    for (const to of phones) {
      await sendSms({
        to,
        body: `${cleaner.first_name} confirmed her week of ${shortDate(weekStart)} and left a note: "${note}"`,
        cleanerId: cleaner.id,
        bookingId: null,
        recipientType: "customer",
        eventType: "other",
      });
    }
  }

  return NextResponse.json({ ok: true, confirmedAt, freeDays });
}
