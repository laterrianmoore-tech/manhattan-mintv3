import { cookies } from "next/headers";
import { supabaseAdmin } from "@/lib/supabase";
import AdminLoginForm from "../dispatch/AdminLoginForm";
import { isPhotoKind, JOB_PHOTO_BUCKET, PHOTO_KIND_LABEL, PHOTO_KINDS, type PhotoKind } from "@/lib/job-photos";

// /admin/photos (2026-12-31): the before / after photos cleaners add from
// their portal, newest job first. Photos sit in a private bucket; the links
// on this page are signed and stop working after an hour, so reload to see
// them again. ?booking=<id> shows one job; otherwise the last 30 days.
export const dynamic = "force-dynamic";

const GREEN = "#1d9e75";
const DARK = "#085041";

type PhotoRow = { id: string; booking_id: string; cleaner_id: string | null; kind: string; storage_path: string; created_at: string };

function day(dateStr: string) {
  return new Date(dateStr + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
function clock(iso: string) {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });
}

export default async function PhotosAdminPage({ searchParams }: { searchParams: Promise<{ booking?: string }> }) {
  const cookieStore = await cookies();
  if (cookieStore.get("mm_admin")?.value !== process.env.ADMIN_PASSWORD) return <AdminLoginForm />;

  const { booking: onlyBooking } = await searchParams;
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();

  let query = supabaseAdmin
    .from("job_photos" as never)
    .select("id, booking_id, cleaner_id, kind, storage_path, created_at")
    .order("created_at", { ascending: false })
    .limit(600);
  query = onlyBooking ? query.eq("booking_id", onlyBooking) : query.gte("created_at", since);
  const { data, error } = await query;
  const photos = (data ?? []) as unknown as PhotoRow[];

  const bookingIds = [...new Set(photos.map((p) => p.booking_id))];
  const [bookingsRes, cleanersRes, signedRes] = await Promise.all([
    bookingIds.length
      ? supabaseAdmin.from("bookings").select("id, service_date, service_summary, customers(first_name, last_name, address, apt_no)").in("id", bookingIds)
      : Promise.resolve({ data: [] as any[] }),
    supabaseAdmin.from("cleaners").select("id, first_name"),
    photos.length
      ? supabaseAdmin.storage.from(JOB_PHOTO_BUCKET).createSignedUrls(photos.map((p) => p.storage_path), 3600)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const bookingMap = new Map<string, any>((bookingsRes.data ?? []).map((b: any) => [b.id, b]));
  const cleanerName = new Map<string, string>((cleanersRes.data ?? []).map((c: any) => [c.id, c.first_name]));
  const urlFor = new Map<string, string>();
  for (const s of (signedRes.data ?? []) as Array<{ path: string | null; signedUrl: string | null }>) {
    if (s.path && s.signedUrl) urlFor.set(s.path, s.signedUrl);
  }

  // Jobs in the order their newest photo arrived.
  const jobs = bookingIds.map((id) => ({ id, booking: bookingMap.get(id), photos: photos.filter((p) => p.booking_id === id) }));

  return (
    <div className="max-w-5xl mx-auto px-4 py-8">
      <div className="flex items-baseline justify-between mb-2">
        <h1 className="text-2xl font-semibold text-gray-900">
          <span style={{ color: GREEN }}>Manhattan Mint</span>
          <span className="text-gray-400 font-normal"> — Job photos</span>
        </h1>
        <a href="/admin/dispatch/" className="text-sm font-medium hover:underline" style={{ color: GREEN }}>
          ← Dispatch
        </a>
      </div>
      <p className="text-sm text-gray-500 mb-8">
        {onlyBooking ? (
          <>
            One job.{" "}
            <a href="/admin/photos/" className="underline underline-offset-2" style={{ color: GREEN }}>
              Show the last 30 days
            </a>
          </>
        ) : (
          "Photos cleaners added from their portal in the last 30 days, newest job first."
        )}
      </p>

      {error ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Photos aren&apos;t switched on yet. Paste <code>lib/supabase/migrations/2026-12-31-job-photos.sql</code> into the Supabase SQL editor, then reload.
        </div>
      ) : jobs.length === 0 ? (
        <p className="text-sm text-gray-400">No photos yet.</p>
      ) : (
        <div className="space-y-8">
          {jobs.map(({ id, booking, photos: jobPhotos }) => {
            const c = booking?.customers;
            const who = [...new Set(jobPhotos.map((p) => (p.cleaner_id ? cleanerName.get(p.cleaner_id) : null)).filter(Boolean))].join(" and ");
            return (
              <section key={id} className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 mb-4">
                  <div>
                    <div className="text-base font-semibold text-gray-900">
                      {[c?.first_name, c?.last_name].filter(Boolean).join(" ") || "Unknown customer"}
                    </div>
                    <div className="text-sm text-gray-500">
                      {c?.address}
                      {c?.apt_no ? ` Apt ${c.apt_no}` : ""}
                      {booking?.service_summary ? <> &middot; {booking.service_summary}</> : null}
                    </div>
                  </div>
                  <div className="text-sm text-gray-500 text-right">
                    {booking?.service_date ? day(booking.service_date) : ""}
                    {who ? <> &middot; {who}</> : null}
                    <span className="text-gray-400"> &middot; {jobPhotos.length} photo{jobPhotos.length === 1 ? "" : "s"}</span>
                  </div>
                </div>

                {(PHOTO_KINDS as readonly PhotoKind[]).map((kind) => {
                  const set = jobPhotos.filter((p) => isPhotoKind(p.kind) && p.kind === kind).reverse();
                  if (!set.length) return null;
                  return (
                    <div key={kind} className="mb-4 last:mb-0">
                      <h2 className="text-xs font-bold uppercase tracking-widest mb-2" style={{ color: kind === "issue" ? "#b45309" : GREEN }}>
                        {PHOTO_KIND_LABEL[kind]} <span className="font-medium text-gray-400">({set.length})</span>
                      </h2>
                      <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-2">
                        {set.map((p) => {
                          const url = urlFor.get(p.storage_path);
                          return url ? (
                            <a key={p.id} href={url} target="_blank" rel="noreferrer" className="group relative block aspect-square overflow-hidden rounded-lg bg-gray-100">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={url} alt={`${kind} photo`} loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" />
                              <span className="absolute bottom-1 right-1 rounded px-1 py-0.5 text-[10px] font-medium text-white" style={{ backgroundColor: "rgba(8,80,65,.8)" }}>
                                {clock(p.created_at)}
                              </span>
                            </a>
                          ) : (
                            <div key={p.id} className="flex aspect-square items-center justify-center rounded-lg bg-gray-100 text-[11px] text-gray-400">
                              missing
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
      <p className="mt-8 text-xs" style={{ color: DARK, opacity: 0.55 }}>
        Photo links on this page expire after an hour. Reload to refresh them.
      </p>
    </div>
  );
}
