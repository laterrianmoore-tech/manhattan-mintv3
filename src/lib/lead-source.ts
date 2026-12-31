// Where a booking came from (2026-12-31). The quote form asks every customer
// "How did you hear about us?" and the answer is stored on bookings.lead_source
// as one of the keys below ("other: <their words>" for Other). Hand-made
// bookings get theirs set from /admin/dispatch. Safe to import client-side.

export const LEAD_SOURCES = [
  { key: "google_search", label: "Google search" },
  { key: "google_maps", label: "Google Maps or reviews" },
  { key: "friend", label: "A friend or neighbor" },
  { key: "building", label: "My building, doorman or broker" },
  { key: "yelp", label: "Yelp" },
  { key: "social", label: "Instagram or Facebook" },
  { key: "nextdoor", label: "Nextdoor" },
  { key: "email", label: "An email from Manhattan Mint" },
  { key: "returning", label: "I've booked with you before" },
  { key: "other", label: "Somewhere else" },
] as const;

export type LeadSourceKey = (typeof LEAD_SOURCES)[number]["key"];

const KEYS = new Set<string>(LEAD_SOURCES.map((s) => s.key));

export function isLeadSourceKey(value: unknown): value is LeadSourceKey {
  return typeof value === "string" && KEYS.has(value);
}

/** The value stored on the booking: the key, or "other: <detail>" when they typed one. */
export function leadSourceValue(key: string, detail?: string): string | null {
  if (!isLeadSourceKey(key)) return null;
  const clean = (detail || "").replace(/\s+/g, " ").trim().slice(0, 120);
  return key === "other" && clean ? `other: ${clean}` : key;
}

/** Plain-words label for a stored value, for the owner alert and the dispatch page. */
export function leadSourceLabel(stored?: string | null): string {
  if (!stored) return "Not recorded";
  if (stored.startsWith("other: ")) return `Other: ${stored.slice(7)}`;
  return LEAD_SOURCES.find((s) => s.key === stored)?.label ?? stored;
}
