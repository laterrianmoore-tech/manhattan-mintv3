"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import ScheduleEditor from "./ScheduleEditor";
import PriceEditor from "./PriceEditor";
import PayEditor from "./PayEditor";
import NotesLink from "./NotesLink";
import SourcePicker from "./SourcePicker";
import { STATUS_ORDER, type CleanerDayStatus } from "@/lib/availability";

type Cleaner = {
  id: string;
  first_name: string;
  last_name: string;
  status: string;
  /** Hours she usually works, e.g. "9am–1pm" (2026-11-09); undefined before the migration. */
  available_hours?: string | null;
};

type Booking = {
  id: string;
  service_date: string;
  service_summary: string;
  cleaning_notes?: string | null;
  /** Where the customer came from (2026-12-31); undefined before the migration. */
  lead_source?: string | null;
  bedrooms: number;
  preferred_time_ranges: string[] | null;
  pricing_total: number;
  stripe_charge_id?: string | null;
  stripe_customer_id?: string | null;
  // Cleaner pay (2026-10-08) — undefined until the migration has run.
  cleaner_pay?: number | null;
  cleaner_pay_source?: "auto" | "manual" | "estimate" | null;
  cleaner_pay_note?: string | null;
  cleaner_pay_hidden?: boolean | null;
  customers: {
    first_name: string;
    last_name: string;
    address: string;
    apt_no: string | null;
  };
};

export type SuggestedPay = { amount: number; note: string; warnings: string[]; basis?: "last" | "table" };

// Payment state at a glance: the card hold is placed at booking (or the day
// before) and captured at Job Complete.
function HoldBadge({ booking }: { booking: Pick<Booking, "stripe_charge_id" | "stripe_customer_id" | "pricing_total"> }) {
  if (!booking.pricing_total) return null;
  if (booking.stripe_charge_id) {
    return <span className="ml-1 text-[11px] font-semibold text-green-700" title="Money is reserved on the card; captured at Job Complete">hold ✓</span>;
  }
  if (booking.stripe_customer_id) {
    return <span className="ml-1 text-[11px] font-semibold text-amber-600" title="Card on file but no hold yet — placed automatically the day before">no hold</span>;
  }
  return <span className="ml-1 text-[11px] font-semibold text-red-600" title="No card on file">no card</span>;
}

export default function DispatchRow({
  booking,
  cleaners,
  suggestedPay,
  cleanerStatus,
}: {
  booking: Booking;
  cleaners: Cleaner[];
  suggestedPay?: SuggestedPay | null;
  /** Per cleaner, what her day looks like on this job's date (2026-11-02): free, already booked, or usually off. */
  cleanerStatus?: Record<string, CleanerDayStatus & { quiet?: boolean }>;
}) {
  const router = useRouter();
  const [selectedCleaner, setSelectedCleaner] = useState("");
  // Optional teammate — a 2-person job. Dispatched right after the first cleaner.
  const [selectedSecond, setSelectedSecond] = useState("");
  const [loading, setLoading] = useState(false);
  const [dispatched, setDispatched] = useState(false);
  const [dispatchedName, setDispatchedName] = useState("");
  const [dispatchedPay, setDispatchedPay] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [editingPrice, setEditingPrice] = useState(false);
  const [editingPay, setEditingPay] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState("");
  const [error, setError] = useState("");

  // What dispatch will text: the owner's number if one is saved, else the table.
  const manualPay = booking.cleaner_pay != null && booking.cleaner_pay_source === "manual";
  // "No pay line" (2026-11-01): the owner took the pay in hand with no number,
  // so dispatch texts nothing and the table estimate is not shown.
  const payByHand = booking.cleaner_pay == null && booking.cleaner_pay_source === "manual";
  const payShown = manualPay ? booking.cleaner_pay : payByHand ? null : suggestedPay?.amount ?? null;
  const payWarnings = manualPay || payByHand ? [] : suggestedPay?.warnings ?? [];

  const dateStr = new Date(booking.service_date + "T12:00:00").toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timeRange = Array.isArray(booking.preferred_time_ranges)
    ? booking.preferred_time_ranges.join(", ")
    : booking.preferred_time_ranges || "—";
  const aptSuffix = booking.customers.apt_no ? ` Apt ${booking.customers.apt_no}` : "";

  // Cleaner picker: free cleaners first, then those already booked that day,
  // then anyone usually off. Each option says why, so the owner never has to
  // scroll the assigned list to find out.
  const statusOf = (id: string) => cleanerStatus?.[id];
  const orderedCleaners = [...cleaners].sort((a, b) => {
    const sa = statusOf(a.id)?.kind ?? "free";
    const sb = statusOf(b.id)?.kind ?? "free";
    return STATUS_ORDER[sa] - STATUS_ORDER[sb] || a.first_name.localeCompare(b.first_name);
  });
  const optionLabel = (c: Cleaner) => {
    const s = statusOf(c.id);
    const hours = typeof c.available_hours === "string" && c.available_hours.trim() ? ` (${c.available_hours.trim()})` : "";
    const name = `${c.first_name} ${c.last_name}`.trim() + hours;
    if (!s) return name;
    if (s.kind === "busy") return `${name} — booked: ${s.detail}`;
    return `${name} — ${s.detail}`;
  };
  const isQuiet = (c: Cleaner) => !!statusOf(c.id)?.quiet;
  const freeNames = orderedCleaners
    .filter((c) => !isQuiet(c) && (statusOf(c.id)?.kind ?? "free") === "free")
    .map((c) => c.first_name);
  const dayShort = dateStr.split(",")[0];
  // <optgroup>s so the list reads as an answer: who's free, who's booked,
  // who's off, then the quiet accounts at the very bottom.
  const groups = (exclude: string): { label: string; items: Cleaner[] }[] => {
    const pool = orderedCleaners.filter((c) => c.id !== exclude);
    if (!cleanerStatus) return [{ label: "", items: pool }];
    const pick = (kind: CleanerDayStatus["kind"]) => pool.filter((c) => !isQuiet(c) && (statusOf(c.id)?.kind ?? "free") === kind);
    return [
      { label: `Free ${dayShort}`, items: pick("free") },
      { label: `Already booked ${dayShort}`, items: pick("busy") },
      { label: `Usually off ${dayShort}`, items: pick("off") },
      { label: "No jobs in 90 days", items: pool.filter(isQuiet) },
    ].filter((g) => g.items.length);
  };
  const renderGroups = (exclude: string) =>
    groups(exclude).map((g) =>
      g.label ? (
        <optgroup key={g.label} label={g.label}>
          {g.items.map((c) => (
            <option key={c.id} value={c.id}>
              {optionLabel(c)}
            </option>
          ))}
        </optgroup>
      ) : (
        g.items.map((c) => (
          <option key={c.id} value={c.id}>
            {optionLabel(c)}
          </option>
        ))
      ),
    );

  async function handleDispatch() {
    if (!selectedCleaner) {
      setError("Select a cleaner first.");
      return;
    }
    setLoading(true);
    setError("");

    const res = await fetch("/api/dispatch/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookingId: booking.id, cleanerId: selectedCleaner }),
    });

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      const name = cleaners.find((c) => c.id === selectedCleaner);
      const cleanerName = name ? `${name.first_name} ${name.last_name}` : "cleaner";
      if (data.smsSent === false) {
        setError(
          `Assigned to ${cleanerName}, but the job TEXT DID NOT SEND — text them manually. (${data.smsError ?? "unknown error"})`
        );
        setLoading(false);
        router.refresh();
        return;
      }

      // What the cleaner was told they'll earn.
      const payBits: string[] = [];
      if (data.pay != null) payBits.push(`${name?.first_name ?? "cleaner"} $${data.pay}${data.paySource === "manual" ? " (your number)" : ""}${data.payHidden ? " — recorded, not on the text" : ""}`);
      else if (data.payByHand) payBits.push(`${name?.first_name ?? "cleaner"}: no pay line (you settle it by hand)`);
      else payBits.push(`${name?.first_name ?? "cleaner"}: no pay texted — set it with Edit pay`);
      if (Array.isArray(data.payWarnings) && data.payWarnings.length) payBits.push(data.payWarnings.join(" "));

      // Second cleaner, if one was picked. The job is already assigned to the
      // first cleaner at this point, so a failure here is reported, not fatal.
      let label = cleanerName;
      if (selectedSecond && selectedSecond !== selectedCleaner) {
        const second = cleaners.find((c) => c.id === selectedSecond);
        const secondName = second ? `${second.first_name} ${second.last_name}` : "2nd cleaner";
        const res2 = await fetch("/api/dispatch/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bookingId: booking.id, cleanerId: selectedSecond, slot: "second" }),
        });
        const data2 = await res2.json().catch(() => ({}));
        if (!res2.ok) {
          setError(
            `Assigned to ${cleanerName} and texted, but adding ${secondName} failed: ${data2.error ?? "unknown error"}. Add them from the Assigned list.`
          );
          setLoading(false);
          router.refresh();
          return;
        }
        if (data2.smsSent === false) {
          setError(
            `Assigned to ${cleanerName} + ${secondName}, but ${secondName}'s job TEXT DID NOT SEND — text them manually. (${data2.smsError ?? "unknown error"})`
          );
          setLoading(false);
          router.refresh();
          return;
        }
        label = `${cleanerName} + ${secondName}`;
        if (data2.pay != null) payBits.push(`${second?.first_name ?? "2nd"} $${data2.pay}`);
        else if (data2.payNeedsOwner) payBits.push(`${second?.first_name ?? "2nd cleaner"}: the table doesn't split 2-person jobs — set their pay from the Assigned list`);
      }

      setDispatchedName(label);
      setDispatchedPay(payBits.join(" · "));
      setDispatched(true);
      router.refresh();
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Something went wrong. Try again.");
      setLoading(false);
    }
  }

  async function handleCancel() {
    if (
      !window.confirm(
        `Cancel ${booking.customers.first_name}'s ${dateStr} booking? Use this to clear duplicates and tests too.`
      )
    )
      return;
    setLoading(true);
    setError("");

    const res = await fetch("/api/bookings/cancel/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bookingId: booking.id }),
    });

    if (res.ok) {
      setCancelled(true);
      router.refresh();
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Something went wrong. Try again.");
      setLoading(false);
    }
  }

  if (cancelled) {
    return (
      <div className="flex items-center gap-2 py-3 px-4 bg-gray-50 border border-gray-200 rounded-xl text-sm text-gray-500">
        <span>✕</span>
        <span>
          Canceled{" "}
          <strong>
            {booking.customers.first_name} {booking.customers.last_name}
          </strong>{" "}
          · {dateStr}
        </span>
      </div>
    );
  }

  if (dispatched) {
    return (
      <div className="flex items-center gap-2 py-3 px-4 bg-green-50 border border-green-200 rounded-xl text-sm text-green-800">
        <span>✓</span>
        <span>
          Dispatched to <strong>{dispatchedName}</strong>
          {dispatchedPay && <span className="block text-xs text-green-700 mt-0.5">Pay texted: {dispatchedPay}</span>}
        </span>
      </div>
    );
  }

  return (
    <div id={`job-${booking.id}`} className="border border-gray-200 rounded-xl p-4 space-y-3 bg-white scroll-mt-4">
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-sm">
        <span className="font-semibold text-gray-900">
          {booking.customers.first_name} {booking.customers.last_name}
        </span>
        <span className="text-gray-400">·</span>
        <span className="text-gray-500">
          {dateStr} · {timeRange}
        </span>
      </div>
      <div className="text-sm text-gray-600">
        {booking.customers.address}
        {aptSuffix}
        <span className="mx-2 text-gray-300">·</span>
        {booking.bedrooms}BR · {booking.service_summary}
        <span className="mx-2 text-gray-300">·</span>
        <span className="font-semibold text-gray-800">${booking.pricing_total}</span>
        <HoldBadge booking={booking} />
        {payShown != null && (
          <>
            <span className="mx-2 text-gray-300">·</span>
            <span
              className="text-xs font-semibold"
              style={{ color: manualPay ? "#085041" : "#1d9e75" }}
              title={manualPay ? booking.cleaner_pay_note ?? "Set by you" : suggestedPay?.note ?? "Pay table"}
            >
              pay ${payShown}
              <span className="font-normal text-gray-400"> {manualPay ? (booking.cleaner_pay_hidden ? "set by you · not on the text" : "set by you") : suggestedPay?.basis === "last" ? "last visit" : "table"}</span>
            </span>
          </>
        )}
        {payByHand && (
          <>
            <span className="mx-2 text-gray-300">·</span>
            <span
              className="text-xs font-semibold"
              style={{ color: "#085041" }}
              title={booking.cleaner_pay_note ?? "No pay line — settled by hand"}
            >
              no pay line
              <span className="font-normal text-gray-400"> by hand</span>
            </span>
          </>
        )}
      </div>
      <NotesLink notes={booking.cleaning_notes} />

      <SourcePicker bookingId={booking.id} source={booking.lead_source} />
      {cleanerStatus && (
        <p className="text-xs">
          {freeNames.length ? (
            <>
              <span className="font-semibold" style={{ color: "#085041" }}>Free {dayShort}:</span>{" "}
              <span className="text-gray-700">{freeNames.join(", ")}</span>
            </>
          ) : (
            <span className="font-semibold text-amber-700">Nobody is free {dayShort} — everyone is booked or off.</span>
          )}
        </p>
      )}
      {payWarnings.length > 0 && (
        <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">
          {payWarnings.join(" ")}
        </p>
      )}
      {editingPay ? (
        <PayEditor
          bookingId={booking.id}
          initialAmount={manualPay ? booking.cleaner_pay ?? null : null}
          initialHidden={booking.cleaner_pay_hidden === true}
          suggested={suggestedPay?.amount ?? null}
          suggestedLabel={suggestedPay?.basis === "last" ? "Last visit" : "Table rate"}
          onDone={(message) => {
            setEditingPay(false);
            setScheduleNotice(message);
            router.refresh();
          }}
          onClose={() => setEditingPay(false)}
        />
      ) : editingSchedule ? (
        <ScheduleEditor
          bookingId={booking.id}
          initialDate={booking.service_date}
          initialRanges={
            Array.isArray(booking.preferred_time_ranges) ? booking.preferred_time_ranges : []
          }
          onDone={() => {
            setEditingSchedule(false);
            setScheduleNotice("Schedule updated.");
            router.refresh();
          }}
          onClose={() => setEditingSchedule(false)}
        />
      ) : editingPrice ? (
        <PriceEditor
          bookingId={booking.id}
          initialTotal={booking.pricing_total}
          onDone={(message) => {
            setEditingPrice(false);
            setScheduleNotice(message);
            router.refresh();
          }}
          onClose={() => setEditingPrice(false)}
        />
      ) : (
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={selectedCleaner}
          onChange={(e) => setSelectedCleaner(e.target.value)}
          className="flex-1 min-w-[160px] rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:outline-none"
        >
          <option value="">— Select cleaner —</option>
          {renderGroups(selectedSecond)}
        </select>
        <select
          value={selectedSecond}
          onChange={(e) => setSelectedSecond(e.target.value)}
          className="flex-1 min-w-[160px] rounded-lg border border-dashed border-gray-300 bg-white px-3 py-2 text-sm text-gray-600 focus:outline-none"
          title="Optional — put a second cleaner on this job"
        >
          <option value="">+ 2nd cleaner (optional)</option>
          {renderGroups(selectedCleaner)}
        </select>
        <button
          onClick={handleDispatch}
          disabled={loading || !selectedCleaner}
          className="h-10 px-5 rounded-lg text-white text-sm font-medium disabled:opacity-50 transition-colors whitespace-nowrap"
          style={{ backgroundColor: "#1d9e75" }}
          onMouseOver={(e) => {
            if (!loading && selectedCleaner) e.currentTarget.style.backgroundColor = "#085041";
          }}
          onMouseOut={(e) => {
            e.currentTarget.style.backgroundColor = "#1d9e75";
          }}
        >
          {loading ? "Sending…" : selectedSecond ? "Assign both & Dispatch" : "Assign & Dispatch"}
        </button>
        <button
          onClick={() => setEditingSchedule(true)}
          disabled={loading}
          className="h-10 px-3 rounded-lg border border-gray-300 bg-white text-xs text-gray-700 hover:border-gray-400 disabled:opacity-50 whitespace-nowrap"
          title="Change the day or time window"
        >
          Edit day / time
        </button>
        <button
          onClick={() => setEditingPrice(true)}
          disabled={loading}
          className="h-10 px-3 rounded-lg border border-gray-300 bg-white text-xs text-gray-700 hover:border-gray-400 disabled:opacity-50 whitespace-nowrap"
          title="Change what the card is charged at Job Complete"
        >
          Edit price
        </button>
        <button
          onClick={() => setEditingPay(true)}
          disabled={loading}
          className="h-10 px-3 rounded-lg border border-gray-300 bg-white text-xs text-gray-700 hover:border-gray-400 disabled:opacity-50 whitespace-nowrap"
          title="Set what the cleaner is paid — overrides the table and goes in the job text"
        >
          Edit pay
        </button>
        <button
          onClick={handleCancel}
          disabled={loading}
          className="h-10 px-3 rounded-lg border border-red-200 bg-white text-xs text-red-600 hover:border-red-400 disabled:opacity-50 whitespace-nowrap"
          title="Cancel this booking (duplicates, tests, customer cancellations)"
        >
          Cancel
        </button>
      </div>
      )}
      {scheduleNotice && <p className="text-xs text-green-700">{scheduleNotice}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
