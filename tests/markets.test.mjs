import assert from "node:assert/strict";
import test from "node:test";
import {
  MARKET_PROFILES,
  getMarketProfile,
  getOrderedPlatformsForLocale,
  getOrderedStylesForLocale,
  getOrderedThemesForLocale,
} from "../src/config/markets.ts";
import { STYLE_PRESETS, getStylePresetById } from "../src/config/styles.ts";
import { THEME_PACKS, getThemePackById } from "../src/config/themes.ts";
import { supportedLocales } from "../src/i18n/locales.ts";
import { STORE_PLATFORM_SPECS } from "../src/lib/slicer/platform-specs.ts";

test("every supported locale has a valid, complete MarketProfile", () => {
  assert.deepEqual(Object.keys(MARKET_PROFILES).sort(), [...supportedLocales].sort());
  const allPlatformIds = Object.keys(STORE_PLATFORM_SPECS).sort();

  for (const locale of supportedLocales) {
    const profile = getMarketProfile(locale);
    assert.equal(profile.locale, locale);
    assert.ok(getStylePresetById(profile.defaultStyleId), `${locale}: invalid defaultStyleId`);
    assert.ok(getThemePackById(profile.defaultThemeId), `${locale}: invalid defaultThemeId`);
    assert.ok(STORE_PLATFORM_SPECS[profile.defaultExportPlatform], `${locale}: invalid defaultExportPlatform`);
    assert.equal(profile.exportPlatformOrder[0], profile.defaultExportPlatform, `${locale}: default platform should be listed first`);
    assert.deepEqual([...getOrderedPlatformsForLocale(locale)].sort(), allPlatformIds);
    assert.ok(profile.culturalPromptGuidance.trim().length > 20, `${locale}: missing cultural guidance`);

    for (const styleId of profile.recommendedStyleIds) {
      assert.ok(getStylePresetById(styleId), `${locale}: invalid recommended style ${styleId}`);
    }
    for (const themeId of profile.recommendedThemeIds) {
      assert.ok(getThemePackById(themeId), `${locale}: invalid recommended theme ${themeId}`);
    }

    const orderedStyles = getOrderedStylesForLocale(locale, STYLE_PRESETS);
    assert.equal(orderedStyles.length, STYLE_PRESETS.length);
    assert.equal(orderedStyles[0].id, profile.recommendedStyleIds[0]);

    const orderedThemes = getOrderedThemesForLocale(locale, THEME_PACKS);
    assert.equal(orderedThemes.length, THEME_PACKS.length);
    assert.equal(orderedThemes[0].id, profile.recommendedThemeIds[0]);
  }
});

test("regional markets route to native default themes, styles, and messaging platforms", () => {
  assert.equal(getMarketProfile("en").defaultThemeId, "en-reaction-memes");
  assert.equal(getMarketProfile("en").defaultStyleId, "photo-cutout");
  assert.equal(getMarketProfile("en").defaultExportPlatform, "whatsapp");
  assert.equal(getMarketProfile("en").preferNoTextOption, true);

  assert.equal(getMarketProfile("ja").defaultThemeId, "ja-keigo-daily");
  assert.equal(getMarketProfile("ja").defaultExportPlatform, "line");

  assert.equal(getMarketProfile("ko").defaultThemeId, "ko-k-meme");
  assert.equal(getMarketProfile("ko").defaultExportPlatform, "kakaotalk");

  assert.equal(getMarketProfile("zh-TW").defaultThemeId, "zh-tw-sassy");
  assert.equal(getMarketProfile("zh-TW").defaultExportPlatform, "line");

  assert.equal(getMarketProfile("pt").defaultThemeId, "latam-zoeira");
  assert.equal(getMarketProfile("es").defaultThemeId, "latam-zoeira");
  assert.equal(getMarketProfile("ar").defaultThemeId, "warm-hospitality-festive");
  assert.equal(getMarketProfile("hi").defaultThemeId, "warm-hospitality-festive");
  assert.equal(getMarketProfile("id").defaultThemeId, "warm-hospitality-festive");
  assert.equal(getMarketProfile("fr").defaultThemeId, "euro-dry-wit");
  assert.equal(getMarketProfile("de").defaultThemeId, "euro-dry-wit");

  assert.equal(getMarketProfile("zh").defaultThemeId, "daily-essentials");
  assert.equal(getMarketProfile("zh").defaultExportPlatform, "wechat");

  // Unknown locales fall back safely to en
  assert.equal(getMarketProfile("sv-SE").locale, "en");
});
