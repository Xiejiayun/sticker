import { Suspense } from "react";
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { PricingClient } from "@/components/pricing/PricingClient";
import { PricingFromQuery } from "@/components/pricing/PricingFromQuery";
import { getGridCreditCost, isBillingPageEnabled } from "@/config/pricing";
import { pickRouteMessages } from "@/i18n/route-messages";

export default async function PricingPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  if (!isBillingPageEnabled()) {
    notFound();
  }
  const messages = pickRouteMessages(await getMessages(), "pricing", locale);
  const costs = {
    cost3x3: getGridCreditCost("3x3"),
    cost4x4: getGridCreditCost("4x4"),
  };
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <Suspense fallback={<PricingClient {...costs} />}>
        <PricingFromQuery {...costs} />
      </Suspense>
    </NextIntlClientProvider>
  );
}
