import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { sendSms } from "@/lib/openphone";
import { publicSiteUrl } from "@/lib/referral";
import { addDays, isMonday, nextMonday, nyToday, weekText, type WeekJob } from "@/lib/cleaner-week";

// Sunday week text to cleaners (2026-12-31). Fired by the Netlify scheduled
// function netlify/functions/cleaner-week.mjs on Sunday evening with the cron
// secret. Each working cleaner gets one text: her confirmed jobs for the
// coming Monday-to-Sunday week and her portal link, where she marks the days
// she can work and confirms. No pay in the text. Only cleaners the owner has
// switched on get it (cleaners.week_text = true), so placeholders such as
// "External" and people who no longer work are never texted.
//
//   ?dryRun=1          returns every text without sending or writing anything
//   ?week=YYYY-MM-DD   a specific Monday (default: the next Monday)
//   ?only=<cleanerId>  one cleaner
//
// One text per cleaner per week: the cleaner_weeks row is claimed before the
// send, so a cron that fires twice sends once. If the table is missing the
// route sends nothing.

export const dynamic = "force-dynamic";

type CleanerRow = { id: string; first_name: string; phone: string | null; portal_token: string | null; status: string; week_text: boolean | null };
/** Dry runs before the migration preview the list the migration switches on. */
const PROPOSED_BENCH = ["Erika", "Veronica", "Alyssa", "Zara"];

type JobRow = WeekJob & { assigned_cleaner_id: string | null; second_cleaner_id: string | null };

export async function GET(req: Request) {
  const url = new URL(req.url);
  const secret = req.headers.get("x-cron-secret") || url.searchParams.get("secret");
  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const dryRun = url.searchParams.get("dryRun") === "1";
  const only = url.searchParams.get("only");
  const today = nyToday();
  const weekParam = url.searchParams.get("week");
  if (weekParam && !isMonday(weekParam)) {
    return NextResponse.json({ ok: false, error: "week must be a Monday, YYYY-MM-DD" }, { status: 400 });
  }
  const weekStart = weekParam || nextMonday(today);
  const weekEnd = addDays(weekStart, 6);

  // Fail closed: without the table there is no way to stop a second send.
  const { data: weekRows, error: weekError } = await supabaseAdmin
    .from("cleaner_weeks" as never)
    .select("cleaner_id, text_sent_at")
    .eq("week_start", weekStart);
  // A dry run sends nothing, so it may go ahead without the table.
  if (weekError && !dryRun) {
    console.error("[cleaner-week] cleaner_weeks read failed:", weekError.message);
    return NextResponse.json({ ok: false, error: "cleaner_weeks table missing: paste lib/supabase/migrations/2026-12-31-cleaner-weeks.sql" }, { status: 503 });
  }
  const alreadySent = new Set(
    ((weekRows ?? []) as unknown as Array<{ cleaner_id: string; text_sent_at: string | null }>).filter((r) => r.text_sent_at).map((r) => r.cleaner_id),
  );

  const [{ data: cleanerData, error: cleanerError }, { data: jobData }] = await Promise.all([
    supabaseAdmin.from("cleaners").select("id, first_name, phone, portal_token, status, week_text" as never).eq("status", "active"),
    supabaseAdmin
      .from("bookings")
      .select("id, service_date, preferred_time_ranges, cleaning_notes, assigned_cleaner_id, second_cleaner_id, customers(first_name, address, apt_no)")
      .gte("service_date", weekStart)
      .lte("service_date", weekEnd)
      .in("status", ["confirmed", "in_progress"])
      .not("assigned_cleaner_id", "is", null),
  ]);
  // Without the week_text column nobody is switched on. A dry run then shows
  // every active cleaner so the list can be checked before the migration.
  if (cleanerError && !dryRun) {
    console.error("[cleaner-week] cleaners.week_text read failed:", cleanerError.message);
    return NextResponse.json({ ok: false, error: "cleaners.week_text column missing: paste lib/supabase/migrations/2026-12-31-cleaner-weeks.sql" }, { status: 503 });
  }
  let cleanerRows = (cleanerData ?? []) as unknown as CleanerRow[];
  if (cleanerError) {
    const { data: plain } = await supabaseAdmin.from("cleaners").select("id, first_name, phone, portal_token, status").eq("status", "active");
    cleanerRows = ((plain ?? []) as unknown as CleanerRow[]).map((c) => ({ ...c, week_text: PROPOSED_BENCH.includes(c.first_name) }));
  }
  const cleaners = cleanerRows.filter((c) => !only || c.id === only);
  const jobs = (jobData ?? []) as unknown as JobRow[];
  const siteUrl = publicSiteUrl(process.env.NEXT_PUBLIC_SITE_URL);

  const results: Array<{ cleaner: string; jobs: number; action: string; text?: string; error?: string | null }> = [];

  for (const c of cleaners) {
    const mine = jobs.filter((j) => j.assigned_cleaner_id === c.id || j.second_cleaner_id === c.id);
    if (c.week_text !== true) {
      results.push({ cleaner: c.first_name, jobs: mine.length, action: "skipped: week text is off for her" });
      continue;
    }
    if (!c.phone || !c.portal_token) {
      results.push({ cleaner: c.first_name, jobs: mine.length, action: "skipped: no phone or portal link" });
      continue;
    }
    if (alreadySent.has(c.id)) {
      results.push({ cleaner: c.first_name, jobs: mine.length, action: "skipped: already texted for this week" });
      continue;
    }
    const text = weekText({ firstName: c.first_name, weekStart, jobs: mine, portalUrl: `${siteUrl}/cleaner/${c.portal_token}` });
    if (dryRun) {
      results.push({ cleaner: c.first_name, jobs: mine.length, action: "would send", text });
      continue;
    }

    // Claim before sending. A fresh row inserts; a row she already made by
    // confirming early is stamped only if no text has gone out for it.
    const stamp = new Date().toISOString();
    const insert = await supabaseAdmin.from("cleaner_weeks" as never).insert({ cleaner_id: c.id, week_start: weekStart, text_sent_at: stamp } as never);
    if (insert.error) {
      const claim = await supabaseAdmin
        .from("cleaner_weeks" as never)
        .update({ text_sent_at: stamp } as never)
        .eq("cleaner_id", c.id)
        .eq("week_start", weekStart)
        .is("text_sent_at", null)
        .select("cleaner_id");
      if (claim.error || !claim.data?.length) {
        results.push({ cleaner: c.first_name, jobs: mine.length, action: "skipped: another run claimed it" });
        continue;
      }
    }

    const sent = await sendSms({ to: c.phone, body: text, cleanerId: c.id, bookingId: null, recipientType: "cleaner", eventType: "reminder" });
    if (!sent.ok) {
      // Release the claim so a re-run can try again.
      await supabaseAdmin.from("cleaner_weeks" as never).update({ text_sent_at: null } as never).eq("cleaner_id", c.id).eq("week_start", weekStart);
    }
    results.push({ cleaner: c.first_name, jobs: mine.length, action: sent.ok ? "sent" : "FAILED", error: sent.errorMessage ?? null });
  }

  console.log("[cleaner-week]", weekStart, JSON.stringify(results.map((r) => `${r.cleaner}: ${r.action}`)));
  return NextResponse.json({ ok: true, dryRun, tableMissing: !!weekError, weekStart, weekEnd, results });
}
