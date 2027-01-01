import { createCopy } from "@/i18n/copy";
import { pickRouteMessages } from "@/i18n/route-messages";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations, setRequestLocale } from "next-intl/server";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { Sparkles, Grid3x3, Scissors, Palette, ArrowRight, ShieldCheck, MessageCircleHeart } from "lucide-react";
import { getDefaultCaptionMode, getPresetCaption } from "@/config/captions.mjs";
import { getOrderedStylesForLocale, getOrderedThemesForLocale } from "@/config/markets";
import { STYLE_PRESETS } from "@/config/styles";
import { THEME_CATEGORIES, THEME_PACKS } from "@/config/themes";
import { getAdvertisedSignupBonusCredits } from "@/config/pricing";
import { HomeCreationLink, HomeEntry } from "@/components/HomeEntry";

export default async function HomePage({ params }: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const allMessages = await getMessages();
  const copy = createCopy(allMessages);
  const clientMessages = pickRouteMessages(allMessages, "home", locale);
  const t = await getTranslations();
  const signupBonus = getAdvertisedSignupBonusCredits();
  const orderedStyles = getOrderedStylesForLocale(locale, STYLE_PRESETS);
  const orderedThemes = getOrderedThemesForLocale(locale, THEME_PACKS);
  const captionLang = getDefaultCaptionMode(locale);

  const heroSampleCaptions = [
    copy("Morning!"),
    copy("OK!"),
    copy("Seriously?"),
    copy("Really?!"),
    copy("Hey!"),
    copy("Hi!"),
    copy("Let's go"),
    copy("Wow!"),
    copy("Huh?!"),
  ];
  const heroPreviewCells = orderedStyles.slice(0, 9).map((style, idx) => ({
    img: style.previewImage,
    caption: heroSampleCaptions[idx] ?? copy("OK!"),
  }));

  const faqs = [
{ q: copy("Are my uploaded photos private and safe?"), a: copy("Yes. Reference photos stay in private storage strictly for your generation—never published or used to train public models. You can delete packs anytime from My Packs.") },
{ q: copy("How does slicing work and which sizes are supported?"), a: copy("Slicing runs locally inside your browser at zero extra credit cost. Export individual PNGs or a full ZIP in native resolution, WeChat (240×240), or Telegram (512×512), with optional transparent cutout & white die-cut border.") },
{ q: copy("What happens if generation fails or times out?"), a: copy("You are automatically refunded in full. Any failed or aborted generation restores the held credits directly back to your wallet.") },
{ q: copy("Do purchased credits expire?"), a: copy("Never. One-time credit packs never expire, and generated packs are saved in your personal library.") }
];

  return (
    <NextIntlClientProvider locale={locale} messages={clientMessages}>
      <HomeEntry>
      {/* Split Hero Section */}
      <section className="grid grid-cols-1 items-center gap-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.95fr)]">
        <div className="@container min-w-0 space-y-6 text-center lg:text-start">
          <div className="inline-flex max-w-full items-center gap-2 rounded-2xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-[10px] py-1.5 text-center text-xs font-extrabold text-balance wrap-anywhere text-[#1E1B2E] shadow-[2px_2px_0px_#1E1B2E] @max-[15rem]:flex-col @xs:rounded-full @xs:px-4 sm:text-sm">
            <Sparkles className="h-4 w-4 shrink-0 text-[#FB5607]" />
            <span>{t("hero.badge")}</span>
          </div>

          {/* Keep the title growing through text zoom, up to the usual 4xl and 5xl sizes. */}
          <h1 className="font-display text-[min(2.25rem,1rem_+_7cqi)] sm:text-[min(3rem,1rem_+_7cqi)] font-bold tracking-tight leading-[1.15] hyphens-auto text-[#1E1B2E]">
            {t("hero.title")}
          </h1>

          <p className="mx-auto max-w-xl text-base sm:text-lg font-medium text-[#645E78] lg:mx-0">
            {t("hero.subtitle")}
          </p>

          <div className="flex flex-wrap items-center justify-center gap-4 pt-1 lg:justify-start">
            <HomeCreationLink
              className="sticker-btn inline-flex max-w-full items-center gap-2 bg-[#E04848] px-[12px] py-3.5 text-center text-base font-extrabold text-balance wrap-anywhere text-white @max-[15rem]:flex-col @max-[15rem]:rounded-2xl! @xs:px-7"
            >
              <span>{t("hero.ctaPrimary")}</span>
              <ArrowRight className="h-5 w-5 shrink-0 rtl:-scale-x-100" />
            </HomeCreationLink>
          </div>

          <div className="flex flex-col gap-1.5 items-center lg:items-start">
            {signupBonus !== null && signupBonus > 0 && <p className="text-xs sm:text-sm font-extrabold text-[#0F766E]">
              🎁 {t("hero.bonusNote", { credits: signupBonus })}
            </p>}
            <p className="flex max-w-full items-center gap-1.5 text-xs font-semibold text-balance text-[#645E78] @max-[15rem]:flex-col">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#0F766E]" />
              <span>
                {copy("Draft before signing in · Auto-refund on any failure")}
              </span>
            </p>
          </div>
        </div>

        {/* Visual Proof Showcase Card */}
        <div className="sticker-card @container min-w-0 bg-white p-[12px] sm:p-6 space-y-4">
          <div className="flex flex-col items-center justify-between gap-1 text-center text-xs font-extrabold text-balance wrap-anywhere @xs:flex-row @xs:gap-2">
            <span className="max-w-full rounded-2xl bg-[#F4EFE6] px-[10px] py-1 text-[#1E1B2E]">
              {copy("🎨 Art Style Samples")}
            </span>
            <span aria-hidden="true" className="text-[#645E78] @max-xs:rotate-90 @xs:rtl:-scale-x-100">→</span>
            <span className="max-w-full rounded-2xl bg-[#E8FAF8] px-[10px] py-1 text-[#0F766E]">
              {copy("✨ Create with Your Character")}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-[6px] rounded-2xl border border-[#1E1B2E]/15 bg-[#FAF8F3] p-[6px] @[15rem]:grid-cols-3 @xs:gap-2.5 @xs:p-3">
            {heroPreviewCells.map((cell, idx) => (
              <div
                key={idx}
                className="flex items-center gap-1 rounded-xl border border-[#1E1B2E]/15 bg-white p-[4px] @[15rem]:flex-col"
              >
                <img
                  src={cell.img}
                  alt={cell.caption}
                  width={160}
                  height={160}
                  className="aspect-square w-[30%] min-w-[48px] shrink-0 rounded-lg object-cover @[15rem]:w-full"
                />
                <span
                  aria-hidden="true"
                  className="max-w-full text-center text-xs font-black text-balance wrap-anywhere text-[#1E1B2E] @xs:rounded-full @xs:border @xs:border-[#1E1B2E]/80 @xs:px-2 @xs:py-0.5"
                >
                  {cell.caption}
                </span>
              </div>
            ))}
          </div>

          {/* Creation invitation */}
          <div className="flex flex-col items-center justify-between gap-2 rounded-2xl bg-[#1E1B2E] px-[12px] py-3 text-white @xs:flex-row @xs:gap-3 @xs:px-4">
            <div className="flex min-w-0 items-center gap-2.5 @max-[14rem]:flex-col @max-[14rem]:text-center">
              <MessageCircleHeart className="h-5 w-5 shrink-0 text-[#4CC9F0]" />
              <p className="text-xs font-bold text-balance wrap-anywhere hyphens-auto text-white/90">
                {copy("Turn a photo or idea into your own sticker pack")}
              </p>
            </div>
            <HomeCreationLink
              className="max-w-full shrink-0 rounded-full bg-[#FFF3C4] px-[10px] py-1.5 text-center text-xs font-black text-balance wrap-anywhere text-[#1E1B2E] hover:bg-[#FFE891] @xs:max-w-[45%] @xs:px-3"
            >
              {copy("Try it")}
            </HomeCreationLink>
          </div>
        </div>
      </section>

      {/* Feature Highlights */}
      <section className="grid gap-6 md:grid-cols-3">
        <div className="sticker-card sticker-card-hover p-6 space-y-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border-2 border-[#1E1B2E] bg-[#FF8FAB]">
            <Palette className="h-6 w-6 text-[#1E1B2E]" />
          </div>
          <h2 className="text-xl font-black">{t("features.styleTitle")}</h2>
          <p className="text-sm font-medium text-[#645E78]">{t("features.styleDesc")}</p>
        </div>

        <div className="sticker-card sticker-card-hover p-6 space-y-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border-2 border-[#1E1B2E] bg-[#FFF3C4]">
            <Grid3x3 className="h-6 w-6 text-[#1E1B2E]" />
          </div>
          <h2 className="text-xl font-black">{t("features.gridTitle")}</h2>
          <p className="text-sm font-medium text-[#645E78]">{t("features.gridDesc")}</p>
        </div>

        <div className="sticker-card sticker-card-hover p-6 space-y-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border-2 border-[#1E1B2E] bg-[#8ECAE6]">
            <Scissors className="h-6 w-6 text-[#1E1B2E]" />
          </div>
          <h2 className="text-xl font-black">{t("features.sliceTitle")}</h2>
          <p className="text-sm font-medium text-[#645E78]">{t("features.sliceDesc")}</p>
        </div>
      </section>

      {/* Curated Styles Preview */}
      <section className="space-y-6">
        <div className="text-center space-y-2">
          <h2 className="font-display text-3xl font-bold">{t("stylesSection.title")}</h2>
          <p className="text-sm sm:text-base font-medium text-[#645E78]">
            {t("stylesSection.subtitle")}
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {orderedStyles.map((style) => (
            <Link
              key={style.id}
              href={`/studio?style=${style.id}`}
              className="sticker-card sticker-card-hover group overflow-hidden flex flex-col"
            >
              <div className="relative aspect-square w-full overflow-hidden border-b-2 border-[#1E1B2E] bg-[#FFFDF7]">
                <img
                  src={style.previewImage}
                  alt={copy("{value0} style preview", { value0: copy(style.nameEn) })}
                  width={480}
                  height={480}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
                />
                <span className="absolute right-3 top-3 rounded-full border-2 border-[#1E1B2E] bg-[#FFFDF7] px-2.5 py-0.5 text-[11px] font-bold">
                  {copy("HD · 1:1")}
                </span>
              </div>
              <div className="p-4">
                <h3 className="font-black text-base">
                  {copy(style.nameEn)}
                </h3>
                <p className="mt-1 text-xs font-medium text-[#645E78]">
                  {copy(style.taglineEn)}
                </p>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Theme Packs Preview */}
      <section className="space-y-6">
        <div className="text-center space-y-2">
          <h2 className="font-display text-3xl font-bold">{t("themesSection.title", { count: orderedThemes.length })}</h2>
          <p className="text-sm sm:text-base font-medium text-[#645E78]">
            {t("themesSection.subtitle")}
          </p>
        </div>

        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-4">
          {orderedThemes.map((theme) => {
            const categoryMeta = THEME_CATEGORIES.find((c) => c.id === theme.category);
            return (
              <Link
                key={theme.id}
                href={`/studio?theme=${theme.id}`}
                className="sticker-card sticker-card-hover @container min-w-0 space-y-3 p-[min(1.25rem,4vw)]"
              >
                <div className="flex flex-col gap-2 @[15rem]:flex-row @[15rem]:items-start @[15rem]:gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4] text-xl">
                    {theme.emoji}
                  </span>
                  <div className="min-w-0 space-y-0.5 @[15rem]:flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="min-w-0 text-base font-black text-balance hyphens-auto">
                        {copy(theme.nameEn)}
                      </h3>
                      {categoryMeta && (
                        <span className="max-w-full rounded-xl border border-[#1E1B2E]/15 bg-[#E8FAF8] px-2 py-0.5 text-center text-[0.6875rem] font-extrabold text-balance wrap-anywhere text-[#0F766E]">
                          {copy(categoryMeta.nameEn)}
                        </span>
                      )}
                    </div>
                    <p className="text-xs font-medium text-[#645E78] line-clamp-2">
                      {copy(theme.descriptionEn)}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {theme.slots.slice(0, 6).map((slot, idx) => (
                    <span
                      key={idx}
                      className="max-w-full rounded-xl bg-[#F4EFE6] px-[10px] py-0.5 text-center text-xs font-bold text-balance wrap-anywhere text-[#1E1B2E]"
                    >
                      {getPresetCaption(slot, captionLang)}
                    </span>
                  ))}
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Trust & FAQ Section */}
      <section className="space-y-6">
        <div className="text-center space-y-2">
          <h2 className="font-display text-3xl font-bold">
            {copy("Frequently Asked Questions")}
          </h2>
          <p className="text-sm sm:text-base font-medium text-[#645E78]">
            {copy("Clear answers on photo privacy, lossless slicing, and credit protection")}
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {faqs.map((item) => (
            <div key={item.q} className="sticker-panel p-5 space-y-2">
              <h3 className="text-base font-black text-[#1E1B2E]">{item.q}</h3>
              <p className="text-sm leading-relaxed text-[#645E78]">{item.a}</p>
            </div>
          ))}
        </div>
      </section>
    </HomeEntry>
    </NextIntlClientProvider>
  );
}
