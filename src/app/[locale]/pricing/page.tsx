import { PricingClient } from "@/components/pricing/PricingClient";
import { getGridCreditCost } from "@/config/pricing";
import { Suspense } from "react";
import { PricingFromQuery } from "@/components/pricing/PricingFromQuery";

export default function PricingPage() {
  const costs = {
    cost3x3: getGridCreditCost("3x3"),
    cost4x4: getGridCreditCost("4x4"),
  };
  return (
    <Suspense fallback={<PricingClient {...costs} />}>
      <PricingFromQuery {...costs} />
    </Suspense>
  );
}
