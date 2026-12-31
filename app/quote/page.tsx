"use client";

import { useEffect, useMemo, useState } from "react";
import { LEAD_SOURCES } from "@/lib/lead-source";
import Link from "next/link";
import { Sparkles, Truck, Boxes, PanelsTopLeft, Refrigerator, FolderKanban, Shirt, ShieldCheck } from "lucide-react";
import { loadStripe } from "@stripe/stripe-js";
import { CardElement, Elements, useElements, useStripe } from "@stripe/react-stripe-js";
import { isReferralCode, isSecondCleanCode, REFERRAL_FRIEND_DISCOUNT, REFERRAL_REFERRER_CREDIT, SECOND_PROMO_CODE } from "@/lib/referral";
import { isSeasonalPromoCode, promoByCode } from "@/lib/promo";
import { looksLikeBrokerCode } from "@/lib/broker-code";

const stripePromise = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  ? loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  : null;

const fieldStyle: React.CSSProperties = {
  width: "100%",
  minWidth: 0,
  boxSizing: "border-box",
  border: "1px solid rgba(0,0,0,.15)",
  borderRadius: 8,
  padding: ".6rem",
  fontSize: "1rem",
  fontFamily: "inherit",
  background: "#fff",
};

const frequencies = ["One-Time", "Weekly", "Bi-Weekly", "Monthly"] as const;

const extrasCatalog = [
  { key: "deepCleaning", label: "Deep Cleaning", price: 75, Icon: Sparkles },
  { key: "moveInOut", label: "Move In/Out", price: 100, Icon: Truck },
  { key: "insideCabinets", label: "Inside Cabinets", price: 55, Icon: Boxes },
  { key: "interiorWindows", label: "Interior Windows", price: 85, Icon: PanelsTopLeft },
  { key: "insideFridge", label: "Inside Fridge", price: 45, Icon: Refrigerator },
  { key: "organization", label: "Organization", price: 70, Icon: FolderKanban },
  { key: "laundry", label: "Laundry", price: 40, Icon: Shirt },
] as const;

type Frequency = typeof frequencies[number];
type ExtraKey = (typeof extrasCatalog)[number]["key"];

const timeRanges = [
  { label: "Morning", sub: "8am – 12pm", start: "08:00", end: "12:00" },
  { label: "Midday", sub: "10am – 2pm", start: "10:00", end: "14:00" },
  { label: "Afternoon", sub: "12pm – 4pm", start: "12:00", end: "16:00" },
  { label: "Evening", sub: "4pm – 7pm", start: "16:00", end: "19:00" },
] as const;

type TimeRangeLabel = typeof timeRanges[number]["label"];

type BookingFormState = {
  frequency: Frequency;
  bedrooms: number;
  bathrooms: number;
  extras: Record<ExtraKey, boolean>;
  serviceDate: string;
  preferredTimeRanges: TimeRangeLabel[];
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  smsReminder: boolean;
  address: string;
  aptNo: string;
  keyAccess: boolean;
  accessNotes: string;
  entryMethod: "" | "home" | "doorman" | "code" | "key" | "other";
  hasPets: "" | "yes" | "no";
  petDetails: string;
  leadSource: string;
  leadSourceOther: string;
  cleaningNotes: string;
  couponCode: string;
  termsAccepted: boolean;
};

const defaultExtras = extrasCatalog.reduce((acc, item) => {
  // First visits default to a deep clean so every new client starts from a
  // proper reset; it is one tap to switch back to a standard clean.
  acc[item.key] = item.key === "deepCleaning";
  return acc;
}, {} as Record<ExtraKey, boolean>);

function basePriceForBedrooms(bedrooms: number) {
  if (bedrooms <= 1) return 175;
  if (bedrooms === 2) return 225;
  if (bedrooms === 3) return 275;
  return 325 + (bedrooms - 4) * 40;
}

function discountRateForFrequency(frequency: Frequency) {
  if (frequency === "Weekly") return 0.2;
  if (frequency === "Bi-Weekly") return 0.15;
  if (frequency === "Monthly") return 0.1;
  return 0;
}

// Flat-price codes: the clean costs exactly this much, whatever the size and
// extras add up to. A code never raises the price — if the quote is already
// under the flat amount, it discounts nothing.
const FLAT_PRICE_COUPONS: Record<string, number> = {
  MINT125: 125,
  MINT150: 150,
  MINT200: 200,
  MINT225: 225,
  MINT250: 250,
  MINT350: 350,
  // Free clean — total drops to $0 for the first visit. The card is still
  // saved at booking (nothing is charged), and recurring visits after the
  // first are priced normally. Server-side it's first-clean-only.
  MINTFREE: 0,
  // Make-good code for one customer after the 2026-09-14 clean. Server-side
  // it's locked to their email and to a single use.
  LIAMFREE: 0,
  // Make-good after the 2026-10-28 lockout: Mounika's next clean is free
  // (owner 2026-10-28). Locked to her email, one use, server-side.
  MOUNIKAFREE: 0,
};

// Quoted-total codes: a price the owner agreed with one customer by phone or
// email. Unlike a flat code this sets the booking to EXACTLY this amount,
// whatever the form adds up to (it can raise the price as well as lower it),
// so the customer is charged the number they were quoted. Server-side each
// one is locked to that customer's email and burns after one booking.
const QUOTED_TOTAL_COUPONS: Record<string, number> = {
  RAVIRESET: 450, // Ravi Bhandari, 2BR/2BA deep clean + fridge + windows + closets, quoted 2026-10-26
};

function couponDiscount(couponCode: string, subtotalAfterFrequency: number, standardPortion: number = subtotalAfterFrequency) {
  const normalized = couponCode.trim().toUpperCase();
  // SECOND: the first clean is full price; the reward is the free second clean
  // (texted as a personal FREE code when this one completes).
  if (normalized === SECOND_PROMO_CODE) return 0;
  // FREExxxxxx: the second clean itself. The standard clean (base + bathrooms)
  // is free; extras stay full price. Server verifies eligibility.
  if (isSecondCleanCode(normalized)) return Math.min(standardPortion, subtotalAfterFrequency);
  const flat = FLAT_PRICE_COUPONS[normalized];
  if (flat !== undefined) return Math.max(0, subtotalAfterFrequency - flat);
  // Friend codes (MINT + 6 hex, minted per customer): $50 off a first clean.
  // The server confirms the code belongs to a real customer and that the
  // booker is new; here we only show the discount.
  if (isReferralCode(normalized)) return Math.min(REFERRAL_FRIEND_DISCOUNT, subtotalAfterFrequency);
  // Channel codes for Alexia's Facebook / LinkedIn posts (first clean only, server-enforced).
  if (normalized === "FB25" || normalized === "LI25") return 25;
  // Seasonal promos (FALL50, INLAWS…): flat amount off a first clean inside the
  // promo window; dates and amounts live in src/lib/promo.ts (server-enforced).
  const seasonal = promoByCode(normalized);
  if (seasonal) return Math.min(seasonal.amount, subtotalAfterFrequency);
  if (normalized === "MINT20") return Math.round(subtotalAfterFrequency * 0.2);
  if (normalized === "MINT25") return 25;
  if (normalized === "WELCOME15") return 15;
  return 0;
}

function parseBedroomsFromStoredSize(storedSize: string) {
  const normalized = storedSize.toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("studio") || normalized.includes("1br") || normalized.includes("1 bedroom")) return 1;
  if (normalized.includes("2 bedroom") || normalized.includes("2br")) return 2;
  if (normalized.includes("3 bedroom") || normalized.includes("3br")) return 3;
  if (normalized.includes("4+")) return 4;
  return null;
}

function parseHourlySelection(storedService: string) {
  const match = storedService.match(/Hourly clean \((\d+)h, (\d+) cleaner/);
  if (!match) return null;
  return {
    hours: Number(match[1]),
    cleaners: Number(match[2]),
  };
}

// Earliest date bookable online, in New York time: tomorrow, or the day after
// once it's 5pm — an evening booking for the next morning leaves no time to
// confirm an arrival time and line up a cleaner. Mirrors the submit API.
const NEXT_DAY_CUTOFF_HOUR = 17;
function getMinServiceDate() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const n = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  const daysOut = n("hour") >= NEXT_DAY_CUTOFF_HOUR ? 2 : 1;
  return new Date(Date.UTC(n("year"), n("month") - 1, n("day") + daysOut)).toISOString().slice(0, 10);
}

const ENTRY_OPTIONS: Array<{ value: "home" | "doorman" | "code" | "key" | "other"; label: string }> = [
  { value: "home", label: "I'll be home to let them in" },
  { value: "doorman", label: "Doorman or front desk" },
  { value: "code", label: "Door code or lockbox" },
  { value: "key", label: "Key left for the cleaner" },
  { value: "other", label: "Something else" },
];
const ENTRY_NEEDS_DETAILS = ["code", "key", "other"];
const ENTRY_DETAILS_PLACEHOLDER: Record<string, string> = {
  home: "Buzzer number or anything else that helps (optional)",
  doorman: "Name to give the desk, or anything else that helps (optional)",
  code: "The code or lockbox location, and how to get from the street to your door",
  key: "Where the key will be, and how to get from the street to your door",
  other: "Tell us step by step how the cleaner gets from the street to your door",
};

function isDateAtLeastMin(serviceDate: string, minDate: string) {
  return Boolean(serviceDate) && serviceDate >= minDate;
}

type PaymentCardFieldProps = {
  onCardChange: (complete: boolean, errorMessage: string) => void;
  cardError: string;
};

function PaymentCardField({ onCardChange, cardError }: PaymentCardFieldProps) {
  return (
    <div>
      <div style={{ border: `1px solid ${cardError ? "#b42318" : "rgba(15,15,15,0.15)"}`, borderRadius: 8, padding: "0.9rem", background: "#fff" }}>
        <CardElement
          options={{
            style: {
              base: {
                fontSize: "16px",
                color: "#0F0F0F",
                fontFamily: "DM Sans, sans-serif",
                "::placeholder": { color: "#888" },
              },
            },
          }}
          onChange={(e) => onCardChange(e.complete, e.error?.message || "")}
        />
      </div>
      {cardError ? (
        <p style={{ color: "#b42318", marginTop: ".45rem", fontSize: ".82rem" }}>{cardError}</p>
      ) : null}
    </div>
  );
}

type QuoteFormProps = {
  stripeReady: boolean;
  stripe: ReturnType<typeof useStripe>;
  elements: ReturnType<typeof useElements>;
};

function QuoteForm({ stripeReady, stripe, elements }: QuoteFormProps) {

  const [form, setForm] = useState<BookingFormState>({
    frequency: "Bi-Weekly",
    bedrooms: 1,
    bathrooms: 1,
    extras: defaultExtras,
    serviceDate: "",
    preferredTimeRanges: [],
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    smsReminder: true,
    address: "",
    aptNo: "",
    keyAccess: false,
    accessNotes: "",
    entryMethod: "",
    hasPets: "",
    petDetails: "",
    leadSource: "",
    leadSourceOther: "",
    cleaningNotes: "",
    couponCode: "",
    termsAccepted: false,
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [cardComplete, setCardComplete] = useState(false);
  const [cardError, setCardError] = useState("");
  const [cardAttempts, setCardAttempts] = useState(0);
  const [sourceSelection, setSourceSelection] = useState("");
  const [hourlySelection, setHourlySelection] = useState<{ hours: number; cleaners: number } | null>(null);
  const [referralBanner, setReferralBanner] = useState("");
  // Broker referral (2026-10-30): /quote/?code=OSUR. No discount, only
  // attribution; the code never goes in the coupon box so a promo can still
  // be used on top. Remembered for 30 days in case they leave and come back.
  const [broker, setBroker] = useState<{ code: string; name: string } | null>(null);
  const minServiceDate = useMemo(() => getMinServiceDate(), []);

  useEffect(() => {
    const fullName = localStorage.getItem("mm_name") || "";
    const [firstName, ...rest] = fullName.trim().split(" ");
    const lastName = rest.join(" ");
    const email = localStorage.getItem("mm_email") || "";
    const phone = localStorage.getItem("mm_phone") || "";
    const address = localStorage.getItem("mm_address") || "";
    const storedSize = localStorage.getItem("mm_size") || "";
    const storedService = localStorage.getItem("mm_service") || "";
    const parsedBedrooms = parseBedroomsFromStoredSize(storedSize);
    const parsedHourly = parseHourlySelection(storedService);
    // Frequency chosen on the home-page price card — keep the price they saw.
    const storedFrequency = localStorage.getItem("mm_frequency") || "";
    const parsedFrequency = (frequencies as readonly string[]).includes(storedFrequency) ? (storedFrequency as Frequency) : null;

    setSourceSelection(parsedHourly ? storedService : storedSize);
    setHourlySelection(parsedHourly);

    // A friend's referral link lands here as /quote/?code=MINTxxxxxx.
    let urlCode = (new URLSearchParams(window.location.search).get("code") || "").trim().toUpperCase();
    if (urlCode && (isReferralCode(urlCode) || isSecondCleanCode(urlCode) || isSeasonalPromoCode(urlCode) || urlCode === SECOND_PROMO_CODE)) setReferralBanner(urlCode);

    // A broker's link lands here as /quote/?code=OSUR. Ask the server whether
    // the code is a partner's: if so, log the click once per browser session,
    // show "Referred by …", and keep the coupon box free.
    const BROKER_KEY = "mm_broker";
    const knownCoupon =
      !urlCode || isReferralCode(urlCode) || isSecondCleanCode(urlCode) || isSeasonalPromoCode(urlCode) || urlCode === SECOND_PROMO_CODE || couponDiscount(urlCode, 1000) > 0 || QUOTED_TOTAL_COUPONS[urlCode] !== undefined;
    const brokerCandidate = !knownCoupon && looksLikeBrokerCode(urlCode) ? urlCode : "";
    if (brokerCandidate) {
      // One click per browser session: the flag is set before the request so
      // React's dev double-mount (and a fast reload) can't log it twice.
      const sessionKey = `mm_broker_click_${brokerCandidate}`;
      const alreadyLogged = sessionStorage.getItem(sessionKey) === "1";
      sessionStorage.setItem(sessionKey, "1");
      fetch("/api/partners/click/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: brokerCandidate, referrer: document.referrer || null, log: !alreadyLogged }),
      })
        .then((r) => r.json())
        .then((j) => {
          if (!j?.partner) {
            sessionStorage.removeItem(sessionKey);
            return;
          }
          setBroker(j.partner);
          try {
            localStorage.setItem(BROKER_KEY, JSON.stringify({ ...j.partner, at: Date.now() }));
          } catch {
            /* ignore */
          }
        })
        .catch(() => {});
      // Not a coupon: keep it out of the coupon box.
      urlCode = "";
    } else {
      try {
        const saved = JSON.parse(localStorage.getItem(BROKER_KEY) || "null") as { code: string; name: string; at: number } | null;
        if (saved?.code && Date.now() - saved.at < 30 * 86400000) setBroker({ code: saved.code, name: saved.name });
      } catch {
        /* ignore */
      }
    }

    setForm((prev) => ({
      ...prev,
      firstName: prev.firstName || firstName || "",
      lastName: prev.lastName || lastName || "",
      email: prev.email || email,
      phone: prev.phone || phone,
      address: prev.address || address,
      bedrooms: parsedBedrooms ?? prev.bedrooms,
      frequency: parsedFrequency ?? prev.frequency,
      couponCode: prev.couponCode || urlCode,
      extras: {
        ...prev.extras,
        deepCleaning: storedService ? storedService.includes("Deep clean") : prev.extras.deepCleaning,
        moveInOut: storedService.includes("Move-in") || storedService.includes("Move In/Out"),
      },
      // Notes are shown to the cleaner on their portal — strip the "(+$75)"
      // price tag from the home-page label so job pricing never reaches them.
      cleaningNotes:
        prev.cleaningNotes ||
        (storedService || storedSize
          ? `Home page selection: ${(storedService || storedSize).replace(/\s*\(\+?\$[\d,.]+\)/g, "")}`
          : ""),
    }));

    // GTM — fires Meta Pixel InitiateCheckout + Google Ads begin_checkout
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dl = (window as any);
    dl.dataLayer = dl.dataLayer || [];
    dl.dataLayer.push({
      event: "BookingStarted",
      apartment_size: storedSize || undefined,
      service_type: storedService || undefined,
    });
  }, []);

  const pricing = useMemo(() => {
    const base = hourlySelection
      ? hourlySelection.hours * hourlySelection.cleaners * 65
      : basePriceForBedrooms(form.bedrooms);
    const bathsAdd = hourlySelection ? 0 : Math.max(0, form.bathrooms - 1) * 25;
    const extrasTotal = extrasCatalog.reduce((sum, item) => sum + (form.extras[item.key] ? item.price : 0), 0);
    const subtotal = Math.max(0, base + bathsAdd + extrasTotal);
    const frequencyDiscount = Math.round(subtotal * discountRateForFrequency(form.frequency));
    const quotedTotal = hourlySelection ? undefined : QUOTED_TOTAL_COUPONS[form.couponCode.trim().toUpperCase()];
    // A quoted-total code pins the price: the "coupon" is whatever gap closes
    // the subtotal to the quoted number, negative if the form came in under it.
    const coupon = quotedTotal !== undefined ? subtotal - quotedTotal : couponDiscount(form.couponCode, subtotal, hourlySelection ? 0 : base + bathsAdd);
    // Deep-clean starter: start a weekly or bi-weekly plan and the +$75 deep
    // clean on the first visit is free. Recurring visits after that are
    // standard cleans at the recurring rate, so the extra never carries over.
    const deepIntro =
      quotedTotal === undefined && !hourlySelection && form.extras.deepCleaning && (form.frequency === "Weekly" || form.frequency === "Bi-Weekly")
        ? Math.min(75, Math.max(0, subtotal - coupon))
        : 0;
    const total = Math.max(0, subtotal - coupon - deepIntro);
    // Visits after the first are standard cleans, so the starter deep clean
    // never rolls into the recurring price.
    const recurringSubtotal = deepIntro ? Math.max(0, subtotal - 75) : subtotal;
    const nextCleanTotal = Math.max(0, recurringSubtotal - Math.round(recurringSubtotal * discountRateForFrequency(form.frequency)));

    return {
      base,
      bathsAdd,
      extrasTotal,
      subtotal,
      frequencyDiscount,
      coupon,
      deepIntro,
      total,
      nextCleanTotal,
    };
  }, [form, hourlySelection]);

  const selectedExtras = extrasCatalog.filter((item) => form.extras[item.key]);

  const setField = <K extends keyof BookingFormState>(key: K, value: BookingFormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const submitBooking = async (skipCard: boolean) => {
    setError("");

    if (!form.termsAccepted) {
      setError("Please accept the terms before saving your booking.");
      return;
    }

    if (!form.serviceDate || !form.firstName || !form.lastName || !form.email || !form.phone || !form.address) {
      setError("Please complete all required fields under Your schedule and details.");
      return;
    }

    if (!form.hasPets) {
      setError("Please tell us whether there are any pets in the home.");
      return;
    }

    if (form.hasPets === "yes" && !form.petDetails.trim()) {
      setError("Please tell us what pets you have (for example: 1 dog, 2 cats).");
      return;
    }

    if (!form.entryMethod) {
      setError("Please tell us how your cleaner will get in.");
      return;
    }

    if (ENTRY_NEEDS_DETAILS.includes(form.entryMethod) && !form.accessNotes.trim()) {
      setError("Please add the entry details your cleaner will need (code, key location, or steps to get in).");
      return;
    }

    if (!form.leadSource) {
      setError("Please tell us how you heard about us.");
      return;
    }

    if (!isDateAtLeastMin(form.serviceDate, minServiceDate)) {
      setError("That date isn't open online. Next-day booking closes at 5pm; please pick a later date, or call or text (914) 863-7902.");
      return;
    }

    // Attempt card capture only when the Stripe form is usable and the customer
    // isn't using the no-card fallback. If Stripe.js failed to load entirely
    // (ad blockers, some in-app browsers), the booking still goes through — the
    // server texts the customer a secure card setup link instead.
    const canUseCard = stripeReady && !skipCard && Boolean(stripe && elements);

    if (canUseCard && !cardComplete) {
      setCardError("Please finish entering your card details — number, expiry, CVC, and ZIP.");
      setCardAttempts((a) => a + 1);
      return;
    }

    setSubmitting(true);
    try {
      let stripePaymentMethodId: string | undefined;
      let stripeCustomerId: string | undefined;

      if (canUseCard) {
        try {
          const intentRes = await fetch("/api/bookings/create-setup-intent", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: form.email, fullName: `${form.firstName} ${form.lastName}` }),
          });

          if (!intentRes.ok) {
            throw new Error("Unable to initialize card setup.");
          }

          const intentData = await intentRes.json();
          const card = elements!.getElement(CardElement);
          if (!card) throw new Error("Card input is missing.");

          const result = await stripe!.confirmCardSetup(intentData.clientSecret, {
            payment_method: {
              card,
              billing_details: {
                name: `${form.firstName} ${form.lastName}`,
                email: form.email,
                phone: form.phone,
                address: {
                  line1: form.address,
                  line2: form.aptNo || undefined,
                },
              },
            },
          });

          if (result.error) {
            throw new Error(result.error.message || "Card setup failed.");
          }

          stripePaymentMethodId = result.setupIntent?.payment_method as string | undefined;
          stripeCustomerId = intentData.stripeCustomerId as string | undefined;
        } catch (cardErr: any) {
          // Card failure must not silently eat the booking — surface the exact
          // reason and unlock the "reserve without card" fallback.
          setCardAttempts((a) => a + 1);
          setCardError(cardErr?.message || "Card setup failed. Please check your card details and try again.");
          setSubmitting(false);
          return;
        }
      }

      const submitRes = await fetch("/api/bookings/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          selectedExtras: selectedExtras.map((x) => ({ label: x.label, price: x.price })),
          pricing,
          serviceSummary: hourlySelection
            ? `Hourly clean (${hourlySelection.hours}h, ${hourlySelection.cleaners} cleaner${hourlySelection.cleaners === 1 ? "" : "s"})`
            : `${form.bedrooms} BR / ${form.bathrooms} BA`,
          stripePaymentMethodId,
          stripeCustomerId,
          cardChargeTiming: "AFTER appointment",
          brokerCode: broker?.code ?? "",
        }),
      });

      const submitData = await submitRes.json().catch(() => ({}));
      if (submitRes.status === 402 && submitData.cardDeclined) {
        // The hold was declined: the card is the problem, so keep the card
        // form front and center and don't offer the no-card fallback.
        setCardError(submitData.error || "Your card was declined. Please try a different card.");
        setSubmitting(false);
        return;
      }
      if (!submitRes.ok) {
        throw new Error(submitData.error || "Booking submission failed. Please try again or text us at (914) 863-7902 — do not re-enter your card.");
      }

      localStorage.setItem("mm_name", `${form.firstName} ${form.lastName}`.trim());
      localStorage.setItem("mm_email", form.email);
      localStorage.setItem("mm_phone", form.phone);
      localStorage.setItem("mm_address", `${form.address}${form.aptNo ? `, Apt ${form.aptNo}` : ""}`);
      localStorage.setItem("mm_size", hourlySelection ? "Hourly booking" : `${form.bedrooms} BR / ${form.bathrooms} BA`);
      localStorage.setItem("mm_service", hourlySelection ? `Hourly clean (${hourlySelection.hours}h, ${hourlySelection.cleaners} cleaner${hourlySelection.cleaners === 1 ? "" : "s"})` : `${form.frequency} cleaning`);

      window.location.href = "/thank-you";
    } catch (err: any) {
      setError(err?.message || "Something went wrong while saving your booking.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitBooking(false);
  };

  return (
    <main className="quote-main" style={{ background: "var(--soft)", minHeight: "100vh", fontFamily: "DM Sans, sans-serif" }}>
      <section style={{ maxWidth: 1280, margin: "0 auto", padding: "2.25rem 1rem 4rem" }}>
        <p style={{ color: "var(--mint)", letterSpacing: "0.12em", textTransform: "uppercase", fontSize: "0.72rem", marginBottom: "0.65rem" }}>
          Book online · about two minutes
        </p>
        <h1 style={{ color: "var(--dark)", fontFamily: "DM Serif Display, serif", fontWeight: 400, fontSize: "clamp(2rem,4vw,3rem)", margin: "0 0 0.55rem" }}>
          Complete your booking.
        </h1>
        <p style={{ color: "var(--gray)", marginBottom: "1rem", fontWeight: 300 }}>
          Exact price before you enter a card. Charged only after the clean.
        </p>
        <div style={{ display: "grid", gap: ".6rem", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", marginBottom: "1.5rem" }}>
          <div style={{ background: "var(--mint-light)", border: "1px solid rgba(29,158,117,.2)", borderRadius: 12, padding: ".8rem .95rem", fontSize: ".86rem", lineHeight: 1.55, color: "#2b3b35" }}>
            <strong style={{ color: "var(--mint-dark)", display: "block", marginBottom: ".15rem" }}>Free re-clean guarantee</strong>
            Spot something we missed? Tell us within 48 hours and we send a cleaner back at no charge. No forms, no arguing.
          </div>
          <div style={{ background: "var(--mint-light)", border: "1px solid rgba(29,158,117,.2)", borderRadius: 12, padding: ".8rem .95rem", fontSize: ".86rem", lineHeight: 1.55, color: "#2b3b35" }}>
            <strong style={{ color: "var(--mint-dark)", display: "block", marginBottom: ".15rem" }}>Same cleaner every time</strong>
            Go recurring and the person who learned your apartment is the one who comes back. Not a new stranger each visit.
          </div>
        </div>

        <div style={{ display: "grid", gap: "1rem", alignItems: "start", gridTemplateColumns: "minmax(0,1fr)" }} className="lg:grid-cols-[1.2fr,0.8fr]">
          <form onSubmit={handleSubmit} style={{ background: "#fff", border: "1px solid rgba(0,0,0,.08)", borderRadius: 14, padding: "1rem" }}>
            <div style={{ borderBottom: "1px solid rgba(0,0,0,.08)", paddingBottom: "1rem", marginBottom: "1rem" }}>
              <h2 style={{ fontSize: "1.15rem", marginBottom: ".85rem" }}>Your apartment</h2>

              <div style={{ display: "grid", gap: ".6rem", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }} className="md:grid-cols-4">
                {frequencies.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setField("frequency", f)}
                    style={{
                      borderRadius: 8,
                      padding: ".55rem .7rem",
                      border: "1px solid rgba(0,0,0,.15)",
                      background: form.frequency === f ? "var(--mint)" : "#fff",
                      color: form.frequency === f ? "#fff" : "#0F0F0F",
                      fontSize: ".84rem",
                    }}
                  >
                    {f}
                    {f === "Bi-Weekly" ? (
                      <span style={{ display: "block", fontSize: ".62rem", letterSpacing: ".08em", textTransform: "uppercase", marginTop: ".15rem", opacity: 0.85 }}>Most popular</span>
                    ) : null}
                  </button>
                ))}
              </div>

              <p style={{ marginTop: ".75rem", fontSize: ".78rem", color: "#666", lineHeight: 1.5 }}>
                {form.frequency === "One-Time"
                  ? "A single visit at the flat rate. Prefer the same cleaner on a schedule? Bi-Weekly saves 15% on every visit after the first."
                  : `Visit one is at the flat rate. From visit two, ${form.frequency === "Weekly" ? "20%" : form.frequency === "Bi-Weekly" ? "15%" : "10%"} off every clean, same cleaner, no contract. Prefer a single visit? Choose One-Time.`}
              </p>
              <p style={{ marginTop: ".5rem", fontSize: ".78rem", color: "#666", lineHeight: 1.5 }}>
                Need shorter visits two to five times a week (beds, laundry, dishes, tidying)? That is quoted per home rather than booked here:{" "}
                <Link href="/housekeeping" style={{ color: "var(--mint-dark)", fontWeight: 500 }}>request a housekeeping quote</Link>.
              </p>


              {sourceSelection ? (
                <div style={{ marginTop: ".9rem", border: "1px solid rgba(29,158,117,.18)", background: "var(--mint-light)", color: "var(--mint-dark)", borderRadius: 10, padding: ".75rem .9rem", fontSize: ".84rem" }}>
                  Carrying over from home page: {sourceSelection}
                  {hourlySelection ? <div style={{ marginTop: ".35rem" }}>Hourly selection from the home page is setting the current quoted price here.</div> : null}
                </div>
              ) : null}

              {hourlySelection ? (
                <div style={{ marginTop: "1rem", border: "1px solid rgba(0,0,0,.08)", borderRadius: 10, padding: ".8rem .9rem", background: "#fafafa", fontSize: ".85rem", color: "#444" }}>
                  Hourly booking selected: {hourlySelection.hours} hours with {hourlySelection.cleaners} cleaner{hourlySelection.cleaners === 1 ? "" : "s"}.
                </div>
              ) : (
                <div style={{ marginTop: "1rem", display: "grid", gap: ".75rem", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }} className="md:grid-cols-2">
                  <label style={{ display: "grid", gap: ".3rem" }}>
                    <span style={{ fontSize: ".75rem", color: "#666" }}>Bedrooms</span>
                    <select value={form.bedrooms} onChange={(e) => setField("bedrooms", Number(e.target.value))} style={fieldStyle}>
                      <option value={1}>1</option>
                      <option value={2}>2</option>
                      <option value={3}>3</option>
                      <option value={4}>4</option>
                      <option value={5}>5+</option>
                    </select>
                  </label>
                  <label style={{ display: "grid", gap: ".3rem" }}>
                    <span style={{ fontSize: ".75rem", color: "#666" }}>Bathrooms</span>
                    <select value={form.bathrooms} onChange={(e) => setField("bathrooms", Number(e.target.value))} style={fieldStyle}>
                      <option value={1}>1</option>
                      <option value={2}>2</option>
                      <option value={3}>3</option>
                      <option value={4}>4+</option>
                    </select>
                  </label>
                </div>
              )}

              <div style={{ marginTop: "1rem" }}>
                <p style={{ fontSize: ".8rem", color: "#666", marginBottom: ".5rem" }}>
                  Extras · <Link href="/#checklist" style={{ color: "var(--mint-dark)" }}>see what each clean includes</Link>
                </p>
                <div style={{ display: "grid", gap: ".6rem", gridTemplateColumns: "repeat(2,minmax(0,1fr))" }} className="md:grid-cols-3">
                  {extrasCatalog.map((extra) => (
                    <button
                      key={extra.key}
                      type="button"
                      onClick={() => setForm((prev) => ({ ...prev, extras: { ...prev.extras, [extra.key]: !prev.extras[extra.key] } }))}
                      style={{
                        border: "1px solid rgba(0,0,0,.15)",
                        borderRadius: 10,
                        padding: ".6rem",
                        display: "flex",
                        alignItems: "center",
                        gap: ".55rem",
                        background: form.extras[extra.key] ? "var(--mint-light)" : "#fff",
                        fontSize: ".79rem",
                        textAlign: "left",
                      }}
                    >
                      <extra.Icon size={16} color="#1D9E75" />
                      <span style={{ lineHeight: 1.2 }}>{extra.label}</span>
                    </button>
                  ))}
                </div>
                {!hourlySelection && (
                  <p style={{ marginTop: ".75rem", fontSize: ".78rem", lineHeight: 1.5, color: pricing.deepIntro ? "var(--mint-dark)" : "#666", background: "var(--mint-light)", borderRadius: 8, padding: ".55rem .75rem" }}>
                    {pricing.deepIntro
                      ? "First deep clean is on us: the +$75 comes off this visit. From visit two, standard cleans at your recurring rate."
                      : form.frequency === "Weekly" || form.frequency === "Bi-Weekly"
                        ? "Add Deep Cleaning and it's free on this first visit — start your plan from a proper reset."
                        : form.extras.deepCleaning
                          ? "First visits are deep cleans (+$75) so we start from a proper reset: inside the oven, behind and under what moves, every surface. Prefer a standard clean? Untick Deep Cleaning."
                          : "Start weekly or bi-weekly and the deep clean on your first visit (+$75) is free."}
                  </p>
                )}
              </div>
            </div>

            <div style={{ borderBottom: "1px solid rgba(0,0,0,.08)", paddingBottom: "1rem", marginBottom: "1rem" }}>
              <h2 style={{ fontSize: "1.15rem", marginBottom: ".85rem" }}>Your schedule and details</h2>

              <label style={{ display: "grid", gap: ".3rem", marginBottom: ".75rem" }}>
                <span style={{ fontSize: ".75rem", color: "#666" }}>Date</span>
                <input type="date" min={minServiceDate} required value={form.serviceDate} onChange={(e) => setField("serviceDate", e.target.value)} style={fieldStyle} />
              </label>
              <p style={{ marginTop: "-.35rem", marginBottom: ".75rem", fontSize: ".76rem", color: "#666" }}>
                Next-day is the earliest you can book online, and next-day booking closes at 5pm. Need it sooner? Please call or text <a href="tel:+19148637902" style={{ color: "var(--mint-dark)", fontWeight: 500 }}>(914) 863-7902</a> and we'll check availability.
              </p>

              <div style={{ marginBottom: ".75rem" }}>
                <p style={{ fontSize: ".75rem", color: "#666", marginBottom: ".4rem" }}>Preferred Time Window <span style={{ color: "#aaa" }}>(select all that work)</span></p>
                <div style={{ display: "grid", gap: ".5rem", gridTemplateColumns: "repeat(2,minmax(0,1fr))" }} className="md:grid-cols-4">
                  {timeRanges.map((tr) => {
                    const selected = form.preferredTimeRanges.includes(tr.label);
                    return (
                      <button
                        key={tr.label}
                        type="button"
                        onClick={() => setField("preferredTimeRanges", selected
                          ? form.preferredTimeRanges.filter((t) => t !== tr.label)
                          : [...form.preferredTimeRanges, tr.label]
                        )}
                        style={{
                          borderRadius: 8,
                          padding: ".5rem .6rem",
                          border: `1px solid ${selected ? "var(--mint)" : "rgba(0,0,0,.15)"}`,
                          background: selected ? "var(--mint)" : "#fff",
                          color: selected ? "#fff" : "#0F0F0F",
                          fontSize: ".8rem",
                          textAlign: "center",
                          lineHeight: 1.3,
                        }}
                      >
                        <div style={{ fontWeight: 600 }}>{tr.label}</div>
                        <div style={{ fontSize: ".72rem", opacity: 0.85 }}>{tr.sub}</div>
                      </button>
                    );
                  })}
                </div>
                <p style={{ fontSize: ".72rem", color: "#888", marginTop: ".35rem" }}>We'll confirm your time window via email.</p>
              </div>

              <div style={{ display: "grid", gap: ".75rem", gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>First Name</span>
                  <input required value={form.firstName} onChange={(e) => setField("firstName", e.target.value)} style={fieldStyle} />
                </label>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>Last Name</span>
                  <input required value={form.lastName} onChange={(e) => setField("lastName", e.target.value)} style={fieldStyle} />
                </label>
              </div>

              <div style={{ marginTop: ".75rem", display: "grid", gap: ".75rem", gridTemplateColumns: "repeat(2,minmax(0,1fr))" }}>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>Email</span>
                  <input required type="email" value={form.email} onChange={(e) => setField("email", e.target.value)} style={fieldStyle} />
                </label>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>Phone</span>
                  <input required type="tel" value={form.phone} onChange={(e) => setField("phone", e.target.value)} style={fieldStyle} />
                </label>
              </div>

              <label style={{ marginTop: ".85rem", display: "flex", alignItems: "center", gap: ".5rem", fontSize: ".88rem" }}>
                <input type="checkbox" checked={form.smsReminder} onChange={(e) => setField("smsReminder", e.target.checked)} />
                SMS reminder
              </label>

              <div style={{ marginTop: ".75rem", display: "grid", gap: ".75rem", gridTemplateColumns: "2fr 1fr" }}>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>Address</span>
                  <input required value={form.address} onChange={(e) => setField("address", e.target.value)} style={fieldStyle} />
                </label>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>Apt No</span>
                  <input value={form.aptNo} onChange={(e) => setField("aptNo", e.target.value)} style={fieldStyle} />
                </label>
              </div>

              <fieldset style={{ marginTop: ".85rem", border: "none", padding: 0 }}>
                <legend style={{ fontSize: ".88rem", fontWeight: 600, marginBottom: ".4rem" }}>How will your cleaner get in? <span style={{ color: "#c0392b" }}>*</span></legend>
                <div style={{ display: "grid", gap: ".4rem", fontSize: ".88rem" }}>
                  {ENTRY_OPTIONS.map((opt, i) => (
                    <label key={opt.value} style={{ display: "flex", alignItems: "center", gap: ".4rem" }}>
                      <input type="radio" name="entryMethod" required={i === 0} checked={form.entryMethod === opt.value} onChange={() => { setField("entryMethod", opt.value); setField("keyAccess", opt.value === "key"); }} />
                      {opt.label}
                    </label>
                  ))}
                </div>
                {form.entryMethod && (
                  <label style={{ marginTop: ".6rem", display: "grid", gap: ".3rem" }}>
                    <span style={{ fontSize: ".75rem", color: "#666" }}>Entry details{ENTRY_NEEDS_DETAILS.includes(form.entryMethod) ? <span style={{ color: "#c0392b" }}> *</span> : " (optional)"}</span>
                    <textarea required={ENTRY_NEEDS_DETAILS.includes(form.entryMethod)} placeholder={ENTRY_DETAILS_PLACEHOLDER[form.entryMethod]} value={form.accessNotes} onChange={(e) => setField("accessNotes", e.target.value)} rows={3} style={fieldStyle} />
                  </label>
                )}
              </fieldset>

              <fieldset style={{ marginTop: ".85rem", border: "none", padding: 0 }}>
                <legend style={{ fontSize: ".88rem", fontWeight: 600, marginBottom: ".4rem" }}>Any pets in the home? <span style={{ color: "#c0392b" }}>*</span></legend>
                <div style={{ display: "flex", gap: "1.25rem", fontSize: ".88rem" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: ".4rem" }}>
                    <input type="radio" name="hasPets" required checked={form.hasPets === "yes"} onChange={() => setField("hasPets", "yes")} />
                    Yes
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: ".4rem" }}>
                    <input type="radio" name="hasPets" checked={form.hasPets === "no"} onChange={() => { setField("hasPets", "no"); setField("petDetails", ""); }} />
                    No pets
                  </label>
                </div>
                {form.hasPets === "yes" && (
                  <label style={{ marginTop: ".6rem", display: "grid", gap: ".3rem" }}>
                    <span style={{ fontSize: ".75rem", color: "#666" }}>What pets, and will they be loose or put away?</span>
                    <input required placeholder="e.g. 1 friendly dog, 1 cat (stays in bedroom)" value={form.petDetails} onChange={(e) => setField("petDetails", e.target.value)} style={fieldStyle} />
                  </label>
                )}
              </fieldset>

              <div style={{ marginTop: ".85rem", display: "grid", gap: ".6rem" }}>
                <label style={{ display: "grid", gap: ".4rem" }}>
                  <span style={{ fontSize: ".88rem", fontWeight: 600 }}>How did you hear about us? <span style={{ color: "#c0392b" }}>*</span></span>
                  <select required value={form.leadSource} onChange={(e) => { setField("leadSource", e.target.value); if (e.target.value !== "other") setField("leadSourceOther", ""); }} style={{ ...fieldStyle, color: form.leadSource ? undefined : "#888" }}>
                    <option value="" disabled>Choose one</option>
                    {LEAD_SOURCES.map((s) => (
                      <option key={s.key} value={s.key} style={{ color: "#111" }}>{s.label}</option>
                    ))}
                  </select>
                </label>
                {form.leadSource === "other" && (
                  <label style={{ display: "grid", gap: ".3rem" }}>
                    <span style={{ fontSize: ".75rem", color: "#666" }}>Where was that? (optional)</span>
                    <input maxLength={120} placeholder="e.g. a flyer in my lobby" value={form.leadSourceOther} onChange={(e) => setField("leadSourceOther", e.target.value)} style={fieldStyle} />
                  </label>
                )}
              </div>

              <div style={{ marginTop: ".75rem", display: "grid", gap: ".75rem" }}>
                <label style={{ display: "grid", gap: ".3rem" }}>
                  <span style={{ fontSize: ".75rem", color: "#666" }}>Cleaning Notes</span>
                  <textarea placeholder="Any additional details or requests for the cleaning" value={form.cleaningNotes} onChange={(e) => setField("cleaningNotes", e.target.value)} rows={3} style={fieldStyle} />
                </label>
              </div>
            </div>

            <div>
              <h2 style={{ fontSize: "1.15rem", marginBottom: ".85rem" }}>Your card, charged after the clean</h2>

              {broker ? (
                <div style={{ marginBottom: ".75rem", border: "1px solid rgba(29,158,117,.25)", background: "var(--mint-light)", color: "var(--mint-dark)", borderRadius: 10, padding: ".8rem .9rem", fontSize: ".85rem", display: "flex", gap: ".6rem", alignItems: "center" }}>
                  <span aria-hidden="true" style={{ display: "inline-flex", width: 22, height: 22, borderRadius: 999, background: "var(--mint)", color: "#fff", alignItems: "center", justifyContent: "center", fontSize: ".8rem", flexShrink: 0 }}>✓</span>
                  <span>
                    <strong>Referred by {broker.name}.</strong> Thanks for coming through them. No code needed, just book as usual below.
                  </span>
                </div>
              ) : null}
              {referralBanner ? (
                <div style={{ marginBottom: ".75rem", border: "1px solid rgba(29,158,117,.25)", background: "var(--mint-light)", color: "var(--mint-dark)", borderRadius: 10, padding: ".8rem .9rem", fontSize: ".85rem" }}>
                  {referralBanner === "FALL50"
                    ? "Fall promo applied: $50 off your first clean with code FALL50. Book by October 31."
                    : referralBanner === "INLAWS"
                    ? "Guest Room Emergency applied: $50 off your first clean with code INLAWS. Book by December 23, before they land."
                    : referralBanner === SECOND_PROMO_CODE
                    ? "Second Clean on Us is applied. Book this first clean at the regular price; when it's done we'll text you a code for a free standard clean of the same apartment, good for 60 days."
                    : isSecondCleanCode(referralBanner)
                    ? `Your free second clean: code ${referralBanner} takes the standard clean off this booking. Any extras you add are priced normally.`
                    : `A friend sent you $${REFERRAL_FRIEND_DISCOUNT} off your first clean. Code ${referralBanner} is applied below, and they get $${REFERRAL_REFERRER_CREDIT} off their next clean once yours is done.`}
                </div>
              ) : null}
              <label style={{ display: "grid", gap: ".3rem", marginBottom: ".75rem" }}>
                <span style={{ fontSize: ".75rem", color: "#666" }}>Coupon or friend code</span>

                <input value={form.couponCode} onChange={(e) => setField("couponCode", e.target.value)} placeholder="MINT20" style={fieldStyle} />
              </label>

              <p style={{ marginBottom: ".75rem", fontSize: ".84rem", color: "#444" }}>
                We place a temporary hold for the booking amount now (it shows as pending at your bank). Your card is only charged after the appointment.
              </p>

              <div style={{ display: "flex", gap: ".45rem", marginBottom: ".75rem", flexWrap: "wrap" }}>
                {[
                  "VISA",
                  "MASTERCARD",
                  "AMEX",
                  "DISCOVER",
                ].map((logo) => (
                  <span key={logo} style={{ fontSize: ".68rem", border: "1px solid rgba(0,0,0,.2)", borderRadius: 999, padding: ".25rem .55rem", background: "#fff" }}>
                    {logo}
                  </span>
                ))}
              </div>

              {stripeReady && (
                <PaymentCardField
                  cardError={cardError}
                  onCardChange={(complete, errorMessage) => {
                    setCardComplete(complete);
                    setCardError(errorMessage);
                  }}
                />
              )}

              {!stripeReady && (
                <div style={{ border: "1px solid rgba(0,0,0,.15)", borderRadius: 8, padding: ".9rem", background: "#fafafa", color: "#555", fontSize: ".86rem" }}>
                  The secure card form couldn&apos;t load — this can happen with ad blockers or some in-app browsers. You can
                  still book now: we&apos;ll text you a secure link to add your card, and it&apos;s only charged after your clean.
                </div>
              )}

              {stripeReady && cardAttempts >= 1 && (
                <div style={{ marginTop: ".75rem", border: "1px solid rgba(29,158,117,.25)", background: "var(--mint-light)", borderRadius: 10, padding: ".8rem .9rem", fontSize: ".85rem", color: "var(--mint-dark)" }}>
                  <p style={{ margin: "0 0 .55rem" }}>
                    Having trouble with the card form? You can reserve your booking now — we&apos;ll text you a secure link to
                    add your card, and it&apos;s only charged after your clean.
                  </p>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => submitBooking(true)}
                    style={{
                      border: "1px solid var(--mint)",
                      borderRadius: 8,
                      background: "#fff",
                      color: "var(--mint-dark)",
                      padding: ".5rem .8rem",
                      fontSize: ".84rem",
                      cursor: submitting ? "not-allowed" : "pointer",
                    }}
                  >
                    Reserve without card
                  </button>
                </div>
              )}

              <p style={{ marginTop: ".75rem", fontSize: ".82rem", color: "#555", display: "flex", alignItems: "center", gap: ".4rem" }}>
                <ShieldCheck size={15} color="#1D9E75" /> Hold now, charged AFTER appointment.
              </p>

              <label style={{ marginTop: ".85rem", display: "flex", alignItems: "center", gap: ".5rem", fontSize: ".88rem" }}>
                <input type="checkbox" checked={form.termsAccepted} onChange={(e) => setField("termsAccepted", e.target.checked)} />
                <span>
                  I agree to the <Link href="/terms" style={{ color: "var(--mint-dark)", textDecoration: "underline" }}>terms of service</Link>.
                </span>
              </label>

              {error ? <p style={{ color: "#b42318", marginTop: ".6rem", fontSize: ".86rem" }}>{error}</p> : null}

              <button
                type="submit"
                disabled={submitting}
                style={{
                  marginTop: "1rem",
                  width: "100%",
                  border: "none",
                  borderRadius: 10,
                  background: "var(--mint)",
                  color: "#fff",
                  padding: ".8rem 1rem",
                  fontSize: ".92rem",
                  cursor: submitting ? "not-allowed" : "pointer",
                  opacity: submitting ? 0.7 : 1,
                }}
              >
                {submitting ? "Saving..." : "Save Booking"}
              </button>
            </div>
          </form>

          <aside id="quote-summary" style={{ background: "#fff", border: "1px solid rgba(0,0,0,.08)", borderRadius: 14, padding: "1rem", position: "sticky", top: 16 }}>
            <h3 style={{ fontSize: "1.1rem", marginBottom: ".8rem" }}>Your booking</h3>
            <div style={{ display: "grid", gap: ".55rem", fontSize: ".88rem", color: "#333" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Frequency</span><strong>{form.frequency}</strong></div>
              {sourceSelection ? <div style={{ display: "flex", justifyContent: "space-between", gap: ".75rem" }}><span>From Home Page</span><strong style={{ textAlign: "right" }}>{sourceSelection}</strong></div> : null}
              {!hourlySelection ? <div style={{ display: "flex", justifyContent: "space-between" }}><span>Bedrooms</span><strong>{form.bedrooms}</strong></div> : null}
              {!hourlySelection ? <div style={{ display: "flex", justifyContent: "space-between" }}><span>Bathrooms</span><strong>{form.bathrooms}</strong></div> : null}
              {hourlySelection ? <div style={{ display: "flex", justifyContent: "space-between" }}><span>Hourly</span><strong>{hourlySelection.hours}h / {hourlySelection.cleaners} cleaner{hourlySelection.cleaners === 1 ? "" : "s"}</strong></div> : null}
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Service Date</span><strong>{form.serviceDate || "-"}</strong></div>
              {form.preferredTimeRanges.length > 0 && <div style={{ display: "flex", justifyContent: "space-between", gap: ".5rem" }}><span>Preferred Time</span><strong style={{ textAlign: "right" }}>{form.preferredTimeRanges.join(", ")}</strong></div>}
              <div style={{ display: "flex", justifyContent: "space-between" }}><span>Payment</span><strong>Card</strong></div>
            </div>

            <div style={{ marginTop: ".9rem", borderTop: "1px solid rgba(0,0,0,.08)", paddingTop: ".8rem" }}>
              <div style={{ display: "grid", gap: ".4rem", fontSize: ".85rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>{hourlySelection ? "Hourly Base" : "Base"}</span><span>${pricing.base}</span></div>
                {!!pricing.bathsAdd && <div style={{ display: "flex", justifyContent: "space-between" }}><span>Bathrooms</span><span>+${pricing.bathsAdd}</span></div>}
                {!!pricing.extrasTotal && <div style={{ display: "flex", justifyContent: "space-between" }}><span>Extras</span><span>+${pricing.extrasTotal}</span></div>}
                {!!pricing.coupon && <div style={{ display: "flex", justifyContent: "space-between" }}><span>{pricing.coupon > 0 ? "Coupon" : "Quoted price"}</span><span>{pricing.coupon > 0 ? `-$${pricing.coupon}` : `+$${-pricing.coupon}`}</span></div>}
                {!!pricing.deepIntro && <div style={{ display: "flex", justifyContent: "space-between", color: "var(--mint-dark)" }}><span>First deep clean free (recurring plan)</span><span>-${pricing.deepIntro}</span></div>}
              </div>

              {selectedExtras.length > 0 && (
                <div style={{ marginTop: ".75rem", fontSize: ".8rem", color: "#555" }}>
                  <p style={{ marginBottom: ".25rem" }}>Selected Extras:</p>
                  <ul style={{ paddingLeft: "1.05rem", lineHeight: 1.5 }}>
                    {selectedExtras.map((item) => <li key={item.key}>{item.label}</li>)}
                  </ul>
                </div>
              )}

              <div style={{ marginTop: ".9rem", borderTop: "1px solid rgba(0,0,0,.08)", paddingTop: ".75rem", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontWeight: 600 }}>Total Price</span>
                <span style={{ fontWeight: 700, fontSize: "1.15rem", color: "var(--mint-dark)" }}>${pricing.total}</span>
              </div>

              <p style={{ marginTop: ".6rem", fontSize: ".75rem", color: "#666" }}>
                Includes all selected options. Final card charge is processed after appointment completion, plus NY sales tax where it applies.
              </p>

              {form.frequency !== "One-Time" && (
                <p style={{ marginTop: ".45rem", fontSize: ".75rem", color: "#666" }}>
                  Recurring discount starts on the next clean. Next clean total: ${pricing.nextCleanTotal}.
                </p>
              )}
            </div>
          </aside>
        </div>

        {/* Phones: the summary sits below the form, so the running total rides
            along in a pinned bar until they get there. Hidden on wide screens,
            where the summary aside is already sticky. */}
        <div className="quote-total-bar" aria-live="polite">
          <div>
            <span className="qtb-label">Your price</span>
            <strong className="qtb-total">${pricing.total}</strong>
            {form.frequency !== "One-Time" && <span className="qtb-next">then ${pricing.nextCleanTotal} a visit</span>}
          </div>
          <button
            type="button"
            className="qtb-btn"
            onClick={() => document.getElementById("quote-summary")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          >
            See summary ↓
          </button>
        </div>
        <style>{`
          .quote-total-bar{display:none;}
          @media (max-width:960px){
            .quote-main{padding-bottom:5.5rem;}
            .quote-total-bar{position:fixed;left:0;right:0;bottom:0;z-index:500;display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.65rem 1rem calc(.65rem + env(safe-area-inset-bottom));background:rgba(255,255,255,.96);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-top:1px solid rgba(0,0,0,.08);box-shadow:0 -8px 30px rgba(0,0,0,.08);}
            .qtb-label{display:block;font-size:.64rem;letter-spacing:.12em;text-transform:uppercase;color:#777;}
            .qtb-total{font-family:'DM Serif Display',serif;font-size:1.5rem;line-height:1;color:var(--mint-dark);}
            .qtb-next{display:block;font-size:.7rem;color:#777;margin-top:.1rem;}
            .qtb-btn{background:var(--mint);color:#fff;border:none;border-radius:999px;padding:.8rem 1.1rem;font:inherit;font-size:.85rem;font-weight:500;white-space:nowrap;cursor:pointer;}
          }
        `}</style>
      </section>
    </main>
  );
}

function StripeEnabledQuoteForm() {
  const stripe = useStripe();
  const elements = useElements();

  return <QuoteForm stripeReady={true} stripe={stripe} elements={elements} />;
}

export default function QuotePage() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted || !stripePromise) {
    return <QuoteForm stripeReady={false} stripe={null} elements={null} />;
  }

  return (
    <Elements stripe={stripePromise}>
      <StripeEnabledQuoteForm />
    </Elements>
  );
}