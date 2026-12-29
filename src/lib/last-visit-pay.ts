// What the cleaner was paid on a customer's last visit (2026-12-28).
//
// Why: the pay table only knows list rows. For a returning customer it showed
// $100 where the owner had been paying $85 to $95, and added half of every
// add-on carried over from the first booking again (windows, laundry), so the
// dispatch page suggested $145 for a $95 job. The owner's rule: a returning
// customer's job pays what the cleaner got last time; the table is only for a
// customer with no paid visit yet.
import { supabaseAdmin } from "@/lib/supabase";

export type LastVisitPay = {
  amount: number;
  /** YYYY-MM-DD of the visit the number comes from. */
  date: string;
  /** Solo paid visits on record; 1 means the number comes from the first clean. */
  visits: number;
};

const shortDate = (iso: string) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;

export function lastVisitNote(last: LastVisitPay): string {
  return `Same as last visit (${shortDate(last.date)}, $${last.amount})`;
}

export function lastVisitWarnings(last: LastVisitPay, ticket: number | null | undefined): string[] {
  const warnings: string[] = [];
  if (last.visits === 1) {
    warnings.push(`$${last.amount} is from the first clean on ${shortDate(last.date)}; lower it with Edit pay if that was a deep-clean rate.`);
  }
  const t = Number(ticket ?? 0) || 0;
  if (t > 0 && last.amount >= t) {
    warnings.push(`Pay $${last.amount} is at or above the $${t} ticket: no margin.`);
  }
  return warnings;
}

/**
 * Last completed, solo, paid visit per customer. Two-cleaner visits are
 * skipped because their pay is a split, not the job's rate. Customers with no
 * such visit are simply absent from the map (the caller falls back to the table).
 */
export async function lastVisitPayByCustomer(
  customerIds: string[],
  excludeBookingId?: string,
): Promise<Map<string, LastVisitPay>> {
  const out = new Map<string, LastVisitPay>();
  const ids = Array.from(new Set(customerIds.filter(Boolean)));
  if (!ids.length) return out;
  const { data, error } = await supabaseAdmin
    .from("bookings")
    .select("id, customer_id, service_date, cleaner_pay, second_cleaner_id")
    .in("customer_id", ids)
    .eq("status", "completed")
    .gt("cleaner_pay", 0)
    .order("service_date", { ascending: false });
  if (error) {
    console.error("[last-visit-pay] lookup failed, falling back to the pay table:", error.message);
    return out;
  }
  for (const row of (data ?? []) as any[]) {
    if (row.second_cleaner_id || row.id === excludeBookingId) continue;
    const seen = out.get(row.customer_id);
    if (seen) seen.visits += 1;
    else out.set(row.customer_id, { amount: Number(row.cleaner_pay), date: row.service_date, visits: 1 });
  }
  return out;
}
