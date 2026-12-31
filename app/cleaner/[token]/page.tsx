import { supabaseAdmin } from "@/lib/supabase";
import { finishLocked, finishLockNote, onTheWayOpensAt, windowOpensHour } from "@/lib/tap-guards";
import JobActions from "./JobActions";
import PhotoUploader from "./PhotoUploader";
import WeekConfirm from "./WeekConfirm";
import { isDayKey, mondayOf, nextMonday, weekDates, type DayKey } from "@/lib/cleaner-week";
import { emptyCounts, isPhotoKind, type PhotoCounts } from "@/lib/job-photos";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ token: string }>;
}

// Cleaners must never see job pricing. Notes/access fields are free text the
// owner or customer typed, so strip any dollar amounts before rendering.
function scrubForCleaner(text: string | null | undefined) {
  if (!text) return text ?? null;
  return text
    .replace(/\(?\+?\$\s?\d[\d,]*(?:\.\d+)?\s*(?:flat|total|each|per\s+\w+)?\)?/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;])/g, "$1")
    .trim();
}

function formatDate(dateStr: string) {
  return new Date(dateStr + "T12:00:00").toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

export default async function CleanerPortal({ params }: Props) {
  const { token } = await params;

  const { data: cleaner } = await supabaseAdmin
    .from("cleaners")
    .select("id, first_name, last_name")
    .eq("portal_token", token)
    .single();

  if (!cleaner) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <p className="text-gray-400 text-base">Page not found.</p>
      </div>
    );
  }

  // New York date, not UTC — in UTC "today" rolls over at 8pm ET, which made
  // an in-progress evening job vanish from the list while its neighbor stayed.
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

  // A cleaner sees every job they're on — as the primary or as the second
  // cleaner on a 2-person job. The teammate's name is pulled through both
  // foreign keys so the card can say who they're working with.
  // "*" so the cleaner-pay columns (2026-10-08) come through when present and
  // the page keeps working on a database that hasn't run that migration.
  // Pricing columns are also in "*" but are never rendered: JobCard reads only
  // the fields it names, and the pay shown is the cleaner's own rate.
  const { data: allBookings } = await supabaseAdmin
    .from("bookings")
    .select(
      "*, customers(first_name, address, apt_no, access_notes, key_access), primary_cleaner:cleaners!assigned_cleaner_id(first_name), second_cleaner:cleaners!second_cleaner_id(first_name)"
    )
    .or(`assigned_cleaner_id.eq.${cleaner.id},second_cleaner_id.eq.${cleaner.id}`)
    .order("service_date", { ascending: true });

  const bookings = (allBookings ?? []).map((b: any) => {
    const isPrimary = b.assigned_cleaner_id === cleaner.id;
    const teammate = isPrimary ? b.second_cleaner : b.primary_cleaner;
    const myPay: number | null = isPrimary ? b.cleaner_pay ?? null : b.second_cleaner_pay ?? null;
    return { ...b, teammate_first_name: teammate?.first_name ?? null, my_pay: myPay };
  });

  // Photo counts per job (2026-12-31). A database without the job_photos table
  // returns an error here, and the portal then shows no photo buttons at all.
  const photoCounts = new Map<string, PhotoCounts>();
  let photosEnabled = false;
  if (bookings.length) {
    const { data: photoRows, error: photoError } = await supabaseAdmin
      .from("job_photos" as never)
      .select("booking_id, kind")
      .in("booking_id", bookings.map((b) => b.id));
    photosEnabled = !photoError;
    for (const r of (photoRows ?? []) as unknown as Array<{ booking_id: string; kind: string }>) {
      if (!isPhotoKind(r.kind)) continue;
      const c = photoCounts.get(r.booking_id) ?? emptyCounts();
      c[r.kind] += 1;
      photoCounts.set(r.booking_id, c);
    }
  }
  const countsFor = (id: string) => photoCounts.get(id) ?? emptyCounts();
  // After photos can still be added for two days after Mark complete.
  const photoCutoff = new Date(Date.now() - 48 * 3600 * 1000).toISOString();

  const isOpen = (b: (typeof bookings)[number]) =>
    !["completed", "cancelled"].includes(b.status ?? "");
  const isStarted = (b: (typeof bookings)[number]) => !!(b.on_the_way_at || b.arrived_at);

  // A job the cleaner has started stays under Today until it's marked complete,
  // whatever the date says.
  // Today's jobs run in window order. Once she starts one (in flight), the
  // rest show as "next up" with no buttons until it's marked complete
  // (2026-11-06: a cleaner was tapping "On the way" on every job of the day
  // at 8am, texting afternoon customers hours early). Same rule in the API.
  const todayJobs = bookings
    .filter((b) => isOpen(b) && (b.service_date === today || isStarted(b)))
    .sort((a, b) => a.service_date.localeCompare(b.service_date) || (windowOpensHour(a) ?? 24) - (windowOpensHour(b) ?? 24));
  // A finish-locked job she has arrived at is parked for another day
  // (2026-11-11): it keeps its card but never holds the buttons hostage.
  const isParked = (b: (typeof bookings)[number]) => finishLocked(b) && !!b.arrived_at;
  const liveJobs = todayJobs.filter((b) => !isParked(b));
  // Only a job she has actually started locks the others (2026-11-25). Before
  // that, every job today keeps its own buttons so she can start whichever she
  // is really going to first: Erika's Wed Nov 25 had Abdullah ("Morning", sorts
  // as 8am) above Alexandra (arrive 10am), she went to Alexandra first and found
  // her buttons locked behind Abdullah. Early taps are still held back by the
  // On-the-way lead time and the API's one-job-in-flight rule.
  const activeJob = liveJobs.find((b) => isStarted(b)) ?? null;
  const upcomingJobs = bookings.filter((b) => isOpen(b) && b.service_date > today && !isStarted(b));
  const completedJobs = [...bookings]
    .filter((b) => b.completed_at)
    .sort((a, b) => (b.completed_at! > a.completed_at! ? 1 : -1))
    .slice(0, 10);

  const noJobs =
    todayJobs.length === 0 && upcomingJobs.length === 0 && completedJobs.length === 0;

  // "Your week" panel (2026-12-31). It appears once the Sunday text has gone
  // out (or she has already confirmed): next week if there is a row for it,
  // otherwise the week in progress. No cleaner_weeks table, no panel.
  let week: { weekStart: string; confirmedAt: string | null; free: DayKey[]; note: string } | null = null;
  {
    const starts = [nextMonday(today), mondayOf(today)];
    const { data: weekRows } = await supabaseAdmin
      .from("cleaner_weeks" as never)
      .select("week_start, text_sent_at, confirmed_at, free_days, note")
      .eq("cleaner_id", cleaner.id)
      .in("week_start", starts);
    const rows = (weekRows ?? []) as unknown as Array<{ week_start: string; confirmed_at: string | null; free_days: string[] | null; note: string | null }>;
    const row = starts.map((s) => rows.find((r) => r.week_start === s)).find(Boolean);
    if (row) {
      let free = (row.free_days ?? []).filter(isDayKey);
      if (!row.confirmed_at) {
        // Not confirmed yet: start from her usual days when they are on file.
        const { data: usual } = await supabaseAdmin.from("cleaners").select("available_days" as never).eq("id", cleaner.id).maybeSingle();
        free = (((usual as unknown as { available_days?: string[] | null } | null)?.available_days ?? []) as string[]).filter(isDayKey);
      }
      week = { weekStart: row.week_start, confirmedAt: row.confirmed_at, free, note: row.note ?? "" };
    }
  }
  const weekDays = week
    ? weekDates(week.weekStart).map((d) => ({
        ...d,
        jobs: bookings.filter((b) => b.service_date === d.date && b.status !== "cancelled").length,
      }))
    : [];

  return (
    <div className="max-w-lg mx-auto px-4 py-6 pb-16">
      <h1 className="text-2xl font-semibold mb-6" style={{ color: "#085041" }}>
        Hi {cleaner.first_name} — your jobs
      </h1>

      {week && (
        <WeekConfirm
          key={week.weekStart}
          token={token}
          weekStart={week.weekStart}
          days={weekDays}
          initialFree={week.free}
          confirmedAt={week.confirmedAt}
          initialNote={week.note}
        />
      )}

      {todayJobs.length > 0 && (
        <section className="mb-8">
          <h2
            className="text-xs font-bold uppercase tracking-widest mb-3"
            style={{ color: "#1d9e75" }}
          >
            Today
          </h2>
          <div className="space-y-4">
            {todayJobs.map((b) => (
              <JobCard
                key={b.id}
                booking={b}
                token={token}
                isFuture={false}
                blockedBy={activeJob && activeJob.id !== b.id && !isParked(b) ? (activeJob.customers as any)?.first_name ?? "the current job" : null}
                photoCounts={photosEnabled ? countsFor(b.id) : null}
              />
            ))}
          </div>
        </section>
      )}

      {upcomingJobs.length > 0 && (
        <section className="mb-8">
          <h2
            className="text-xs font-bold uppercase tracking-widest mb-3"
            style={{ color: "#1d9e75" }}
          >
            Upcoming
          </h2>
          <div className="space-y-4">
            {upcomingJobs.map((b) => (
              <JobCard key={b.id} booking={b} token={token} isFuture={b.service_date > today} />
            ))}
          </div>
        </section>
      )}

      {completedJobs.length > 0 && (
        <section>
          <h2 className="text-xs font-bold uppercase tracking-widest mb-3 text-gray-400">
            Completed
          </h2>
          <div className="space-y-2">
            {completedJobs.map((b) => {
              const customer = b.customers as any;
              return (
                <div key={b.id} className="py-2.5 px-4 rounded-xl bg-gray-50 text-sm text-gray-500">
                  <div className="flex justify-between items-center">
                    <span>
                      {customer?.first_name} &middot; {customer?.address}
                    </span>
                    <span className="text-gray-400 text-xs ml-4 shrink-0">
                      {formatDate(b.service_date)}
                    </span>
                  </div>
                  {photosEnabled && b.completed_at! > photoCutoff && (
                    <PhotoUploader token={token} bookingId={b.id} initialCounts={countsFor(b.id)} compact />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {noJobs && <p className="text-gray-400 text-sm">No jobs assigned yet.</p>}
    </div>
  );
}

function JobCard({
  booking,
  token,
  isFuture,
  blockedBy = null,
  photoCounts = null,
}: {
  booking: any;
  token: string;
  isFuture: boolean;
  /** First name on the job that must be marked complete before this one gets buttons. */
  blockedBy?: string | null;
  /** Photo counts for this job; null hides the photo buttons (no job_photos table yet). */
  photoCounts?: PhotoCounts | null;
}) {
  const customer = booking.customers as any;
  const timeRange = Array.isArray(booking.preferred_time_ranges)
    ? booking.preferred_time_ranges.join(", ")
    : booking.preferred_time_ranges || "";
  const aptSuffix = customer?.apt_no ? ` Apt ${customer.apt_no}` : "";

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <div className="space-y-0.5 mb-3">
        <div className="text-base font-semibold text-gray-900">{customer?.first_name}</div>
        <div className="text-sm text-gray-600">
          {customer?.address}
          {aptSuffix}
        </div>
        <div className="text-sm text-gray-500">
          {formatDate(booking.service_date)}
          {timeRange && <> &middot; {timeRange}</>}
        </div>
        <div className="text-sm text-gray-700 font-medium pt-0.5">
          {booking.bedrooms}BR &middot; {booking.service_summary}
        </div>
        {booking.my_pay != null && (
          <div className="text-sm font-semibold pt-0.5" style={{ color: "#085041" }}>
            Pay: ${booking.my_pay}
          </div>
        )}
        {booking.teammate_first_name && (
          <div
            className="inline-block mt-1 text-xs font-semibold rounded px-2 py-1"
            style={{ backgroundColor: "#e1f5ee", color: "#085041" }}
          >
            2-person job &middot; with {booking.teammate_first_name}
          </div>
        )}
      </div>

      {(booking.cleaning_notes ||
        customer?.access_notes ||
        customer?.key_access === false) && (
        <div className="mt-3 pt-3 border-t border-gray-100 space-y-1.5">
          {customer?.key_access === false && (
            <div className="inline-block text-xs font-medium text-amber-700 bg-amber-50 rounded px-2 py-1">
              No key — client will let you in
            </div>
          )}
          {customer?.access_notes && (
            <p className="text-xs text-gray-500">
              <span className="font-semibold">Access:</span> {scrubForCleaner(customer.access_notes)}
            </p>
          )}
          {booking.cleaning_notes && (
            <p className="text-xs text-gray-500">
              <span className="font-semibold">Notes:</span> {scrubForCleaner(booking.cleaning_notes)}
            </p>
          )}
        </div>
      )}

      {blockedBy ? (
        <div className="mt-4 rounded-xl bg-gray-50 border border-dashed border-gray-300 px-4 py-3 text-sm text-gray-500">
          <span className="font-semibold text-gray-700">Next up.</span> Buttons unlock when you mark {blockedBy}&apos;s job complete.
        </div>
      ) : (
      <JobActions
        token={token}
        bookingId={booking.id}
        customerFirstName={customer?.first_name ?? "the customer"}
        onTheWayAt={booking.on_the_way_at}
        onTheWayOpensAt={onTheWayOpensAt(booking)?.toISOString() ?? null}
        arrivedAt={booking.arrived_at}
        completedAt={booking.completed_at}
        isFuture={isFuture}
        finishLockNote={finishLockNote(booking.cleaning_notes)}
      />
      )}

      {photoCounts && !blockedBy && booking.arrived_at && (
        <PhotoUploader token={token} bookingId={booking.id} initialCounts={photoCounts} />
      )}
    </div>
  );
}
