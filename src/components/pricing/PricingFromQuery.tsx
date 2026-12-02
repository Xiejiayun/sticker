"use client";

import { useSearchParams } from "next/navigation";
import { PricingClient } from "./PricingClient";

export function PricingFromQuery(props: { cost3x3: number; cost4x4: number }) {
  const params = useSearchParams();
  const status = params.get("checkout") ?? undefined;
  const orderId = params.get("orderId") ?? undefined;
  return (
    <PricingClient
      checkoutStatus={status}
      checkoutOrderId={orderId}
      cost3x3={props.cost3x3}
      cost4x4={props.cost4x4}
    />
  );
}
