// 2026-12-31: end-to-end test of the cleaner photo upload on the LIVE site.
// Posts one small generated PNG to https://manhattanmintnyc.com/api/job-photos/
// as "Test Cleaner" on her completed June 2 test job (536741df…), checks the
// job_photos row and that a signed link serves the file, checks a wrong
// cleaner is refused, then deletes the test row and file. Texts no one.
// Usage: node scripts/test-photo-upload-1231.mjs
import { createClient } from "@supabase/supabase-js";
import fs from "fs";
import zlib from "zlib";

for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, "");
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const SITE = "https://manhattanmintnyc.com";

// A real 64x64 mint-green PNG.
function png(size, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const { data: cleaner } = await db.from("cleaners").select("id, portal_token").eq("first_name", "Test").eq("last_name", "Cleaner").single();
const { data: job } = await db.from("bookings").select("id").eq("assigned_cleaner_id", cleaner.id).eq("status", "completed").limit(1).single();
if (!cleaner?.portal_token || !job) throw new Error("no test cleaner job to upload against");

const post = async (token, kind) => {
  const body = new FormData();
  body.set("token", token);
  body.set("bookingId", job.id);
  body.set("kind", kind);
  body.set("file", new File([png(64, [29, 158, 117])], "photo.png", { type: "image/png" }));
  const res = await fetch(`${SITE}/api/job-photos/`, { method: "POST", body });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

const wrong = await post("not-a-real-token", "before");
console.log("wrong cleaner link:", wrong.status, wrong.json.error);

const up = await post(cleaner.portal_token, "after");
console.log("upload:", up.status, JSON.stringify(up.json));

const { data: rows } = await db.from("job_photos").select("id, kind, storage_path, cleaner_id").eq("booking_id", job.id);
console.log("rows for the test job:", rows?.length, rows?.map((r) => `${r.kind} ${r.storage_path.split("/")[1]} cleanerMatch=${r.cleaner_id === cleaner.id}`));

for (const r of rows ?? []) {
  const signed = await db.storage.from("job-photos").createSignedUrl(r.storage_path, 60);
  const got = signed.data ? await fetch(signed.data.signedUrl) : null;
  console.log("signed link:", got?.status, got?.headers.get("content-type"), "bytes", got ? (await got.arrayBuffer()).byteLength : 0);
  const pub = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/job-photos/${r.storage_path}`);
  console.log("public link (should be refused):", pub.status);
}

// Portal page shows the buttons now that the table exists.
const portal = await fetch(`${SITE}/cleaner/${cleaner.portal_token}/`).then((r) => r.text());
console.log("portal shows photo buttons:", portal.includes("After photos"));

// Clean up the test photo.
if (rows?.length) {
  const rm = await db.storage.from("job-photos").remove(rows.map((r) => r.storage_path));
  const del = await db.from("job_photos").delete().eq("booking_id", job.id);
  const left = await db.from("job_photos").select("id", { count: "exact", head: true });
  console.log("cleanup: file", rm.error ? rm.error.message : "removed", "| row", del.error ? del.error.message : "deleted", "| rows left in table:", left.count);
}
