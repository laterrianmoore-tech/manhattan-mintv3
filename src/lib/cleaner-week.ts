// Cleaner week (2026-12-31): the Sunday-evening text that sends each working
// cleaner her jobs for the coming Monday-to-Sunday week, and the portal panel
// where she marks the days she can work and confirms. Rows live in
// cleaner_weeks. Date math is on plain YYYY-MM-DD strings in New York time.
// Safe to import client-side (no secrets, no database).

import { arrivalTagFor } from "./arrival-window";

export const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type DayKey = (typeof DAY_KEYS)[number];
export const DAY_SHORT: Record<DayKey, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export function isDayKey(v: unknown): v is DayKey {
  return typeof v === "string" && (DAY_KEYS as readonly string[]).includes(v);
}

export function nyToday(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

export function addDays(date: string, n: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday for a YYYY-MM-DD date. */
function dow(date: string): number {
  return new Date(date + "T12:00:00Z").getUTCDay();
}

/** Monday of the week `date` falls in (weeks run Monday to Sunday). */
export function mondayOf(date: string): string {
  return addDays(date, -((dow(date) + 6) % 7));
}

/** The next Monday strictly after `date`: on a Sunday that is tomorrow. */
export function nextMonday(date: string): string {
  return addDays(mondayOf(date), 7);
}

export function isMonday(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && dow(date) === 1;
}

/** The seven dates of a week, Monday first, keyed mon..sun. */
export function weekDates(weekStart: string): Array<{ key: DayKey; date: string }> {
  return DAY_KEYS.map((key, i) => ({ key, date: addDays(weekStart, i) }));
}

/** "Jan 4" */
export function shortDate(date: string): string {
  return new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** "Mon 1/4" */
export function dayLabel(date: string): string {
  const d = new Date(date + "T12:00:00Z");
  return `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

export type WeekJob = {
  id: string;
  service_date: string;
  preferred_time_ranges?: unknown;
  cleaning_notes?: string | null;
  customers?: { first_name?: string | null; address?: string | null; apt_no?: string | null } | null;
};

/** "arrive 10:00am", "Morning", or "time to be confirmed". */
export function jobTimeLabel(job: WeekJob): string {
  const tag = arrivalTagFor(job, "cleaner week");
  if (tag) return `arrive ${tag}`;
  const ranges = Array.isArray(job.preferred_time_ranges) ? job.preferred_time_ranges.join(", ") : String(job.preferred_time_ranges || "");
  return ranges || "time to be confirmed";
}

/**
 * The Sunday text. No pay (only the dispatch text carries pay), no owner
 * name, and it never asks her to take on more work: it lists what is already
 * hers and asks which days she can work.
 */
export function weekText(opts: { firstName: string; weekStart: string; jobs: WeekJob[]; portalUrl: string }): string {
  const { firstName, weekStart, jobs, portalUrl } = opts;
  const head = `Hi ${firstName}, it's Manhattan Mint.`;
  if (!jobs.length) {
    return `${head} Nothing is on your schedule yet for the week of ${shortDate(weekStart)}. Please mark the days you can work here:\n${portalUrl}`;
  }
  const lines = [...jobs]
    .sort((a, b) => a.service_date.localeCompare(b.service_date))
    .map((j) => {
      const c = j.customers;
      // Street only: she has the full address in the portal.
      const street = (c?.address ?? "").split(",")[0].replace(/\s+/g, " ").trim();
      const apt = c?.apt_no ? ` Apt ${String(c.apt_no).trim()}` : "";
      return `${dayLabel(j.service_date)}, ${jobTimeLabel(j)}: ${c?.first_name ?? "Client"}, ${street}${apt}`.trim();
    });
  return `${head} Your week of ${shortDate(weekStart)}:\n${lines.join("\n")}\nPlease confirm your week and mark the days you can work here:\n${portalUrl}`;
}
