import { cardUrl } from "@/lib/manage-token";

// Night-before owner text for a booking that has no card on file (2026-12-17).
// The nightly hold pass used to skip these silently, so a hand-booked client
// with no card (Chardae Varlack, 12/16) was only flagged by the JOB DONE
// "collect manually" line, after the clean. This warns the owner the evening
// before, with the client's save-your-card link when a Stripe customer exists.
export function noCardAlertBody(opts: {
  name: string;
  total: number;
  stripeCustomerId: string | null;
  email?: string | null;
  siteUrl: string;
  /** The customer was already texted their card link by the card-request pass. */
  customerTexted?: boolean;
}): string {
  const amt = Number.isInteger(opts.total) ? `$${opts.total}` : `$${opts.total.toFixed(2)}`;
  const how = opts.customerTexted && opts.stripeCustomerId
    ? `They were texted their save-your-card link again tonight: ${cardUrl(opts.stripeCustomerId, opts.siteUrl)}`
    : opts.stripeCustomerId
    ? `Send them this save-your-card link tonight: ${cardUrl(opts.stripeCustomerId, opts.siteUrl)}`
    : `No Stripe customer yet. Make their card link: node scripts/card-on-file.mjs link ${opts.email || "<client email>"}`;
  return `⚠️ NO CARD ON FILE for tomorrow's clean: ${opts.name}, ${amt}. Job is still on. ${how} Otherwise Job Complete will say collect manually.`;
}
