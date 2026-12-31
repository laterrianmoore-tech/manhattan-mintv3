"use client";

import { useState } from "react";
import { LEAD_SOURCES, leadSourceLabel } from "@/lib/lead-source";

// "Source" line on every job on /admin/dispatch (2026-12-31): where the
// customer came from. The quote form fills it in; bookings made by hand show
// "Source not recorded" in amber until one is picked here. Texts no one.
export default function SourcePicker({ bookingId, source }: { bookingId: string; source?: string | null }) {
  const [value, setValue] = useState<string | null>(source ?? null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async (key: string) => {
    let detail = "";
    if (key === "other") {
      detail = window.prompt("Where did they come from? (a few words)") ?? "";
    }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/bookings/update-source/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId, source: key, detail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the source.");
      setValue(data.leadSource ?? null);
      setOpen(false);
    } catch (err: any) {
      setError(err?.message || "Could not save the source.");
    } finally {
      setSaving(false);
    }
  };

  const key = value?.startsWith("other: ") ? "other" : value ?? "";

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" onClick={(e) => e.stopPropagation()}>
      {value ? (
        <span className="text-gray-500">
          Source: <span className="font-medium text-gray-700">{leadSourceLabel(value)}</span>
        </span>
      ) : (
        <span className="font-medium text-amber-700">Source not recorded</span>
      )}
      {open ? (
        <select
          autoFocus
          disabled={saving}
          value={key}
          onChange={(e) => save(e.target.value)}
          onBlur={() => !saving && setOpen(false)}
          className="rounded border border-gray-300 bg-white px-1.5 py-0.5 text-xs text-gray-800"
        >
          <option value="" disabled>
            Choose a source
          </option>
          {LEAD_SOURCES.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="font-medium underline underline-offset-2 hover:no-underline"
          style={{ color: "#1d9e75" }}
        >
          {value ? "Change" : "Set source"}
        </button>
      )}
      {error && <span className="text-red-600">{error}</span>}
    </div>
  );
}
