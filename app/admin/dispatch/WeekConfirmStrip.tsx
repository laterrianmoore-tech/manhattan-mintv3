import { DAY_SHORT, isDayKey, shortDate } from "@/lib/cleaner-week";

// Above the week board on /admin/dispatch (2026-12-31): who was sent the
// Sunday week text, who has confirmed, the days each said she can work and
// any note she left. Read-only.

export type WeekConfirmRow = {
  cleaner_id: string;
  week_start: string;
  text_sent_at: string | null;
  confirmed_at: string | null;
  free_days: string[] | null;
  note: string | null;
};

export default function WeekConfirmStrip({ weekStart, rows, names }: { weekStart: string; rows: WeekConfirmRow[]; names: Map<string, string> }) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => (names.get(a.cleaner_id) ?? "").localeCompare(names.get(b.cleaner_id) ?? ""));
  const confirmed = sorted.filter((r) => r.confirmed_at).length;

  return (
    <div className="mb-4 rounded-xl border border-gray-200 bg-white px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 mb-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-700">Week of {shortDate(weekStart)}: confirmations</h2>
        <span className="text-xs text-gray-500">
          {confirmed} of {sorted.length} confirmed
        </span>
      </div>
      <ul className="space-y-1.5">
        {sorted.map((r) => {
          const days = (r.free_days ?? []).filter(isDayKey).map((d) => DAY_SHORT[d]);
          return (
            <li key={r.cleaner_id} className="text-sm text-gray-700">
              <span className="font-semibold text-gray-900">{names.get(r.cleaner_id) ?? "Unknown"}</span>{" "}
              {r.confirmed_at ? (
                <>
                  <span className="font-medium" style={{ color: "#1d9e75" }}>
                    ✓ confirmed
                  </span>
                  <span className="text-gray-500"> &middot; {days.length ? `can work ${days.join(", ")}` : "no days marked"}</span>
                </>
              ) : (
                <span className="font-medium text-amber-700">texted, not confirmed yet</span>
              )}
              {r.note && <span className="block text-xs text-gray-600 mt-0.5">Note: {r.note}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
