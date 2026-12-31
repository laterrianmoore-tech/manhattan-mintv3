"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_PHOTO_BYTES, PHOTO_MAX_EDGE, type PhotoCounts, type PhotoKind } from "@/lib/job-photos";

// Before / after photos on a job card (2026-12-31). The cleaner picks photos
// from her camera or library; each one is shrunk on the phone (long side
// 1600px) so it sends quickly on cell data, then posted to /api/job-photos/.
// Nothing is texted to anyone.

interface Props {
  token: string;
  bookingId: string;
  initialCounts: PhotoCounts;
  /** Smaller layout for a job already marked complete. */
  compact?: boolean;
}

type Thumb = { id: string; url: string; kind: PhotoKind };

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* fall through to <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("unreadable"));
      img.src = url;
    });
  } finally {
    // Revoked after decode; the element keeps its pixels.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

async function shrink(file: File): Promise<Blob> {
  try {
    const src = await loadBitmap(file);
    const w = "naturalWidth" in src ? src.naturalWidth : src.width;
    const h = "naturalHeight" in src ? src.naturalHeight : src.height;
    const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (blob && blob.size > 0) return blob;
    throw new Error("empty");
  } catch {
    // A format this phone can't redraw: send it as is when it is small enough.
    if (["image/jpeg", "image/png", "image/webp"].includes(file.type) && file.size <= MAX_PHOTO_BYTES) return file;
    throw new Error("We couldn't read that photo. Try taking it again with the camera.");
  }
}

export default function PhotoUploader({ token, bookingId, initialCounts, compact = false }: Props) {
  const [counts, setCounts] = useState<PhotoCounts>(initialCounts);
  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const beforeRef = useRef<HTMLInputElement>(null);
  const afterRef = useRef<HTMLInputElement>(null);
  const issueRef = useRef<HTMLInputElement>(null);

  // Free the preview images when the card goes away.
  const thumbsRef = useRef<Thumb[]>([]);
  thumbsRef.current = thumbs;
  useEffect(() => () => thumbsRef.current.forEach((t) => URL.revokeObjectURL(t.url)), []);

  const busy = progress !== null;

  async function send(kind: PhotoKind, list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    setError("");
    setSavedNote("");
    setProgress({ done: 0, total: files.length });
    let saved = 0;
    let lastError = "";

    for (let i = 0; i < files.length; i++) {
      try {
        const blob = await shrink(files[i]);
        const body = new FormData();
        body.set("token", token);
        body.set("bookingId", bookingId);
        body.set("kind", kind);
        body.set("file", new File([blob], "photo.jpg", { type: blob.type || "image/jpeg" }));
        const res = await fetch("/api/job-photos/", { method: "POST", body });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) throw new Error(data.error || "The photo didn't save. Please try again.");
        saved += 1;
        if (data.counts) setCounts(data.counts);
        const url = URL.createObjectURL(blob);
        setThumbs((prev) => [...prev, { id: `${Date.now()}-${i}`, url, kind }]);
      } catch (err: any) {
        lastError = err?.message || "The photo didn't save. Please try again.";
      }
      setProgress({ done: i + 1, total: files.length });
    }

    setProgress(null);
    if (saved) setSavedNote(`${saved} photo${saved === 1 ? "" : "s"} saved.`);
    if (lastError) {
      const missed = files.length - saved;
      setError(files.length > 1 ? `${missed} of ${files.length} didn't save. ${lastError}` : lastError);
    }
  }

  const pick = (ref: React.RefObject<HTMLInputElement | null>) => () => {
    if (ref.current) {
      ref.current.value = "";
      ref.current.click();
    }
  };

  return (
    <div className={compact ? "mt-2" : "mt-4 pt-4 border-t border-gray-100"}>
      {!compact && (
        <div className="flex items-baseline justify-between mb-2.5">
          <h3 className="text-xs font-bold uppercase tracking-widest" style={{ color: "#1d9e75" }}>
            Photos
          </h3>
          <span className="text-xs text-gray-400">Add them here, no need to text</span>
        </div>
      )}

      <input ref={beforeRef} type="file" accept="image/*" multiple hidden onChange={(e) => send("before", e.target.files)} />
      <input ref={afterRef} type="file" accept="image/*" multiple hidden onChange={(e) => send("after", e.target.files)} />
      <input ref={issueRef} type="file" accept="image/*" multiple hidden onChange={(e) => send("issue", e.target.files)} />

      <div className="grid grid-cols-2 gap-2.5">
        <PhotoButton label="Before photos" count={counts.before} disabled={busy} onClick={pick(beforeRef)} compact={compact} />
        <PhotoButton label="After photos" count={counts.after} disabled={busy} onClick={pick(afterRef)} compact={compact} />
      </div>

      <button
        type="button"
        onClick={pick(issueRef)}
        disabled={busy}
        className="mt-2.5 text-xs font-medium underline underline-offset-2 disabled:opacity-50"
        style={{ color: "#b45309" }}
      >
        Something to flag? Add a photo{counts.issue ? ` (${counts.issue} added)` : ""}
      </button>

      {busy && progress && (
        <div className="mt-3">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
            <div
              className="h-full rounded-full transition-all"
              style={{ width: `${Math.max(8, (progress.done / progress.total) * 100)}%`, backgroundColor: "#1d9e75" }}
            />
          </div>
          <p className="mt-1.5 text-xs text-gray-500">
            Saving photo {Math.min(progress.done + 1, progress.total)} of {progress.total}. Keep this page open.
          </p>
        </div>
      )}

      {thumbs.length > 0 && (
        <div className="mt-3 grid grid-cols-4 gap-1.5">
          {thumbs.map((t) => (
            <div key={t.id} className="relative aspect-square overflow-hidden rounded-lg bg-gray-100">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={t.url} alt={`${t.kind} photo`} className="h-full w-full object-cover" />
              <span
                className="absolute bottom-1 left-1 rounded px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white"
                style={{ backgroundColor: t.kind === "issue" ? "rgba(180,83,9,.9)" : "rgba(8,80,65,.85)" }}
              >
                {t.kind === "issue" ? "Flag" : t.kind}
              </span>
            </div>
          ))}
        </div>
      )}

      {savedNote && !busy && (
        <p className="mt-2.5 text-xs font-medium" style={{ color: "#085041" }}>
          <span style={{ color: "#1d9e75" }}>✓</span> {savedNote}
        </p>
      )}
      {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
    </div>
  );
}

function PhotoButton({
  label,
  count,
  disabled,
  onClick,
  compact,
}: {
  label: string;
  count: number;
  disabled: boolean;
  onClick: () => void;
  compact: boolean;
}) {
  const has = count > 0;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex flex-col items-center justify-center rounded-xl text-[14px] font-semibold transition-all select-none disabled:opacity-60"
      style={{
        minHeight: compact ? 44 : 60,
        backgroundColor: has ? "#e1f5ee" : "#fff",
        color: "#085041",
        border: `1.5px solid ${has ? "#1d9e75" : "#cfe9df"}`,
      }}
    >
      <span>{label}</span>
      <span className="text-[11px] font-medium" style={{ color: has ? "#1d9e75" : "#9ca3af" }}>
        {has ? `✓ ${count} added · add more` : "Tap to add"}
      </span>
    </button>
  );
}
