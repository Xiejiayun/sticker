import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { AuthForm } from "@/components/auth/AuthForm";
import { getAdvertisedSignupBonusCredits } from "@/config/pricing";
import { pickRouteMessages } from "@/i18n/route-messages";

export default async function AuthPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const messages = pickRouteMessages(await getMessages(), "auth", locale);
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      <AuthForm signupBonus={getAdvertisedSignupBonusCredits()} />
    </NextIntlClientProvider>
  );
}
