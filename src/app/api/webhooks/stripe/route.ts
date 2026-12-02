import { NextResponse } from "next/server";
import { settlePaidOrderAndGrantCredits } from "@/lib/credits";
import { StripePaymentProvider } from "@/lib/payment/stripe";
import type { VerifiedPaymentEvent } from "@/lib/payment/types";

export async function POST(request: Request) {
  const provider = new StripePaymentProvider();

  let verified: VerifiedPaymentEvent | null;
  try {
    verified = await provider.verifyWebhook(request);
  } catch (err) {
    console.error("[stripe-webhook] Verification error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Webhook verification error" },
      { status: 400 }
    );
  }

  if (!verified || !verified.paid) {
    return NextResponse.json({ received: true });
  }

  try {
    // Single atomic SQL statement: PENDING -> PAID + wallet credit + PURCHASE ledger.
    // On DB error, nothing commits and 500 asks Stripe to retry cleanly.
    await settlePaidOrderAndGrantCredits(verified.orderId, verified.externalId);
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("[stripe-webhook] Settlement error:", err);
    return NextResponse.json(
      { error: "Failed to settle payment order" },
      { status: 500 }
    );
  }
}
