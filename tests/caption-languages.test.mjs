import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as captions from "../src/config/captions.mjs";
import * as studioRequest from "../src/lib/studio-request.ts";
import * as fonts from "../src/config/fonts.ts";
import * as markets from "../src/config/markets.ts";
import * as styles from "../src/config/styles.ts";
import * as themes from "../src/config/themes.ts";
import { supportedLocales } from "../src/i18n/locales.ts";
import { readStudioDraft, writeStudioDraft } from "../src/lib/studio-draft.ts";

const require = createRequire(import.meta.url);
function load(path, mocks) {
  const source = fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])((id) => {
    if (id in mocks) return mocks[id];
    assert.ok(!id.startsWith("@/"), `Unexpected dependency: ${id}`);
    return require(id);
  }, mod, mod.exports);
  return mod.exports;
}

const { buildStickerGridPrompt } = load("src/lib/prompt/builder.ts", {
  "@/config/captions.mjs": captions,
  "@/config/fonts": fonts,
  "@/config/markets": markets,
  "@/config/styles": styles,
});
const planner = load("src/lib/prompt/theme-planner.ts", {
  "@/config/captions.mjs": captions,
  "@/config/markets": markets,
  "@/config/styles": styles,
  "@/config/themes": themes,
});

test("every UI locale has complete preset captions and shares the validated caption contract", () => {
  assert.deepEqual([...captions.CAPTION_LANGUAGES].sort(), [...supportedLocales].sort());
  for (const locale of supportedLocales) {
    assert.equal(captions.getDefaultCaptionMode(locale), locale);
    assert.equal(captions.isCaptionMode(locale), true);
    for (const theme of themes.THEME_PACKS) {
      const slots = themes.buildDefaultSlots(theme.id, "4x4", locale);
      assert.equal(slots.length, 16);
      assert.deepEqual(themes.resolveSlotsForGeneration({
        themeId: theme.id, gridSize: "4x4", captionMode: locale, slots,
      }).map(slot => slot.pose), slots.map(slot => slot.pose), "Localized preset captions must not turn curated poses into custom prompts");
      for (const slot of slots) {
        assert.ok(slot.caption.trim());
        assert.ok(captions.captionLength(slot.caption) <= captions.MAX_CAPTION_LENGTH);
        assert.equal(themes.isDefaultSlotCaption(theme.id, slot.index, locale, slot.caption), true);
      }
    }
  }
  assert.equal(captions.isCaptionMode("none"), true);
  assert.equal(captions.isCaptionMode("arbitrary"), false);
  assert.equal(captions.getDefaultCaptionMode("unknown"), "en");
  assert.equal(themes.buildDefaultSlots("daily-essentials", "3x3", "ja")[0].caption, "おはよう");
  assert.equal(themes.buildDefaultSlots("daily-essentials", "3x3", "ar")[0].caption, "صباح الخير");
});

test("caption limits preserve whole emoji and combining scripts, including draft round trips", () => {
  for (const value of ["👩🏽‍🚀", "कि", "é", "نَ"]) {
    const text = value.repeat(captions.MAX_CAPTION_LENGTH + 1);
    const truncated = captions.truncateCaption(text);
    assert.equal(captions.captionLength(truncated), captions.MAX_CAPTION_LENGTH);
    assert.equal(truncated, value.repeat(captions.MAX_CAPTION_LENGTH));
  }
  const values = new Map();
  const storage = { setItem: (k, v) => values.set(k, v), getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k) };
  const customCaption = "मेरी प्यारी बिल्ली 🐈";
  const slots = themes.parseBulkSlotLines(`waving hello | ${customCaption}`, "3x3", "hi");
  assert.equal(slots[0].caption, customCaption);
  writeStudioDraft({ gridSize: "3x3", captionMode: "hi", styleId: "chibi-handdrawn", themeId: "custom", userPrompt: "cat", slots }, storage);
  const draft = readStudioDraft(null, storage);
  assert.equal(draft.captionMode, "hi");
  assert.equal(draft.slots[0].caption, customCaption);
  const resolved = themes.resolveSlotsForGeneration(draft);
  assert.equal(resolved[0].caption, customCaption);
});

test("image prompts name the chosen language, preserve edited text, and keep RTL cells in order", () => {
  for (const locale of supportedLocales) {
    const exact = "Café & friends 👩🏽‍🚀";
    const prompt = buildStickerGridPrompt({
      styleId: "chibi-handdrawn", gridSize: "3x3", captionMode: locale,
      subjectDescription: "cat", referenceRoles: [], slots: [{ index: 0, pose: "wave", caption: exact }],
    });
    assert.ok(prompt.includes(captions.CAPTION_LANGUAGE_NAMES[locale]));
    assert.ok(prompt.includes(`Text: "${exact}"`));
    assert.match(prompt, /do not translate or transliterate/);
    if (locale === "ar") assert.match(prompt, /right-to-left with correctly joined letters/);
  }
});

test("theme planner accepts selected-language captions and does not silently substitute English", () => {
  const slots = Array.from({ length: 9 }, () => ({ pose: "waving hello", caption: "こんにちは" }));
  const parsed = planner.parseThemePlanResponse(JSON.stringify({ slots }), { gridSize: "3x3", captionMode: "ja", locale: "ja" });
  assert.equal(parsed[0].caption, "こんにちは");
  assert.equal(parsed[0].customPose, "waving hello");
  const localizedAction = planner.parseThemePlanResponse(JSON.stringify({ slots: slots.map(slot => ({ ...slot, action: "手を振って挨拶" })) }), { gridSize: "3x3", captionMode: "en", locale: "ja" });
  assert.equal(localizedAction[0].customPose, "手を振って挨拶");
  const legacy = JSON.stringify({ slots: slots.map(slot => ({ pose: slot.pose, captionEn: "Hi!", captionZh: "你好" })) });
  assert.throws(() => planner.parseThemePlanResponse(legacy, { gridSize: "3x3", captionMode: "ja" }), /Missing ja caption/);
  assert.equal(planner.parseThemePlanResponse(legacy, { gridSize: "3x3", captionMode: "zh" })[0].caption, "你好");
  assert.equal(planner.parseThemePlanResponse(legacy, { gridSize: "3x3", captionMode: "en" })[0].caption, "Hi!");
  assert.equal(planner.parseThemePlanResponse(legacy, { gridSize: "3x3", captionMode: "none", locale: "ja" })[0].caption, "");
});

test("theme planner requests native captions in the selected language", async (t) => {
  const previous = { key: process.env.LLM_THEME_PLAN_API_KEY, enabled: process.env.LLM_THEME_PLAN_ENABLED };
  process.env.LLM_THEME_PLAN_API_KEY = "local-test-fixture";
  process.env.LLM_THEME_PLAN_ENABLED = "true";
  t.after(() => {
    if (previous.key === undefined) delete process.env.LLM_THEME_PLAN_API_KEY; else process.env.LLM_THEME_PLAN_API_KEY = previous.key;
    if (previous.enabled === undefined) delete process.env.LLM_THEME_PLAN_ENABLED; else process.env.LLM_THEME_PLAN_ENABLED = previous.enabled;
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const request = JSON.parse(init.body);
    assert.match(request.messages[0].content, /naturally in Hindi, using its native script/);
    assert.match(request.messages[0].content, /Cultural adaptation:.*Indian WhatsApp sticker culture/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ slots: Array.from({ length: 9 }, () => ({ pose: "waving hello", caption: "नमस्ते" })) }) } }] });
  });
  const result = await planner.planCustomThemeSlots({ idea: "friendly cat", gridSize: "3x3", captionMode: "hi", locale: "hi" });
  assert.equal(result[0].caption, "नमस्ते");
});

test("checkout accepts every supported locale and passes it through to the payment provider", async () => {
  let captured;
  let requestedLocale;
  const { POST } = load("src/app/api/billing/checkout/route.ts", {
    "@/config/captions.mjs": captions,
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "next-intl/server": { getMessages: async ({ locale }) => { requestedLocale = locale; return {}; } },
    "@/i18n/copy": { createCopy: () => (value) => value },
    "@/lib/auth": { getServerSession: async () => ({ user: { id: "local-buyer", email: "test@example.invalid" } }) },
    "@/lib/studio-request": studioRequest,
    "@/config/pricing": { getCreditPackageById: () => ({ id: "starter", nameEn: "Starter Pack", credits: 50, priceCents: 499, currency: "usd" }) },
    "@/db": { paymentOrders: { id: "id" }, getDb: () => ({ insert: () => ({ values: async () => {} }), update: () => ({ set: () => ({ where: async () => {} }) }) }) },
    "@/lib/payment/factory": { getPaymentProvider: () => ({ name: "stripe", createCheckout: async input => { captured = input; return { checkoutUrl: "https://checkout.example.invalid", externalId: "fixture" }; } }) },
  });
  for (const locale of supportedLocales) {
    const response = await POST(new Request("https://sticker.example/api/billing/checkout", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ packageId: "starter", locale }),
    }));
    assert.equal(response.status, 200);
    assert.equal(captured.locale, locale);
    assert.equal(requestedLocale, locale);
    assert.equal(captured.currency, "usd");
    assert.match(captured.successUrl, /\/pricing\?checkout=success&orderId=/);
  }
});

test("Stripe uses a supported checkout locale and automatic negotiation for unsupported Arabic/Hindi", async (t) => {
  let captured;
  const previousKey = process.env.STRIPE_SECRET_KEY;
  process.env.STRIPE_SECRET_KEY = "local-test-fixture";
  t.after(() => { if (previousKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = previousKey; });
  class Stripe {
    static createFetchHttpClient() { return {}; }
    checkout = { sessions: { create: async input => { captured = input; return { id: "fixture", url: "https://checkout.example.invalid" }; } } };
  }
  const { StripePaymentProvider } = load("src/lib/payment/stripe.ts", { stripe: { default: Stripe } });
  for (const locale of supportedLocales) {
    await new StripePaymentProvider().createCheckout({ locale, packageName: "Localized name", description: "Localized terms", credits: 50, currency: "usd", amountCents: 499 });
    assert.equal(captured.locale, ["ar", "hi"].includes(locale) ? "auto" : locale);
    assert.equal(captured.line_items[0].price_data.product_data.name, "Localized name");
    assert.equal(captured.line_items[0].price_data.product_data.description, "Localized terms");
  }
});
