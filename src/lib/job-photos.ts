// Job photos (2026-12-31): before / after photos a cleaner adds from her
// portal, stored in the private Supabase Storage bucket below with one row per
// photo in job_photos. Safe to import client-side (constants only).

export const JOB_PHOTO_BUCKET = "job-photos";

export const PHOTO_KINDS = ["before", "after", "issue"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const PHOTO_KIND_LABEL: Record<PhotoKind, string> = {
  before: "Before",
  after: "After",
  issue: "Something to flag",
};

export function isPhotoKind(value: unknown): value is PhotoKind {
  return typeof value === "string" && (PHOTO_KINDS as readonly string[]).includes(value);
}

/** Most photos one job can hold, so a stuck phone can't fill the bucket. */
export const MAX_PHOTOS_PER_JOB = 60;
/** Upload size cap after the portal shrinks the photo (bytes). */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
/** Longest side the portal shrinks a photo to before sending. */
export const PHOTO_MAX_EDGE = 1600;

export type PhotoCounts = Record<PhotoKind, number>;
export const emptyCounts = (): PhotoCounts => ({ before: 0, after: 0, issue: 0 });
