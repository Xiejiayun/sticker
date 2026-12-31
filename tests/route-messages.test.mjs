import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import { createTranslator } from "next-intl";
import ts from "typescript";
import * as copyModule from "../src/i18n/copy.ts";
import { supportedLocales } from "../src/i18n/locales.ts";
import * as fontsModule from "../src/config/fonts.ts";
import * as pricingModule from "../src/config/pricing.ts";
import * as stylesModule from "../src/config/styles.ts";
import * as themesModule from "../src/config/themes.ts";
import * as platformSpecsModule from "../src/lib/slicer/platform-specs.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const { copyKey, createCopy } = copyModule;

function loadRouteMessagesModule() {
  const source = readFileSync(join(root, "src/i18n/route-messages.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])(
    (id) => {
      if (id === "@/i18n/copy" || id === "./copy") return copyModule;
      if (id === "@/config/fonts" || id === "../config/fonts") return fontsModule;
      if (id === "@/config/pricing" || id === "../config/pricing") return pricingModule;
      if (id === "@/config/styles" || id === "../config/styles") return stylesModule;
      if (id === "@/config/themes" || id === "../config/themes") return themesModule;
      if (id === "@/lib/slicer/platform-specs" || id === "../lib/slicer/platform-specs") return platformSpecsModule;
      throw new Error(`Unexpected dependency in route-messages.ts: ${id}`);
    },
    mod,
    mod.exports
  );
  return mod.exports;
}

const { pickRouteMessages, ROUTE_MESSAGE_SCOPES } = loadRouteMessagesModule();

function readCatalog(locale) {
  return JSON.parse(readFileSync(join(root, `src/messages/${locale}.json`), "utf8"));
}

const englishCatalog = readCatalog("en");

function unquote(text) {
  return text.replace(/^['"]|['"]$/g, "");
}

function extractClientRequirements(relPath) {
  const fullPath = join(root, relPath);
  const source = readFileSync(fullPath, "utf8");
  const sf = ts.createSourceFile(
    fullPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    fullPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const copyLiterals = new Set();
  const bilingualLiterals = new Set();
  const translatorVars = new Map(); // identifier -> namespace ("" for root)
  const translationKeys = new Set(); // full dotted paths like "nav.studio", "brand.name"
  let usesErrorCopy = false;

  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer)) {
      if (ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === "useTranslations") {
        const arg = node.initializer.arguments[0];
        const namespace = arg && ts.isStringLiteralLike(arg) ? arg.text : "";
        translatorVars.set(node.name.text, namespace);
      }
    }

    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      const fnName = ts.isIdentifier(callee) ? callee.text : null;
      if (fnName === "copy" && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        copyLiterals.add(node.arguments[0].text);
      }
      if (fnName === "errorCopy") {
        usesErrorCopy = true;
        if (node.arguments[2] && ts.isStringLiteralLike(node.arguments[2])) {
          copyLiterals.add(node.arguments[2].text);
        }
      }
      if (translatorVars.has(fnName) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        const ns = translatorVars.get(fnName);
        const key = node.arguments[0].text;
        translationKeys.add(ns ? `${ns}.${key}` : key);
      }
    }

    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "DisplayError" &&
      node.arguments?.[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      copyLiterals.add(node.arguments[0].text);
    }

    if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.initializer) && ts.isObjectLiteralExpression(node.parent)) {
      const name = unquote(node.name.getText(sf));
      const counterpart =
        name === "en"
          ? "zh"
          : name === "pose"
            ? "poseZh"
            : name.endsWith("En")
              ? `${name.slice(0, -2)}Zh`
              : undefined;
      if (
        counterpart &&
        node.parent.properties.some(
          (prop) => ts.isPropertyAssignment(prop) && unquote(prop.name.getText(sf)) === counterpart
        )
      ) {
        // Ignore locale-code maps (`{ en: "en", zh: "zh-cn" }`) and empty default pose `{ pose: "", poseZh: "" }`.
        const isNonUiLiteral =
          (name === "en" && node.initializer.text === "en") || node.initializer.text === "";
        if (!isNonUiLiteral) {
          bilingualLiterals.add(node.initializer.text);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  return { copyLiterals, bilingualLiterals, translationKeys, usesErrorCopy };
}

function extractPublicErrorMessages() {
  const fullPath = join(root, "src/i18n/errors.ts");
  const source = readFileSync(fullPath, "utf8");
  const sf = ts.createSourceFile(fullPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const messages = new Set();
  function visit(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      (node.name.text === "PUBLIC_ERRORS" || node.name.text === "PUBLIC_ERROR_CODES") &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isStringLiteralLike(prop.initializer)) {
          messages.add(prop.initializer.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return messages;
}

const PUBLIC_ERROR_MESSAGES = extractPublicErrorMessages();

/**
 * Exact reachability map from every route's client tree to its client components
 * and the config/library modules whose bilingual strings are passed into `copy(...)`.
 */
const ROUTE_REACHABILITY = {
  layout: {
    pageFiles: ["src/app/[locale]/layout.tsx"],
    clientFiles: [
      "src/components/Navbar.tsx",
      "src/components/LocaleSwitchLink.tsx",
      "src/components/Footer.tsx",
    ],
    dynamicStrings: [],
  },
  home: {
    pageFiles: ["src/app/[locale]/page.tsx"],
    clientFiles: ["src/components/HomeEntry.tsx"],
    dynamicStrings: [],
  },
  auth: {
    pageFiles: ["src/app/[locale]/auth/page.tsx"],
    clientFiles: [
      "src/components/auth/AuthForm.tsx",
      "src/components/auth/useTurnstile.tsx",
    ],
    dynamicStrings: [],
  },
  pricing: {
    pageFiles: ["src/app/[locale]/pricing/page.tsx"],
    clientFiles: [
      "src/components/pricing/PricingFromQuery.tsx",
      "src/components/pricing/PricingClient.tsx",
    ],
    dynamicStrings: [
      ...pricingModule.DEFAULT_CREDIT_PACKAGES.map((pkg) => pkg.nameEn),
      ...stylesModule.STYLE_PRESETS.map((style) => style.nameEn),
    ],
  },
  packs: {
    pageFiles: ["src/app/[locale]/packs/page.tsx"],
    clientFiles: ["src/components/packs/PacksGallery.tsx"],
    dynamicStrings: [
      "Custom",
      ...stylesModule.STYLE_PRESETS.map((style) => style.nameEn),
      ...themesModule.THEME_PACKS.map((theme) => theme.nameEn),
    ],
  },
  packView: {
    pageFiles: [
      "src/app/[locale]/packs/view/page.tsx",
      "src/app/[locale]/packs/[id]/page.tsx",
    ],
    clientFiles: [
      "src/components/exporter/PackFromQuery.tsx",
      "src/components/exporter/PackExporter.tsx",
      "src/components/exporter/StoryWorkshop.tsx",
      "src/components/exporter/PreviewBackgroundPicker.tsx",
      "src/components/exporter/PreviewError.tsx",
      "src/components/exporter/StickerPolishModal.tsx",
      "src/components/exporter/StoreAssetWorkshop.tsx",
      "src/lib/slicer/platform-specs.ts",
      "src/lib/slicer/store-assets.ts",
      "src/lib/prompt/asset-builder.ts",
    ],
    dynamicStrings: [
      ...fontsModule.CAPTION_FONT_PRESETS.map((font) => font.nameEn),
      ...stylesModule.STYLE_PRESETS.map((style) => style.nameEn),
      ...themesModule.THEME_PACKS.map((theme) => theme.nameEn),
      ...Object.values(platformSpecsModule.STORE_PLATFORM_SPECS).flatMap((spec) =>
        [
          spec.nameEn,
          spec.badgeEn,
          spec.summaryEn,
          spec.thumbnails?.labelEn,
          spec.cover?.labelEn,
          spec.icon?.labelEn,
          spec.banner?.labelEn,
          spec.rewardGuide?.labelEn,
          spec.rewardThanks?.labelEn,
        ].filter(Boolean)
      ),
    ],
  },
  studio: {
    pageFiles: ["src/app/[locale]/studio/page.tsx"],
    clientFiles: [
      "src/components/studio/StudioFromQuery.tsx",
      "src/components/studio/StudioWorkspace.tsx",
      "src/components/studio/CharacterLookbookPanel.tsx",
      "src/components/studio/GenerationProgressCard.tsx",
      "src/components/studio/StickerSlotPreview.tsx",
      "src/components/studio/SlotActionPickerModal.tsx",
      "src/lib/prompt/look-builder.ts",
      // StudioWorkspace dynamically mounts PackExporter when generation completes:
      "src/components/exporter/PackExporter.tsx",
      "src/components/exporter/StoryWorkshop.tsx",
      "src/components/exporter/PreviewBackgroundPicker.tsx",
      "src/components/exporter/PreviewError.tsx",
      "src/components/exporter/StickerPolishModal.tsx",
      "src/components/exporter/StoreAssetWorkshop.tsx",
      "src/lib/slicer/platform-specs.ts",
      "src/lib/slicer/store-assets.ts",
      "src/lib/prompt/asset-builder.ts",
    ],
    dynamicStrings: [
      ...fontsModule.CAPTION_FONT_PRESETS.flatMap((font) => [font.nameEn, font.taglineEn]),
      ...stylesModule.STYLE_PRESETS.flatMap((style) => [style.nameEn, style.taglineEn]),
      ...themesModule.THEME_CATEGORIES.map((category) => category.nameEn),
      ...themesModule.THEME_PACKS.flatMap((theme) => [
        theme.nameEn,
        theme.descriptionEn,
        ...theme.slots.flatMap((slot) => [
          slot.captionEn,
          slot.pose,
          ...slot.variants.map((variant) => variant.pose),
        ]),
      ]),
      ...Object.values(platformSpecsModule.STORE_PLATFORM_SPECS).flatMap((spec) =>
        [
          spec.nameEn,
          spec.badgeEn,
          spec.summaryEn,
          spec.thumbnails?.labelEn,
          spec.cover?.labelEn,
          spec.icon?.labelEn,
          spec.banner?.labelEn,
          spec.rewardGuide?.labelEn,
          spec.rewardThanks?.labelEn,
        ].filter(Boolean)
      ),
    ],
  },
  privacy: {
    pageFiles: ["src/app/[locale]/privacy/page.tsx"],
    clientFiles: [],
    dynamicStrings: [],
  },
  terms: {
    pageFiles: ["src/app/[locale]/terms/page.tsx"],
    clientFiles: [],
    dynamicStrings: [],
  },
};

function getByPath(object, dottedPath) {
  return dottedPath.split(".").reduce((cursor, segment) => {
    if (cursor && typeof cursor === "object" && Object.hasOwn(cursor, segment)) {
      return cursor[segment];
    }
    return undefined;
  }, object);
}

test("every route covers 100% of reachable client copy keys and useTranslations keys across all 12 locales", () => {
  const catalogs = supportedLocales.map(locale => [locale, readCatalog(locale)]);
  for (const [route, reachability] of Object.entries(ROUTE_REACHABILITY)) {
    const requiredCopyMessages = new Set(reachability.dynamicStrings);
    const requiredTranslationPaths = new Set();
    for (const file of reachability.clientFiles) {
      const req = extractClientRequirements(file);
      for (const msg of req.copyLiterals) requiredCopyMessages.add(msg);
      for (const msg of req.bilingualLiterals) {
        if (Object.hasOwn(englishCatalog.copy, copyKey(msg))) requiredCopyMessages.add(msg);
      }
      for (const tPath of req.translationKeys) requiredTranslationPaths.add(tPath);
      if (req.usesErrorCopy) {
        for (const msg of PUBLIC_ERROR_MESSAGES) requiredCopyMessages.add(msg);
      }
    }
    const requiredKeys = new Set(Array.from(requiredCopyMessages, copyKey));
    const unused = ROUTE_MESSAGE_SCOPES[route].copyKeys.filter(key => !requiredKeys.has(key));
    assert.deepEqual(unused.map(key => englishCatalog.copy[key] ?? key), [], `[${route}]: unused client messages`);

    for (const [locale, fullCatalog] of catalogs) {
      const routeMessages = pickRouteMessages(fullCatalog, route, locale);
      const fullCopy = createCopy(fullCatalog);
      const routeCopy = createCopy(routeMessages);
      const translate = createTranslator({
        locale,
        messages: routeMessages,
        onError(error) {
          throw error;
        },
      });

      // 1. Verify every useTranslations() key resolves without MISSING_MESSAGE.
      for (const dottedPath of requiredTranslationPaths) {
        const value = getByPath(routeMessages, dottedPath);
        assert.equal(
          typeof value,
          "string",
          `${locale} [${route}]: missing useTranslations key "${dottedPath}"`
        );
        const placeholders = [...new Set([...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))];
        translate(
          dottedPath,
          Object.fromEntries(placeholders.map((name) => [name, name === "credits" ? 25 : "Fixture"]))
        );
      }

      // 2. Verify every reachable catalog copy() key produces the exact same localized translation
      //    as the full locale catalog (0 silent English fallbacks!).
      for (const message of requiredCopyMessages) {
        const key = copyKey(message);
        assert.ok(Object.hasOwn(englishCatalog.copy, key), `[${route}]: uncatalogued copy ${JSON.stringify(message)}`);
        if (locale !== "en") {
          assert.equal(
            Object.hasOwn(routeMessages.copy ?? {}, key),
            true,
            `${locale} [${route}]: missing copy key ${key} for ${JSON.stringify(message)}`
          );
        } else {
          assert.equal(
            routeMessages.copy,
            undefined,
            `en [${route}]: English copy map should be omitted since createCopy() returns source text verbatim`
          );
        }
        assert.equal(
          routeCopy(message),
          fullCopy(message),
          `${locale} [${route}]: copy(${JSON.stringify(message)}) differs from full catalog`
        );
      }
    }
  }
});

test("every locale route page wires pickRouteMessages and static setRequestLocale properly", () => {
  const layoutSource = readFileSync(join(root, "src/app/[locale]/layout.tsx"), "utf8");
  assert.match(layoutSource, /pickRouteMessages\(.+,\s*"layout",\s*locale\)/);
  assert.match(layoutSource, /<NextIntlClientProvider\s+locale=\{locale\}\s+messages=\{messages\}>/);

  const nestedRoutes = [
    ["src/app/[locale]/page.tsx", "home"],
    ["src/app/[locale]/auth/page.tsx", "auth"],
    ["src/app/[locale]/pricing/page.tsx", "pricing"],
    ["src/app/[locale]/packs/page.tsx", "packs"],
    ["src/app/[locale]/packs/view/page.tsx", "packView"],
    ["src/app/[locale]/packs/[id]/page.tsx", "packView"],
    ["src/app/[locale]/studio/page.tsx", "studio"],
  ];

  for (const [relPath, scope] of nestedRoutes) {
    const source = readFileSync(join(root, relPath), "utf8");
    assert.match(source, /setRequestLocale\(locale\)/, `${relPath} must call setRequestLocale(locale) for static rendering`);
    assert.match(source, new RegExp(`pickRouteMessages\\(.+,\\s*"${scope}",\\s*locale\\)`), `${relPath} must scope messages to "${scope}"`);
    assert.match(source, /<NextIntlClientProvider\s+locale=\{locale\}\s+messages=/, `${relPath} must pass explicit locale and scoped messages`);
  }

  // Server-only pages use createCopy(await getMessages()) on the server and need no extra client provider.
  for (const relPath of ["src/app/[locale]/privacy/page.tsx", "src/app/[locale]/terms/page.tsx"]) {
    const source = readFileSync(join(root, relPath), "utf8");
    assert.match(source, /setRequestLocale\(locale\)/, `${relPath} must call setRequestLocale(locale)`);
    assert.equal(source.includes("NextIntlClientProvider"), false, `${relPath} is server-rendered and should not ship extra client messages`);
  }
});

test("route-scoped messages dramatically shrink serialized client payloads across all 12 locales", () => {
  const nonStudioRoutes = ["home", "auth", "pricing", "packs", "packView", "privacy", "terms"];

  for (const locale of supportedLocales) {
    const full = readCatalog(locale);
    const fullBytes = Buffer.byteLength(JSON.stringify(full));
    const layoutBytes = Buffer.byteLength(JSON.stringify(pickRouteMessages(full, "layout", locale)));

    assert.ok(layoutBytes < fullBytes / 20, `${locale}: layout shell (${layoutBytes}B) should be <5% of full catalog (${fullBytes}B)`);

    for (const route of nonStudioRoutes) {
      const routeBytes =
        route === "privacy" || route === "terms"
          ? 0
          : Buffer.byteLength(JSON.stringify(pickRouteMessages(full, route, locale)));
      const combined = layoutBytes + routeBytes;
      assert.ok(
        combined <= fullBytes / 5,
        `${locale} [${route}]: expected >=5x smaller payload (${combined}B vs ${fullBytes}B)`
      );
    }

    // Studio carries all interactive pose/action library + exporter strings for non-English locales,
    // and omits the redundant English copy table on `en` (>250x smaller on English!).
    const studioCombined = layoutBytes + Buffer.byteLength(JSON.stringify(pickRouteMessages(full, "studio", locale)));
    assert.ok(
      studioCombined < fullBytes,
      `${locale} [studio]: expected studio payload (${studioCombined}B) to stay smaller than full catalog (${fullBytes}B)`
    );
    if (locale === "en") {
      assert.ok(studioCombined < 500, `en [studio]: expected <500B without redundant copy table, got ${studioCombined}B`);
    }
  }
});

test("all configured ROUTE_MESSAGE_SCOPES reference valid catalog namespaces and contain no stale copy keys", () => {
  for (const [route, spec] of Object.entries(ROUTE_MESSAGE_SCOPES)) {
    for (const ns of spec.namespaces) {
      assert.ok(Object.hasOwn(englishCatalog, ns), `[${route}]: unknown namespace "${ns}"`);
    }
    for (const key of spec.copyKeys) {
      assert.ok(Object.hasOwn(englishCatalog.copy, key), `[${route}]: unknown copy key ${key}`);
    }
    const pickedEn = pickRouteMessages(englishCatalog, route);
    assert.equal(typeof pickedEn, "object");
  }
});
