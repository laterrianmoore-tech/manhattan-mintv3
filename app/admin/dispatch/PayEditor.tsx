"use client";

import { useState } from "react";

// Inline editor for what the cleaner is paid on a job (2026-10-08). Dispatch
// fills this from the pay table; the owner uses this to override it. Pay
// changes are internal only — the cleaner is never texted a pay update.
// "No pay line" (2026-11-01, primary slot): the owner settles this job's pay
// by hand, so dispatch computes nothing and the job text carries no Pay line.
// "Don't put the pay on the job text" (2026-11-02, primary slot): the number
// is recorded for accounting and payroll but the dispatch text has no Pay line
// (pay combined across visits, say).
export default function PayEditor({
  bookingId,
  initialAmount,
  initialHidden = false,
  suggested,
  suggestedLabel = "Table rate",
  slot = "primary",
  cleanerName,
  onDone,
  onClose,
}: {
  bookingId: string;
  initialAmount: number | null;
  /** Current cleaner_pay_hidden (primary slot). */
  initialHidden?: boolean;
  /** Table estimate shown as a hint when nothing is set yet. */
  suggested?: number | null;
  /** Where the hint comes from: "Table rate" or "Last visit" (2026-12-28). */
  suggestedLabel?: string;
  slot?: "primary" | "second";
  cleanerName?: string | null;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialAmount != null ? String(initialAmount) : suggested != null ? String(suggested) : "");
  const [hidden, setHidden] = useState(initialHidden);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleSave() {
    const amount = Number(value);
    if (!Number.isInteger(amount) || amount < 0) {
      setError("Enter a whole dollar amount.");
      return;
    }
    setBusy(true);
    setError("");
    const res = await fetch("/api/bookings/update-pay/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookingId, amount, slot, note, hideFromText: slot === "primary" && hidden }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const who = cleanerName ?? (slot === "second" ? "2nd cleaner" : "cleaner");
      const tail = data.hidden ? " Recorded for accounting; the job text won't show it." : "";
      onDone(
        (data.previous != null && data.previous !== amount
          ? `${who}'s pay: $${data.previous} → $${amount}.`
          : `${who}'s pay set to $${amount}.`) + tail,
      );
    } else {
      setError(data.error ?? "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  async function handleNoPay() {
    setBusy(true);
    setError("");
    const res = await fetch("/api/bookings/update-pay/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookingId, amount: null, slot: "primary", note }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const who = cleanerName ?? "cleaner";
      onDone(`${who}: no pay line — settle this one by hand. Dispatch won't text a number.`);
    } else {
      setError(data.error ?? "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-gray-500">{slot === "second" ? "2nd cleaner pay" : "Cleaner pay"}</span>
      <div className="flex items-center rounded-lg border border-gray-300 bg-white px-2 py-1">
        <span className="text-xs text-gray-400 mr-1">$</span>
        <input
          type="number"
          min={0}
          step={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-20 text-sm focus:outline-none"
          autoFocus
        />
      </div>
      {slot === "primary" && (
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="why (optional): neglected apt, agreed by text…"
          className="flex-1 min-w-[180px] rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs focus:outline-none"
        />
      )}
      <button
        onClick={handleSave}
        disabled={busy}
        className="px-3 py-1 rounded-lg text-white text-xs font-medium disabled:opacity-50"
        style={{ backgroundColor: "#1d9e75" }}
      >
        {busy ? "Saving…" : "Save pay"}
      </button>
      {slot === "primary" && (
        <button
          onClick={handleNoPay}
          disabled={busy}
          className="px-3 py-1 rounded-lg border border-gray-300 bg-white text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          title="Leave pay empty on purpose: dispatch skips the table and the job text has no Pay line. You settle it by hand."
        >
          No pay line
        </button>
      )}
      <button
        onClick={onClose}
        disabled={busy}
        className="px-3 py-1 rounded-lg text-xs text-gray-500 hover:text-gray-700"
      >
        Back
      </button>
      {slot === "primary" && (
        <label
          className="w-full flex items-center gap-2 text-xs text-gray-600 cursor-pointer"
          title="The number still counts in Accounting and the Thursday payroll text. The dispatch text just has no Pay line."
        >
          <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="h-3.5 w-3.5" />
          Don&apos;t put the pay on the job text (still counts in Accounting)
        </label>
      )}
      {suggested != null && initialAmount == null && (
        <p className="w-full text-[11px] text-gray-400">{suggestedLabel}: ${suggested}. Dispatch uses it unless you save a number here.</p>
      )}
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
}
