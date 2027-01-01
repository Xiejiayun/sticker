import { NextResponse } from "next/server";
import { getGridCreditCost, getLookExploreCreditCost } from "@/config/pricing";
import { getServerSession, isAdminEmail } from "@/lib/auth";
import { getCreditSnapshot } from "@/lib/credits";
import { UUID_RE } from "@/lib/pack-request-id";

export async function GET(request: Request) {
  // A revoked session can still be present in the short-lived cookie cache.
  const session = await getServerSession(request.headers, { disableCookieCache: true });
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  // The order key is a UUID, but purchase references are stored as canonical text.
  const orderId = params.get("orderId")?.trim().toLowerCase() ?? "";
  const summaryParam = params.get("summary")?.trim().toLowerCase() ?? "";
  const isSummary = summaryParam === "1" || summaryParam === "true";

  const snapshot = await getCreditSnapshot(session.user.id, isSummary, UUID_RE.test(orderId) ? orderId : undefined);
  return NextResponse.json({
    ...snapshot,
    userId: session.user.id,
    gridCosts: {
      "3x3": getGridCreditCost("3x3"),
      "4x4": getGridCreditCost("4x4"),
    },
    lookExploreCost:
      typeof getLookExploreCreditCost === "function" ? getLookExploreCreditCost() : 2,
    isAdmin: typeof isAdminEmail === "function" ? isAdminEmail(session.user.email) : false,
  });
}
