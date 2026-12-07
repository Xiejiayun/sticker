import { Suspense } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { PackFromQuery } from "@/components/exporter/PackFromQuery";
import { pickRouteMessages } from "@/i18n/route-messages";

export default async function PackViewPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const messages = pickRouteMessages(await getMessages(), "packView", locale);
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <Suspense>
        <PackFromQuery />
      </Suspense>
    </NextIntlClientProvider>
  );
}
