// Put a started job back to "not started" (2026-12-08).
//
// Omid, Dec 2026: the cleaner tapped "On the way", then he called the visit
// off. The job kept its on_the_way_at stamp, so it sat as "On the way" on the
// board, stayed pinned under Today in the cleaner's portal whatever its date,
// and the one-job-in-flight rule refused "On the way" on every other job she
// had until it was marked complete. Moving it to a new day didn't help either:
// the reschedule only changed the date, so on the new day "On the way" was
// already stamped and the customer never got the text.
//
// Called by every reschedule path and by the owner's "Undo on the way" button.
// Completed jobs are never touched. Best-effort: a failure is logged, not
// thrown, so it can't fail the reschedule that called it.

import { supabaseAdmin } from "@/lib/supabase";

export async function resetJobStart(bookingId: string, caller: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from("bookings")
    .update({
      on_the_way_at: null,
      on_the_way_sms_sent_at: null,
      arrived_at: null,
      arrival_sms_sent_at: null,
    })
    .eq("id", bookingId)
    .is("completed_at", null);
  if (error) {
    console.warn(`[${caller}] could not clear start stamps:`, error.message);
    return false;
  }
  // "Arrived" moves a job to in_progress; un-starting it puts it back.
  const back = await supabaseAdmin
    .from("bookings")
    .update({ status: "confirmed" })
    .eq("id", bookingId)
    .eq("status", "in_progress");
  if (back.error) console.warn(`[${caller}] could not reset in_progress status:`, back.error.message);
  return true;
}
