import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getGridCreditCost, getLookExploreCreditCost } from "@/config/pricing";
import { creditLedger, getDb, paymentOrders } from "@/db";
import { getServerSession, isAdminEmail } from "@/lib/auth";
import { getCreditBalance, getCreditLedger } from "@/lib/credits";
import { UUID_RE } from "@/lib/pack-request-id";

export async function GET(request: Request) {
  const session = await getServerSession(request.headers);
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  // The order key is a UUID, but purchase references are stored as canonical text.
  const orderId = params.get("orderId")?.trim().toLowerCase() ?? "";
  const summaryParam = params.get("summary")?.trim().toLowerCase() ?? "";
  const isSummary = summaryParam === "1" || summaryParam === "true";

  const [balance, ledger, order] = await Promise.all([
    getCreditBalance(session.user.id),
    isSummary ? Promise.resolve([]) : getCreditLedger(session.user.id, 30),
    orderId && UUID_RE.test(orderId)
      ? (async () => {
          const db = getDb();
          const [orderRows, ledgerRows] = await Promise.all([
            db
              .select({
                id: paymentOrders.id,
                status: paymentOrders.status,
                creditsGranted: paymentOrders.creditsGranted,
                paidAt: paymentOrders.paidAt,
              })
              .from(paymentOrders)
              .where(
                and(
                  eq(paymentOrders.id, orderId),
                  eq(paymentOrders.userId, session.user.id)
                )
              )
              .limit(1),
            db
              .select({ delta: creditLedger.delta })
              .from(creditLedger)
              .where(
                and(
                  eq(creditLedger.userId, session.user.id),
                  eq(creditLedger.type, "PURCHASE"),
                  eq(creditLedger.refId, orderId)
                )
              )
              .limit(1),
          ]);
          const found = orderRows[0];
          if (!found) return null;
          return {
            id: found.id,
            status: found.status,
            creditsGranted: found.creditsGranted,
            paidAt: found.paidAt,
            credited: found.status === "PAID" && found.creditsGranted > 0 &&
              ledgerRows[0]?.delta === found.creditsGranted,
          };
        })()
      : Promise.resolve(null),
  ]);

  return NextResponse.json({
    balance,
    ledger,
    gridCosts: {
      "3x3": getGridCreditCost("3x3"),
      "4x4": getGridCreditCost("4x4"),
    },
    lookExploreCost:
      typeof getLookExploreCreditCost === "function" ? getLookExploreCreditCost() : 2,
    isAdmin: typeof isAdminEmail === "function" ? isAdminEmail(session.user.email) : false,
    ...(order ? { order } : {}),
  });
}
