// Prints the three customer card texts with sample details. Sends nothing.
//   npx tsx scripts/card-request-samples.mts
import { readFileSync } from "node:fs";
for (const line of readFileSync(process.env.MM_ENV_FILE || ".env.local", "utf8").split(/\r?\n/)) { const m = line.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, ""); }
const { cardRequestBody, cardNudgeBody, cardDeclinedBody } = await import("../src/lib/card-request");
const link = "https://manhattanmintnyc.com/card/?c=cus_SAMPLE&t=0123456789abcdef";
const a = { firstName: "Jordan", serviceDate: "2026-12-23", link };
console.log("--- 48 hours before ---\n" + cardRequestBody({ ...a, arrival: null }).body);
console.log("\n--- 48 hours before, with an arrival time ---\n" + cardRequestBody({ ...a, arrival: "10:00am" }).body);
console.log("\n--- day before, still no card ---\n" + cardNudgeBody(a).body);
console.log("\n--- day before, card declined ---\n" + cardDeclinedBody(a).body);
