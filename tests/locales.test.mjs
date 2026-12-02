import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as localeUtils from "../src/i18n/locales.ts";
import publicRoutes from "../cloudflare/public-routes.json" with { type: "json" };

const { defaultLocale, supportedLocales, getLocaleDirection, matchLocale, preferredLocale, extractLocalePrefix } = localeUtils;
const request = headers => new Request("https://sticker.example/studio", { headers });

test("regional preferences resolve to supported scripts without confusing simplified and traditional Chinese", () => {
  for (const [input, expected] of [
    ["en-US", "en"], ["es-MX", "es"], ["pt-BR", "pt"], ["fr-CA", "fr"],
    ["zh-CN", "zh"], ["zh-SG", "zh"], ["zh-TW", "zh-TW"], ["zh-HK", "zh-TW"],
    ["zh-Hant", "zh-TW"], ["zh-Hans-HK", "zh"], ["ja-JP", "ja"], ["ar-EG", "ar"],
    ["hi-IN", "hi"], ["id-ID", "id"], ["unknown", undefined], ["*", undefined], ["", undefined],
  ]) assert.equal(matchLocale(input), expected, input);
  assert.equal(defaultLocale, "en");
  assert.equal(supportedLocales.length, 12);
  assert.equal(getLocaleDirection("ar"), "rtl");
  for (const locale of supportedLocales.filter(value => value !== "ar")) assert.equal(getLocaleDirection(locale), "ltr");
});

test("an explicit language preference wins, while invalid cookies and browser preferences safely fall back", () => {
  for (const locale of supportedLocales) {
    assert.equal(preferredLocale(request({ cookie: `session=fixture; NEXT_LOCALE=${locale}; theme=light`, "accept-language": "ja" })), locale);
  }
  assert.equal(preferredLocale(request({ "accept-language": "fr;q=0.4,ja-JP;q=0.9,en;q=0.7" })), "ja");
  assert.equal(preferredLocale(request({ "accept-language": "fr;q=0,de;q=broken,ko;q=0.8" })), "ko");
  assert.equal(preferredLocale(request({ "accept-language": "fr;q=2,de;q=-1,es;q=0.8" })), "es");
  assert.equal(preferredLocale(request({ "accept-language": "ja;q=0.5,fr;q=0.5" })), "ja");
  assert.equal(preferredLocale(request({ cookie: "NEXT_LOCALE=__proto__", "accept-language": "zh-Hant-HK" })), "zh-TW");
  assert.equal(preferredLocale(request({ cookie: "NEXT_LOCALE=xx", "accept-language": "xx,sv;q=0.8" })), "en");
  assert.equal(preferredLocale(request({})), "en");
});

test("locale links preserve the path and reject unrelated route prefixes", () => {
  for (const locale of supportedLocales) {
    assert.deepEqual(extractLocalePrefix(`/${locale}/studio`), { locale, pathname: "/studio" });
    assert.deepEqual(extractLocalePrefix(`/${locale}`), { locale, pathname: "/" });
  }
  assert.deepEqual(extractLocalePrefix("/zh-tw/packs/view"), { locale: "zh-TW", pathname: "/packs/view" });
  for (const path of ["/english/studio", "/france", "/api/credits", "/unknown", "/"]) {
    assert.equal(extractLocalePrefix(path), undefined);
  }
});

// Exercise the real Worker dispatch with an isolated asset binding; never call production.
const staticRoutes = Object.fromEntries(supportedLocales.flatMap(locale => publicRoutes.pages.map(page => [`/${locale}${page}`, `/__pages/${locale}${page}`])));
const source = readFileSync(new URL("../cloudflare/worker.js", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
const module = { exports: {} };
compileFunction(compiled, ["require", "module", "exports"])(id => {
  if (id === "../.open-next/static-routes.json") return staticRoutes;
  if (id === "./public-routes.json") return publicRoutes;
  if (id === "../src/i18n/locales.ts") return localeUtils;
  if (id === "./media.js") return { serveMedia: () => { throw new Error("Media must not be used by locale tests"); } };
  throw new Error(`Unexpected Worker dependency: ${id}`);
}, module, module.exports);
const worker = module.exports.default;

test("all public routes serve the selected locale privately, including RSC and HEAD requests", async () => {
  for (const locale of supportedLocales) {
    for (const page of publicRoutes.pages) {
      const observed = [];
      const env = { ASSETS: { fetch: async req => { observed.push(req); return new Response("fixture", { headers: { "Cache-Control": "public,max-age=3600" } }); } } };
      const response = await worker.fetch(new Request(`https://sticker.example${page || "/"}?fixture=1`, { headers: { Cookie: `NEXT_LOCALE=${locale}` } }), env, {});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Sticker-Locale"), locale);
      assert.equal(response.headers.get("Content-Language"), locale);
      assert.match(response.headers.get("Vary"), /Cookie, Accept-Language, RSC/);
      assert.match(response.headers.get("Cache-Control"), /private/);
      assert.equal(new URL(observed[0].url).pathname, `/__pages/${locale}${page}.html`);
      assert.equal(new URL(observed[0].url).search, "");
      assert.equal(observed[0].headers.get("cookie"), null);
    }
  }
  for (const method of ["GET", "HEAD"]) {
    let assetRequest;
    const response = await worker.fetch(new Request("https://sticker.example/studio?_rsc=fixture", { method, headers: { RSC: "1", "Accept-Language": "ar-EG" } }), {
      ASSETS: { fetch: async req => { assetRequest = req; return new Response(method === "HEAD" ? null : "fixture"); } },
    }, {});
    assert.match(response.headers.get("Content-Type"), /text\/x-component/);
    assert.equal(new URL(assetRequest.url).pathname, "/__pages/ar/studio.rsc");
    assert.equal(assetRequest.method, method);
  }
});

test("prefixed links persist each language and retain query parameters and legacy pack identifiers", async () => {
  for (const locale of supportedLocales) {
    const response = await worker.fetch(new Request(`https://sticker.example/${locale}/studio?style=pixel-retro`), {}, {});
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("Location"), "https://sticker.example/studio?style=pixel-retro");
    assert.ok(response.headers.get("Set-Cookie").includes(`NEXT_LOCALE=${locale};`));
    assert.match(response.headers.get("Cache-Control"), /private/);
  }
  const legacy = await worker.fetch(new Request("https://sticker.example/ja/packs/pack-123?source=library"), {}, {});
  const location = new URL(legacy.headers.get("Location"));
  assert.equal(location.pathname, "/packs/view");
  assert.equal(location.searchParams.get("id"), "pack-123");
  assert.equal(location.searchParams.get("source"), "library");
});
