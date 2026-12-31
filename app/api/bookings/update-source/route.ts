import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { supabaseAdmin } from "@/lib/supabase";
import { leadSourceValue } from "@/lib/lead-source";

// Admin-only: record where a booking came from (2026-12-31). The quote form
// asks the customer; this is for bookings made by hand, and for fixing a
// wrong answer. Texts no one.
export async function POST(req: Request) {
  const cookieStore = await cookies();
  const adminCookie = cookieStore.get("mm_admin")?.value;
  if (adminCookie !== process.env.ADMIN_PASSWORD) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const { bookingId, source, detail } = await req.json();
  const value = source === "" ? null : leadSourceValue(source, detail);
  if (!bookingId || (source !== "" && !value)) {
    return NextResponse.json({ ok: false, error: "bookingId and a known source are required" }, { status: 400 });
  }

  const { error } = await supabaseAdmin.from("bookings").update({ lead_source: value }).eq("id", bookingId);
  if (error) {
    console.error("[update-source] UPDATE failed:", error);
    const missing = /lead_source/.test(error.message || "");
    return NextResponse.json(
      { ok: false, error: missing ? "The lead_source column is not in the database yet. Paste the 2026-12-31 migration into Supabase first." : error.message },
      { status: 500 },
    );
  }
  return NextResponse.json({ ok: true, leadSource: value });
}
