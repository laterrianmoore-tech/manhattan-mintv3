import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { supabaseAdmin } from "@/lib/supabase";
import { emptyCounts, isPhotoKind, JOB_PHOTO_BUCKET, MAX_PHOTO_BYTES, MAX_PHOTOS_PER_JOB } from "@/lib/job-photos";

// POST /api/job-photos/ (2026-12-31): one photo from the cleaner portal.
// Multipart form: token (her portal token), bookingId, kind (before | after |
// issue), file (an image the portal has already shrunk). The photo goes to the
// private job-photos bucket and a row to job_photos. Texts no one: the point
// is that photos stop arriving on the owner's phone.

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

function fail(error: string, status = 400) {
  return NextResponse.json({ ok: false, error }, { status });
}

export async function POST(req: Request) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("That photo was too large to send. Try again, one photo at a time.", 413);
  }

  const token = String(form.get("token") || "");
  const bookingId = String(form.get("bookingId") || "");
  const kind = form.get("kind");
  const file = form.get("file");

  if (!token || !bookingId || !isPhotoKind(kind) || !(file instanceof File)) {
    return fail("Missing photo details.");
  }
  const ext = EXT[file.type];
  if (!ext) return fail("Only photos can be added here (JPG or PNG).");
  if (file.size > MAX_PHOTO_BYTES) return fail("That photo is too large. Try again, or take it at a lower quality.", 413);
  if (file.size === 0) return fail("That photo came through empty. Please try again.");

  const { data: cleaner } = await supabaseAdmin.from("cleaners").select("id").eq("portal_token", token).single();
  if (!cleaner) return fail("Not found.", 404);

  const { data: booking } = await supabaseAdmin
    .from("bookings")
    .select("id, status, assigned_cleaner_id, second_cleaner_id")
    .eq("id", bookingId)
    .single();
  if (!booking || (booking.assigned_cleaner_id !== cleaner.id && booking.second_cleaner_id !== cleaner.id)) {
    return fail("Not found.", 404);
  }
  if (booking.status === "cancelled") return fail("This job was cancelled.");

  const { data: existing, error: countError } = await supabaseAdmin
    .from("job_photos" as never)
    .select("kind")
    .eq("booking_id", bookingId);
  if (countError) {
    console.error("[job-photos] job_photos read failed:", countError.message);
    return fail("Photos aren't switched on yet. Please text them for now.", 503);
  }
  const rows = (existing ?? []) as unknown as Array<{ kind: string }>;
  if (rows.length >= MAX_PHOTOS_PER_JOB) {
    return fail(`This job already has ${MAX_PHOTOS_PER_JOB} photos, which is the limit.`);
  }

  const path = `${bookingId}/${kind}-${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  const { error: uploadError } = await supabaseAdmin.storage
    .from(JOB_PHOTO_BUCKET)
    .upload(path, bytes, { contentType: file.type, upsert: false });
  if (uploadError) {
    console.error("[job-photos] upload failed:", uploadError.message);
    return fail("The photo didn't save. Check your signal and try again.", 502);
  }

  const { error: insertError } = await supabaseAdmin
    .from("job_photos" as never)
    .insert({ booking_id: bookingId, cleaner_id: cleaner.id, kind, storage_path: path } as never);
  if (insertError) {
    console.error("[job-photos] row insert failed:", insertError.message);
    // Don't leave a file nobody can find.
    await supabaseAdmin.storage.from(JOB_PHOTO_BUCKET).remove([path]);
    return fail("The photo didn't save. Please try again.", 500);
  }

  const counts = emptyCounts();
  for (const r of rows) if (isPhotoKind(r.kind)) counts[r.kind] += 1;
  counts[kind] += 1;
  return NextResponse.json({ ok: true, counts });
}
