import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createTranslator } from "next-intl";
import ts from "typescript";
import { getPresetCaption } from "../src/config/captions.mjs";
import { getSlotAllPoseVariants, getThemePackById } from "../src/config/themes.ts";
import { copyKey, createCopy } from "../src/i18n/copy.ts";
import { supportedLocales } from "../src/i18n/locales.ts";
import { evaluatePlatformChecklist, STORE_PLATFORM_SPECS } from "../src/lib/slicer/platform-specs.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const readCatalog = locale => JSON.parse(readFileSync(join(root, `src/messages/${locale}.json`), "utf8"));
const english = readCatalog("en");
function flatten(value, prefix = "") {
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof child === "string" ? [[path, child]] : Object.entries(flatten(child, path));
  }));
}
const sourceMessages = flatten(english);
const placeholders = value => [...new Set([...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();

for (const locale of supportedLocales) {
  test(`${locale}: catalog covers every message, preserves placeholders, and parses normal next-intl messages`, () => {
    const catalog = readCatalog(locale);
    const messages = flatten(catalog);
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(sourceMessages).sort(), `${locale}: message keys differ`);
    const translate = createTranslator({ locale, messages: catalog, onError(error) { throw error; } });
    for (const [key, value] of Object.entries(messages)) {
      if (sourceMessages[key].trim()) assert.ok(value.trim(), `${locale}.${key}: empty translation`);
      else assert.equal(value, sourceMessages[key], `${locale}.${key}: intentionally empty copy must stay empty`);
      assert.equal(value.includes("\uFFFD"), false, `${locale}.${key}: damaged Unicode`);
      const expected = placeholders(sourceMessages[key]);
      // Chinese retains the original bilingual brand title.
      if ((locale === "zh" || locale === "zh-TW") && key === "metadata.title") expected.push("brandZh");
      assert.deepEqual(placeholders(value), expected.sort(), `${locale}.${key}: interpolation differs`);
      if (!key.startsWith("copy.")) {
        translate(key, Object.fromEntries(placeholders(value).map(name => [name, name === "credits" ? 25 : "Fixture"])));
      }
    }
  });
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("literal UI copy and curated bilingual data have catalog entries without key collisions", () => {
  const known = new Map();
  function check(message, location) {
    const key = copyKey(message);
    assert.equal(english.copy[key], message, `${location}: unregistered copy ${JSON.stringify(message)}`);
    assert.ok(!known.has(key) || known.get(key) === message, `${location}: translation key collision`);
    known.set(key, message);
  }
  for (const [key, message] of Object.entries(english.copy)) {
    assert.equal(copyKey(message), key, `English catalog key does not identify its source text: ${key}`);
    check(message, `copy.${key}`);
  }
  const files = [
    ...sourceFiles(join(root, "src/components")),
    ...sourceFiles(join(root, "src/app/[locale]")),
    ...sourceFiles(join(root, "src/config")),
    join(root, "src/lib/slicer/platform-specs.ts"),
    join(root, "src/lib/slicer/store-assets.ts"),
  ];
  let literalCalls = 0;
  let curatedMessages = 0;
  for (const path of files) {
    const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    function visit(node) {
      const position = file.getLineAndCharacterOfPosition(node.getStart(file));
      const location = `${relative(root, path)}:${position.line + 1}`;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "copy" && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        const message = node.arguments[0].text;
        literalCalls++;
        check(message, location);
        const values = node.arguments[1];
        if (!values || ts.isObjectLiteralExpression(values)) {
          const supplied = values ? values.properties.filter(ts.isPropertyAssignment).map(property => property.name.getText(file).replace(/^['"]|['"]$/g, "")) : [];
          for (const name of placeholders(message)) assert.ok(supplied.includes(name), `${location}: missing interpolation value ${name}`);
        }
      }
      if (ts.isPropertyAssignment(node) && ts.isStringLiteralLike(node.initializer) && ts.isObjectLiteralExpression(node.parent)) {
        const name = node.name.getText(file).replace(/^['"]|['"]$/g, "");
        const counterpart = name === "en" ? "zh" : name === "pose" ? "poseZh" : name.endsWith("En") ? `${name.slice(0, -2)}Zh` : undefined;
        if (counterpart && node.parent.properties.some(property => ts.isPropertyAssignment(property) && property.name.getText(file).replace(/^['"]|['"]$/g, "") === counterpart)) {
          curatedMessages++;
          check(node.initializer.text, location);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  assert.ok(literalCalls > 300, "expected the full UI copy surface to be inspected");
  assert.ok(curatedMessages > 500, "expected presets, poses, captions, and platform labels to be inspected");
});

test("care and reaction packs match library captions and fit the localized pose editor", () => {
  for (const locale of supportedLocales) {
    const copy = createCopy(readCatalog(locale));
    for (const themeId of ["reaction-faces", "family-check-in", "comfort-cheer"]) {
      const theme = getThemePackById(themeId);
      for (const slot of theme.slots) {
        assert.equal(copy(slot.captionEn), getPresetCaption(slot, locale), `${locale}: ${slot.captionEn}`);
        for (const variant of getSlotAllPoseVariants(slot)) {
          assert.ok(copy(variant.pose).length <= 60, `${locale}: ${variant.pose}`);
        }
      }
    }
  }
});

test("localized sticker controls keep scale, sequence and different directions distinguishable", () => {
  for (const locale of supportedLocales) {
    const copy = createCopy(readCatalog(locale));
    // The same preview is also used for the rectangular LINE icon.
    for (const key of ["1:1 icon", "Inspect encoded file (1:1)"]) {
      assert.match(copy(key), /1\s*[:：]\s*1/, `${locale}: ${key}`);
    }
    assert.match(copy("Polish sticker #{value0}", { value0: 16 }), /16/, locale);
    for (const labels of [
      ["Shift X", "Shift Y"], ["Head Focus", "Full Center"], ["Light", "Dark", "Grid", "Chat"],
      ["Black", "White", "Blue"], ["Pop", "Pill", "Yellow"], ["Top", "Bottom"],
      ["Auto Match", "Rounded Cute", "Bold Pop", "Handwritten Marker", "Brush Ink", "Pixel Arcade"],
    ]) {
      const names = labels.map(key => copy(key).trim());
      assert.equal(new Set(names).size, names.length, `${locale}: ${names.join(", ")}`);
    }
  }
});

test("clipboard hints name the Copy button and distinguish pasting from sending", () => {
  for (const locale of supportedLocales) {
    const copy = createCopy(readCatalog(locale));
    const tip = copy("Tip: Click Copy on any card to paste straight into chat.");
    const fallback = copy("Clipboard image copy is not supported in this browser; please download instead.");
    assert.ok(tip.includes(copy("Copy")), locale);
    assert.doesNotMatch(fallback, /aus der Zwischenablage|del portapapeles|du presse-papiers|da área de transferência/i);
    if (locale === "zh" || locale === "zh-TW") {
      assert.match(tip, /粘贴|貼上/);
      assert.doesNotMatch(tip, /Ctrl|发送|發送/);
      assert.match(fallback, /下载|下載/);
      assert.doesNotMatch(fallback, /长按|長按/);
    }
  }
});

test("WhatsApp badges and summaries include the exact 100 KB sticker limit", () => {
  const { badgeEn, badgeZh, summaryEn, stickerMaxBytes } = STORE_PLATFORM_SPECS.whatsapp;
  assert.equal(stickerMaxBytes, 100 * 1024);
  assert.equal(badgeZh, "WebP ≤100KB");
  const localizedLimits = { ar: /بحد أقصى 100 كيلوبايت/, ko: /100KB 이하/ };
  for (const locale of supportedLocales) {
    const copy = createCopy(readCatalog(locale));
    const limit = localizedLimits[locale] ?? /≤\s*100\s*K[Bo]/;
    assert.match(copy(badgeEn), limit, locale);
    assert.match(copy(summaryEn), limit, locale);
  }
});

test("Arabic export labels use words for upper limits so RTL mirroring cannot reverse them", () => {
  const copy = createCopy(readCatalog("ar"));
  const specs = STORE_PLATFORM_SPECS;
  for (const { id, stickerMaxBytes } of Object.values(specs)) {
    const items = evaluatePlatformChecklist({ platform: id, stickerCount: 16, removeBackground: true }, copy);
    const target = items.find(item => item.id === "size").labelEn;
    assert.ok(target.includes(`بحد أقصى ${stickerMaxBytes / 1024} كيلوبايت`), target);
    assert.doesNotMatch(target, /[<>≤≥]/);
  }

  const appreciation = "JPG/GIF/PNG ≤500KB · Match sticker style · No unrelated content";
  for (const message of [appreciation, ...Object.values(specs).map(spec => spec.summaryEn)]) {
    const limits = [...message.matchAll(/≤(\d+)KB/g)].map(match => match[1]);
    const label = copy(message);
    assert.deepEqual([...label.matchAll(/بحد أقصى (\d+) كيلوبايت/g)].map(match => match[1]), limits, message);
    assert.doesNotMatch(label, /[<>≤≥]/);
  }
  for (const message of [specs.slack.badgeEn, specs.slack.summaryEn]) {
    assert.match(copy(message), /أقل من 128 كيلوبايت/);
  }
});

test("Hindi price labels spell out credits instead of interpreting cr as crore", () => {
  const copy = createCopy(readCatalog("hi"));
  assert.match(copy("Generate AI Cover ({value0} cr)", { value0: 5 }), /5 क्रेडिट/);
  for (const message of Object.values(english.copy)) {
    const prices = [...message.matchAll(/\{(value\d+)\} cr\b/g)];
    if (!prices.length) continue;
    const amounts = Object.fromEntries(prices.map(([, key], index) => [key, 7 + index]));
    const label = copy(message, amounts);
    assert.doesNotMatch(label, /करोड़/, message);
    for (const cost of Object.values(amounts)) assert.ok(label.includes(`${cost} क्रेडिट`), message);
  }
});

test("copy interpolation preserves user text and substitutes values without treating them as templates", () => {
  const message = "Download {count} stickers for {name}";
  const copy = createCopy({ copy: { [copyKey(message)]: "{name}: {count} ステッカーを保存" } });
  assert.equal(copy(message, { count: 16, name: "My {count} character" }), "My {count} character: 16 ステッカーを保存");
  assert.equal(copy("My own caption {with braces} 🌍"), "My own caption {with braces} 🌍");
  assert.equal(createCopy({})("Uncatalogued text"), "Uncatalogued text");
});
