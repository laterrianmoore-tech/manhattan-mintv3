"use client";

import { useState } from "react";
import { DAY_SHORT, shortDate, type DayKey } from "@/lib/cleaner-week";

// "Your week" panel at the top of the cleaner portal (2026-12-31). After the
// Sunday text she taps the days she can work (days that already hold a job are
// fixed on) and confirms. Saved through /api/cleaner-week/; nobody is texted
// unless she leaves a note.

interface Props {
  token: string;
  weekStart: string;
  days: Array<{ key: DayKey; date: string; jobs: number }>;
  initialFree: DayKey[];
  confirmedAt: string | null;
  initialNote: string;
}

export default function WeekConfirm({ token, weekStart, days, initialFree, confirmedAt, initialNote }: Props) {
  const jobDays = days.filter((d) => d.jobs > 0).map((d) => d.key);
  const [free, setFree] = useState<Set<DayKey>>(new Set([...initialFree, ...jobDays]));
  const [note, setNote] = useState(initialNote);
  const [confirmed, setConfirmed] = useState(!!confirmedAt);
  const [editing, setEditing] = useState(!confirmedAt);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = (key: DayKey) => {
    if (jobDays.includes(key)) return;
    setFree((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  async function save() {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/cleaner-week/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, weekStart, freeDays: days.map((d) => d.key).filter((k) => free.has(k)), note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "That didn't save. Please try again.");
      setConfirmed(true);
      setEditing(false);
    } catch (err: any) {
      setError(err?.message || "That didn't save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const totalJobs = days.reduce((n, d) => n + d.jobs, 0);
  const workDays = days.filter((d) => free.has(d.key));

  return (
    <section
      className="mb-8 rounded-2xl p-5"
      style={{ backgroundColor: confirmed && !editing ? "#f3faf7" : "#fff", border: `1.5px solid ${confirmed && !editing ? "#cfe9df" : "#1d9e75"}` }}
    >
      <div className="flex items-baseline justify-between">
        <h2 className="text-xs font-bold uppercase tracking-widest" style={{ color: "#1d9e75" }}>
          Your week
        </h2>
        <span className="text-xs text-gray-400">
          {shortDate(weekStart)} to {shortDate(days[6].date)}
        </span>
      </div>

      {confirmed && !editing ? (
        <div className="mt-2 flex items-start justify-between gap-3">
          <p className="text-sm" style={{ color: "#085041" }}>
            <span className="font-semibold">
              <span style={{ color: "#1d9e75" }}>✓</span> Week confirmed.
            </span>{" "}
            {workDays.length ? `Working ${workDays.map((d) => DAY_SHORT[d.key]).join(", ")}.` : "No days marked."}
          </p>
          <button type="button" onClick={() => setEditing(true)} className="shrink-0 text-xs font-medium underline underline-offset-2" style={{ color: "#1d9e75" }}>
            Change
          </button>
        </div>
      ) : (
        <>
          <p className="mt-1.5 text-sm text-gray-600">
            {totalJobs
              ? `You have ${totalJobs} job${totalJobs === 1 ? "" : "s"} this week. Tap the other days you can work, then confirm.`
              : "Tap the days you can work this week, then confirm."}
          </p>

          <div className="mt-3.5 grid grid-cols-7 gap-1.5">
            {days.map((d) => {
              const hasJob = d.jobs > 0;
              const on = free.has(d.key);
              return (
                <button
                  key={d.key}
                  type="button"
                  onClick={() => toggle(d.key)}
                  aria-pressed={on}
                  disabled={saving}
                  className="flex flex-col items-center justify-center rounded-xl py-2 select-none transition-all"
                  style={{
                    minHeight: 62,
                    backgroundColor: hasJob ? "#085041" : on ? "#e1f5ee" : "#f3f4f6",
                    color: hasJob ? "#fff" : on ? "#085041" : "#9ca3af",
                    border: `1.5px solid ${hasJob ? "#085041" : on ? "#1d9e75" : "transparent"}`,
                    cursor: hasJob ? "default" : "pointer",
                  }}
                >
                  <span className="text-[11px] font-semibold uppercase tracking-wide">{DAY_SHORT[d.key]}</span>
                  <span className="text-[15px] font-semibold leading-tight">{Number(d.date.slice(8))}</span>
                  <span className="text-[10px] font-medium leading-tight" style={{ opacity: 0.85 }}>
                    {hasJob ? (d.jobs === 1 ? "1 job" : `${d.jobs} jobs`) : on ? "Free" : "Off"}
                  </span>
                </button>
              );
            })}
          </div>

          <label className="mt-3.5 block">
            <span className="text-xs text-gray-500">Anything we should know? (optional)</span>
            <input
              value={note}
              maxLength={400}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Wednesday I need to leave by 2"
              className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-sm text-gray-800 outline-none focus:border-emerald-500"
            />
          </label>

          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="mt-3.5 w-full rounded-xl font-semibold text-[15px] text-white select-none disabled:opacity-70"
            style={{ minHeight: 52, backgroundColor: "#1d9e75" }}
          >
            {saving ? "Saving…" : confirmed ? "Save changes" : "Confirm my week"}
          </button>
          {error && <p className="mt-2 text-sm text-red-500">{error}</p>}
        </>
      )}
    </section>
  );
}
