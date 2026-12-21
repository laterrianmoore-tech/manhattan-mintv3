// Lists who the nightly card-request step WOULD text, with the exact wording. Sends nothing.
//   npx tsx scripts/card-request-dryrun.mts
import { readFileSync } from "node:fs";
for (const line of readFileSync(process.env.MM_ENV_FILE || ".env.local", "utf8").split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, ""); }
const { runCardRequests } = await import("../src/lib/card-request");
const r = await runCardRequests({ dryRun: true, siteUrl: "https://manhattanmintnyc.com" });
for (const x of r.results) {
  console.log(`${x.serviceDate} ${x.kind.padEnd(5)} ${x.bookingId.slice(0, 8)} ${x.customer.padEnd(12)} ${x.action}${x.reason ? `: ${x.reason}` : ""}`);
  if (x.body) console.log("    " + x.body.replace(/\n/g, "\n    "));
}
console.log(`\nenabled=${r.enabled} ok=${r.ok}${"error" in r ? ` error=${r.error}` : ""}`);
