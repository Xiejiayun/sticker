import { Suspense } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { StudioWorkspace } from "@/components/studio/StudioWorkspace";
import { StudioFromQuery } from "@/components/studio/StudioFromQuery";
import { getGridCreditCost, getLookExploreCreditCost } from "@/config/pricing";
import { pickRouteMessages } from "@/i18n/route-messages";

export default async function StudioPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const messages = pickRouteMessages(await getMessages(), "studio", locale);
  const costs = {
    cost3x3: getGridCreditCost("3x3"),
    cost4x4: getGridCreditCost("4x4"),
    lookExploreCost: getLookExploreCreditCost(),
  };
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <Suspense fallback={<StudioWorkspace {...costs} />}>
        <StudioFromQuery {...costs} />
      </Suspense>
    </NextIntlClientProvider>
  );
}
