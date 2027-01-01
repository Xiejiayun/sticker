import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { launchBrowser } from "./launch-browser.mjs";
import { getLookExploreCreditCost } from "../src/config/pricing.ts";
import { STYLE_PRESETS } from "../src/config/styles.ts";
import { THEME_PACKS } from "../src/config/themes.ts";
import { getLocaleDirection, supportedLocales } from "../src/i18n/locales.ts";
import { createCopy } from "../src/i18n/copy.ts";
import { studioDraftKey } from "../src/lib/studio-draft.ts";

const origin = new URL(process.env.LOCALIZATION_UI_ORIGIN || process.env.HOME_UI_ORIGIN || "http://127.0.0.1:4387");
assert.ok(origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname), "Use a loopback preview");

async function blockServices(page) {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: null });
    if (url.origin !== origin.origin || route.request().method() !== "GET" || url.pathname.startsWith("/api/")) return route.abort();
    return route.continue();
  });
}

async function viewportLayout(page) {
  return page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const content = document.documentElement.scrollWidth;
    const overflowing = content > viewport
      ? [...document.body.querySelectorAll("*")].flatMap(element => {
        const bounds = element.getBoundingClientRect();
        if (!bounds.width || !bounds.height || (bounds.left >= 0 && bounds.right <= viewport)) return [];
        return [{
          tag: element.tagName,
          class: element.getAttribute("class"),
          left: bounds.left,
          right: bounds.right,
          width: bounds.width,
        }];
      }).slice(0, 8)
      : [];
    return { viewport, content, direction: getComputedStyle(document.body).direction, overflowing };
  });
}

async function arrowDirection(container) {
  return container.locator(".lucide-arrow-left, .lucide-arrow-right").first().evaluate(icon => {
    const direction = icon.classList.contains("lucide-arrow-left") ? -1 : 1;
    return direction * Math.sign(icon.getScreenCTM().a);
  });
}

test("static controls wait for hydration before accepting the first interaction", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  await blockServices(page);
  let release = Promise.withResolvers();
  await page.route("**/_next/static/chunks/**", async route => {
    if (route.request().resourceType() === "script") await release.promise;
    return route.fallback();
  });
  const target = new URL("/auth?from=studio#sign-in", origin);
  const select = page.locator("header select");
  const menu = page.getByRole("button", { name: "Open menu" });
  const signIn = page.getByRole("button", { name: "Continue with Google" });
  try {
    await page.goto(target.href, { waitUntil: "commit" });
    await signIn.waitFor();
    for (const control of [menu, signIn, select]) {
      assert.equal(await control.isDisabled(), true);
      assert.equal(await control.getAttribute("autocomplete"), "off");
    }
    assert.equal(await page.locator('main a[href="/terms"]').count(), 1);
    assert.equal(await select.inputValue(), "en");
  } finally {
    release.resolve();
  }
  await signIn.and(page.locator(":enabled")).waitFor();
  await menu.click();
  await page.getByRole("navigation", { name: "Mobile navigation" }).waitFor();
  await page.getByRole("button", { name: "Close menu" }).click();
  // Inspect Firefox's restored form state before React can correct it.
  release = Promise.withResolvers();
  try {
    await Promise.all([page.waitForNavigation({ waitUntil: "commit" }), select.selectOption("zh")]);
    await page.locator('html[lang="zh"] main button').waitFor();
    assert.equal(await select.inputValue(), "zh");
    assert.equal(await select.isDisabled(), true);
    assert.equal(await page.locator("header button[aria-expanded]").isDisabled(), true);
    assert.equal(await page.locator("main button").isDisabled(), true);
  } finally {
    release.resolve();
  }
  await page.waitForLoadState("domcontentloaded");
  await page.locator('html[lang="zh"] header select:enabled').waitFor();
  await page.locator('header button[aria-expanded]:enabled').waitFor();
  await page.locator("main button:enabled").waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"), "zh");
  assert.equal(await select.inputValue(), "zh");
  assert.equal((await page.context().cookies()).find(cookie => cookie.name === "NEXT_LOCALE")?.value, "zh");
  assert.equal(page.url(), target.href);
});

test("public links wait for intent even when the menu or footer appears", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block", viewport: { width: 390, height: 720 } });
  await blockServices(page);
  const routes = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.searchParams.has("_rsc")) routes.push(url.pathname);
  });

  await page.goto(new URL("/terms", origin).href);
  await page.getByRole("button", { name: "Open menu" }).click();
  const menu = page.getByRole("navigation", { name: "Mobile navigation" });
  await menu.waitFor();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(routes, []);
  await menu.locator('a[href="/packs"]').evaluate(link => {
    link.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await menu.waitFor({ state: "detached" });
  const privacy = page.locator('footer a[href="/privacy"]');
  await privacy.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  assert.deepEqual(routes, []);

  const [prefetch] = await Promise.all([
    page.waitForRequest(request => new URL(request.url()).pathname === "/privacy"),
    privacy.hover(),
  ]);
  assert.equal(prefetch.isNavigationRequest(), false);
  await privacy.press("Enter");
  await page.waitForURL(new URL("/privacy", origin).href);
  await page.waitForLoadState("networkidle");
  assert.deepEqual(routes, ["/privacy"]);

  await page.goto(new URL("/auth", origin).href);
  const terms = page.locator('main a[href="/terms"]');
  await terms.waitFor();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(routes, ["/privacy"]);
  await Promise.all([
    page.waitForRequest(request => new URL(request.url()).pathname === "/terms"),
    terms.focus(),
  ]);
  assert.deepEqual(routes, ["/privacy", "/terms"]);
  assert.deepEqual(errors, []);
});

test("guest sign-in links wait for intent and share the request with navigation", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block", viewport: { width: 390, height: 844 }, hasTouch: true });
  await blockServices(page);
  const isAuthRequest = request => new URL(request.url()).pathname === "/auth";
  let reads = 0;
  page.on("request", request => {
    if (isAuthRequest(request)) reads++;
  });

  for (const [path, selector, action] of [
    ["/terms", "header", "hover"],
    ["/privacy", "header", "click"],
    ["/packs/view?id=11111111-2222-4333-8444-555555555555", "main", "focus"],
    ["/packs", "main", "tap"],
  ]) {
    reads = 0;
    await page.goto(new URL(path, origin).href);
    const link = page.locator(`${selector} a[href="/auth"]`);
    await link.waitFor();
    await page.waitForLoadState("networkidle");
    assert.equal(reads, 0, `Unexpected login prefetch on ${path}`);
    if (action === "tap") {
      await link.tap();
    } else if (action === "click") {
      await link.click();
    } else {
      const [prefetch] = await Promise.all([
        page.waitForRequest(isAuthRequest, { timeout: 5000 }),
        action === "hover" ? link.hover() : link.focus(),
      ]);
      assert.equal(prefetch.isNavigationRequest(), false);
      await link.press("Enter");
    }
    await page.waitForURL(new URL("/auth", origin).href);
    await page.getByRole("button", { name: "Continue with Google" }).waitFor();
    if (action === "click") await page.waitForLoadState("networkidle");
    assert.equal(reads, 1, `Unexpected request count after ${action}`);
    await page.mouse.move(0, 0);
  }
});

test("primary home creation controls stay inside the text column at enlarged sizes", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 740 } });
  await blockServices(page);
  for (const locale of ["de", "fr", "ar"]) {
    const messages = JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8"));
    await page.goto(new URL(`/${locale}`, origin).href);
    const action = page.getByRole("link", { name: messages.hero.ctaPrimary, exact: true });
    await action.waitFor();
    assert.equal(await action.getAttribute("href"), "/studio");
    await page.evaluate(() => document.fonts.ready);
    let previousTitleSize = 0;
    for (const size of [100, 115, 120, 150, 200]) {
      await action.blur();
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; }, size);
      // Leave part of the button in view so native focus may decide not to scroll.
      if (size === 115) await action.evaluate(el => {
        const top = document.querySelector("header").getBoundingClientRect().bottom;
        window.scrollBy(0, el.getBoundingClientRect().top - top + el.clientHeight / 2);
      });
      await action.focus();
      assert.equal(await arrowDirection(action), getLocaleDirection(locale) === "rtl" ? -1 : 1);
      const { titleSize, ...state } = await action.evaluate(el => {
        const title = el.closest("section").querySelector("h1");
        const titleSize = Number.parseFloat(getComputedStyle(title).fontSize);
        const column = title.parentElement;
        const outer = column.getBoundingClientRect();
        const icons = [...column.querySelectorAll("svg")];
        const groups = icons.map(icon => icon.parentElement);
        const fits = groups.every(group => {
          const box = group.getBoundingClientRect();
          return box.left >= outer.left - 1 && box.right <= outer.right + 1 &&
            group.scrollWidth <= group.clientWidth + 1 && group.scrollHeight <= group.clientHeight + 1;
        });
        const square = icons.every(icon => {
          const r = icon.getBoundingClientRect();
          return r.width >= 12 && Math.abs(r.width - r.height) < 1;
        });
        const r = el.getBoundingClientRect();
        return { titleSize, icons: icons.length, fits, square, focused: document.activeElement === el &&
          r.top >= document.querySelector("header").getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight + 1 &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
      });
      assert.ok(titleSize > previousTitleSize, `Title shrank in ${locale} at ${size}%`);
      previousTitleSize = titleSize;
      assert.deepEqual(state, { icons: 3, fits: true, square: true, focused: true }, `${locale} at ${size}%`);
    }
    await action.press("Enter");
    await page.getByTestId("studio-stage-1").waitFor();
  }
});

test("home samples keep nine readable images and captions at mobile and desktop text sizes", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block" });
  await blockServices(page);
  for (const locale of ["en", "fr", "ar"]) {
    await page.goto(new URL(`/${locale}`, origin).href);
    const images = page.locator("main section").first().locator("img");
    await images.first().waitFor();
    assert.equal(await images.count(), 9);
    await images.evaluateAll(list => Promise.all(list.map(img => img.decode())));
    await page.evaluate(() => document.fonts.ready);
    for (const [width, size] of [[320, 100], [320, 200], [1280, 100]]) {
      await page.setViewportSize({ width, height: 740 });
      const result = await images.evaluateAll((list, size) => {
        document.documentElement.style.fontSize = size + "%";
        const fits = (el, box) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.left >= box.left - 1 && r.right <= box.right + 1 &&
            r.top >= box.top - 1 && r.bottom <= box.bottom + 1 &&
            el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
        };
        const grid = list[0].parentElement.parentElement;
        const header = grid.previousElementSibling;
        const samples = list.every(img => {
          const cell = img.parentElement.getBoundingClientRect();
          const label = img.nextElementSibling;
          const a = img.getBoundingClientRect();
          const b = label.getBoundingClientRect();
          return img.alt && img.alt === label.textContent && a.width >= 48 && Math.abs(a.height - a.width) <= 1 &&
            fits(img, cell) && fits(label, cell) && (a.bottom <= b.top || a.right <= b.left || b.right <= a.left);
        });
        return {
          samples,
          badges: [...header.children].every(el => fits(el, header.getBoundingClientRect())),
          columns: new Set(list.map(img => img.parentElement.getBoundingClientRect().x)).size,
        };
      }, size);
      const context = `${locale} at ${width}px, ${size}%`;
      assert.ok(result.samples && result.badges, context);
      if (size === 100) assert.equal(result.columns, 3, context);
    }
  }
});

test("the sample card keeps its full invitation and studio link usable as text grows", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 740 } });
  await blockServices(page);
  for (const locale of ["en", "de", "ar"]) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}`, origin).href);
    const link = page.getByRole("link", { name: copy("Try it"), exact: true });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), "/studio");
    await page.evaluate(() => document.fonts.ready);
    for (const size of [100, 200]) {
      await link.blur();
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; }, size);
      await link.focus();
      const state = await link.evaluate(el => {
        const strip = el.parentElement;
        const box = strip.getBoundingClientRect();
        const message = strip.querySelector("p");
        const fits = [message, strip.querySelector("svg"), el].every(item => {
          const r = item.getBoundingClientRect();
          return r.width > 0 && r.left >= box.left && r.right <= box.right &&
            item.scrollWidth <= item.clientWidth + 1 && item.scrollHeight <= item.clientHeight + 1;
        });
        const r = el.getBoundingClientRect();
        return { text: message.textContent, fits, reachable: document.activeElement === el &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
      });
      assert.deepEqual(state, {
        text: copy("Turn a photo or idea into your own sticker pack"), fits: true, reachable: true,
      }, `${locale}, ${size}%`);
    }
    await link.press("Enter");
    await page.getByTestId("studio-stage-1").waitFor();
  }
});

test("home theme cards keep titles, categories and six captions in bounds as text grows", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block" });
  await blockServices(page);
  for (const locale of ["fr", "ja", "ar"]) {
    await page.goto(new URL(`/${locale}`, origin).href);
    const cards = page.locator('main a[href^="/studio?theme="]');
    await cards.first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.deepEqual(
      await cards.evaluateAll(links => links.map(link => link.getAttribute("href")).sort()),
      THEME_PACKS.map(theme => `/studio?theme=${theme.id}`).sort(),
    );
    for (const [width, size] of [[320, 200], [640, 150], [1024, 150], [1280, 100]]) {
      await page.setViewportSize({ width, height: 740 });
      const result = await cards.evaluateAll((links, size) => {
        document.documentElement.style.fontSize = size + "%";
        const overflow = links.filter(link => {
          const box = link.getBoundingClientRect();
          const title = link.querySelector("h3");
          const description = link.querySelector("p");
          const fields = [title, ...link.querySelectorAll("span")];
          return link.scrollWidth > link.clientWidth + 1 || !title.nextElementSibling?.textContent.trim() ||
            link.lastElementChild.children.length !== 6 ||
            title.parentElement.clientWidth < 6 * parseFloat(getComputedStyle(title).fontSize) ||
            description.clientHeight > 2 * parseFloat(getComputedStyle(description).lineHeight) + 1 ||
            fields.some(field => {
              const r = field.getBoundingClientRect();
              return !field.textContent.trim() || !r.width || r.left < box.left - 1 || r.right > box.right + 1 ||
                field.scrollWidth > field.clientWidth + 1;
            });
        });
        return {
          overflow: overflow.map(link => link.getAttribute("href")),
          columns: new Set(links.map(link => link.getBoundingClientRect().x)).size,
        };
      }, size);
      const context = `${locale} at ${width}px, ${size}%`;
      assert.deepEqual(result.overflow, [], context);
      if (width === 1280) assert.equal(result.columns, 3, context);
      const layout = await viewportLayout(page);
      assert.equal(layout.content, layout.viewport, context);
    }
  }
});

test("all languages can be selected and persist across refresh and navigation without mobile overflow", async suite => {
  const browser = await launchBrowser(suite);
  const context = await browser.newContext({ locale: "en-US", serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await blockServices(page);
  const errors = [];
  page.on("console", message => { if (/MISSING_MESSAGE|INVALID_MESSAGE|FORMATTING_ERROR/.test(message.text())) errors.push(message.text()); });
  const target = new URL("/?style=pixel-retro&theme=office-worker#examples", origin);

  for (const locale of supportedLocales) {
    await suite.test(locale, async () => {
      const messages = JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8"));
      await page.goto(target.href);
      const select = page.locator("header select");
      assert.equal(await select.locator("option").count(), supportedLocales.length);
      if (await select.inputValue() !== locale) {
        await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), select.selectOption(locale)]);
      }
      const create = page.getByRole("link", { name: messages.hero.ctaPrimary, exact: true });
      await create.waitFor();
      const forward = getLocaleDirection(locale) === "rtl" ? -1 : 1;
      assert.equal(await arrowDirection(create), forward);
      const themeLinks = page.locator('main a[href^="/studio?theme="]');
      assert.equal(await themeLinks.count(), THEME_PACKS.length);
      const title = messages.themesSection.title.replace("{count}", String(THEME_PACKS.length));
      assert.ok(title.includes(String(THEME_PACKS.length)));
      assert.equal(await page.getByRole("heading", { name: title, exact: true }).count(), 1);
      assert.equal(await page.locator("html").getAttribute("lang"), locale);
      assert.equal(await page.locator("html").getAttribute("dir"), getLocaleDirection(locale));
      assert.equal(new URL(page.url()).search, target.search);
      assert.equal(new URL(page.url()).hash, target.hash);
      assert.equal(await select.inputValue(), locale);
      if (locale !== "en") assert.equal((await context.cookies()).find(cookie => cookie.name === "NEXT_LOCALE")?.value, locale);

      const layout = await viewportLayout(page);
      assert.equal(layout.content, layout.viewport, `${locale}: mobile homepage overflows: ${JSON.stringify(layout.overflowing)}`);
      assert.equal(layout.direction, getLocaleDirection(locale));

      await page.reload();
      await create.waitFor();
      assert.equal(await page.locator("html").getAttribute("lang"), locale);
      await page.locator('footer a[href="/privacy"]').click();
      await page.waitForURL(new URL("/privacy", origin).href);
      const home = page.getByRole("link", { name: createCopy(messages)("Back to Home"), exact: true });
      assert.equal(await arrowDirection(home), -forward);
      assert.equal(await page.locator("html").getAttribute("lang"), locale);
      assert.equal(await page.locator("header select").inputValue(), locale);
    });
  }
  assert.deepEqual(errors, [], "the browser must not report missing or invalid translations");
});

test("browser regions choose the right script and Arabic critical pages use RTL", async suite => {
  const browser = await launchBrowser(suite);
  for (const [browserLocale, locale] of [["zh-HK", "zh-TW"], ["pt-BR", "pt"], ["ar-EG", "ar"], ["sv-SE", "en"]]) {
    await suite.test(browserLocale, async scenario => {
      const page = await browser.newPage({ locale: browserLocale, serviceWorkers: "block", viewport: { width: 390, height: 844 } });
      scenario.after(() => page.close());
      await blockServices(page);
      for (const path of locale === "ar" ? ["/auth", "/studio", "/packs"] : ["/auth"]) {
        await page.goto(new URL(path, origin).href);
        await page.locator("main h1").first().waitFor();
        assert.equal(await page.locator("html").getAttribute("lang"), locale);
        assert.equal(await page.locator("html").getAttribute("dir"), getLocaleDirection(locale));
        const layout = await viewportLayout(page);
        assert.equal(layout.content, layout.viewport, `${locale}${path}: mobile content overflows: ${JSON.stringify(layout.overflowing)}`);
      }
    });
  }
});

test("Studio balance and guest entry fit the heading at 200% without splitting the amount", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  const user = { id: "studio-balance", name: "Layout Tester" };
  const balance = 2147483647;
  let signedIn = true;
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: signedIn ? { user, session: { userId: user.id } } : null }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance } }));

  for (const locale of ["en", "zh", "ar", "fr"]) {
    signedIn = locale !== "fr";
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    const control = signedIn
      ? page.getByTestId("studio-credit-balance").filter({ hasText: String(balance) })
      : page.getByRole("main").getByRole("link", { name: copy("Sign In to Create"), exact: true });
    await control.waitFor();
    await page.addStyleTag({ content: "html { font-size: 200%; scrollbar-gutter: stable } main { font-family: Verdana, system-ui, sans-serif }" });
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await control.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const heading = el.parentElement.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      return bounds.left >= heading.left - 1 && bounds.right <= heading.right + 1 &&
        el.scrollWidth <= el.clientWidth && [...range.getClientRects()].every(r =>
          r.left >= bounds.left - 1 && r.right <= bounds.right + 1);
    }), locale);
    if (signedIn) {
      assert.equal(await control.textContent(), copy("Credits: ") + balance);
      const amount = control.getByText(String(balance), { exact: true });
      assert.ok(await amount.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return getComputedStyle(el).direction === "ltr" && range.getClientRects().length === 1;
      }), locale);
    } else {
      assert.equal(await control.getAttribute("href"), "/auth");
    }
  }
});

test("Studio photo and description controls fit narrow cards with enlarged text", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  await blockServices(page);
  const photo = await readFile(new URL("../public/styles/doodle-meme.webp", import.meta.url));
  for (const locale of ["de", "fr", "ar"]) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    const prompt = page.locator("#studio-prompt");
    await prompt.fill("A".repeat(600));
    const card = page.locator("section").filter({ has: prompt });
    const add = card.getByRole("button", { name: copy("Add Photo"), exact: true });
    await card.locator('input[type="file"]').setInputFiles({ name: "sample.webp", mimeType: "image/webp", buffer: photo });
    await card.getByText(copy("Please sign in before uploading photos"), { exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, size] of [[320, 100], [320, 200], [1024, 200]]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(scale => { document.documentElement.style.fontSize = scale + "%"; }, size);
      const context = `${locale} ${width}px ${size}%`;
      const layout = await card.evaluate(section => {
        const box = section.getBoundingClientRect();
        const controls = [...section.querySelectorAll("label, button, textarea, a")];
        const counters = [...section.querySelectorAll("label + span")];
        return {
          fits: section.scrollWidth <= section.clientWidth && controls.every(control => {
            const rect = control.getBoundingClientRect();
            return rect.width > 0 && rect.left >= box.left && rect.right <= box.right;
          }),
          counts: counters.filter(counter => counter.clientHeight <= parseFloat(getComputedStyle(counter).lineHeight) + 1)
            .map(counter => counter.textContent),
        };
      });
      assert.deepEqual(layout, { fits: true, counts: ["0 / 4", "600 / 600"] }, context);
      const bounds = await add.boundingBox();
      assert.ok(bounds.width >= 48 && bounds.height >= 48, context);
      const { content, viewport } = await viewportLayout(page);
      assert.equal(content, viewport, context);
    }
  }
});

test("Studio photo roles have room for the longest localized option", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  const user = { id: "photo-fixture", name: "Photo Tester", email: "photo@example.invalid" };
  await blockServices(page);
  await page.route("**/api/auth/get-session", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
  await page.route("**/api/credits", route => route.fulfill({ json: { balance: 10 } }));
  await page.route("**/api/uploads/presign", route => route.fulfill({ status: 503, json: {} }));
  await page.goto(new URL("/fr/studio", origin).href);
  await page.getByTestId("studio-credit-balance").waitFor();
  const card = page.getByTestId("studio-stage-1");
  const photo = await readFile(new URL("../public/styles/doodle-meme.webp", import.meta.url));
  await card.locator('input[type="file"]').setInputFiles({ name: "sample.webp", mimeType: "image/webp", buffer: photo });
  const group = card.getByRole("group");
  await group.getByRole("alert").waitFor();
  const role = group.getByRole("combobox");
  await role.selectOption("pet");
  await page.evaluate(() => document.fonts.ready);
  for (const size of [100, 200]) {
    await page.evaluate(scale => { document.documentElement.style.fontSize = scale + "%"; }, size);
    const fits = await role.evaluate(select => {
      const width = select.getBoundingClientRect().width;
      select.style.width = "max-content";
      const intrinsic = select.getBoundingClientRect().width;
      select.style.removeProperty("width");
      const container = select.closest("section");
      return width >= intrinsic - 1 && container.scrollWidth <= container.clientWidth;
    });
    assert.ok(fits, `French photo role at ${size}%`);
    assert.equal(await role.inputValue(), "pet");
  }
});

test("Studio names style previews in the current language and exposes both selections", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block" });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  for (const locale of ["en", "zh", "ar"]) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}/studio?style=doodle-meme`, origin).href);
    const stage = page.getByTestId("studio-stage-1");
    const filters = stage.getByRole("group", { name: copy("Style category filter") });
    const all = filters.getByRole("button", { name: copy("All ({value0})", { value0: STYLE_PRESETS.length }), exact: true });
    const illustration = filters.getByRole("button", { name: copy("Illustration"), exact: true });
    await filters.waitFor();
    assert.equal(await all.getAttribute("aria-pressed"), "true");
    assert.equal(await illustration.getAttribute("aria-pressed"), "false");
    for (const style of STYLE_PRESETS) {
      const name = copy(style.nameEn);
      const card = stage.getByRole("button", { name, exact: true });
      assert.equal(await card.getAttribute("aria-pressed"), String(style.id === "doodle-meme"), name);
      assert.equal(await card.locator("img").getAttribute("alt"), copy("{value0} style preview", { value0: name }));
      assert.equal(await card.evaluate(el => document.getElementById(el.getAttribute("aria-describedby"))?.textContent),
        copy(style.taglineEn), name);
    }
    await illustration.press("Enter");
    assert.equal(await all.getAttribute("aria-pressed"), "false");
    assert.equal(await illustration.getAttribute("aria-pressed"), "true");
    const chibi = stage.getByRole("button", { name: copy("Chibi Hand-Drawn"), exact: true });
    await chibi.press("Space");
    assert.equal(await chibi.getAttribute("aria-pressed"), "true");
    await all.click();
    assert.equal(await chibi.getAttribute("aria-pressed"), "true");
    assert.equal(await stage.getByRole("button", { name: copy("Meme Doodle"), exact: true }).getAttribute("aria-pressed"), "false");
    assert.equal(await filters.getByRole("button", { pressed: true }).count(), 1);
  }
});

test("Studio step names and details stay readable when text grows", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  for (const locale of ["en", "pt", "ja", "ar"]) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    if (locale === "pt" || locale === "ja") {
      await page.addStyleTag({ content: "html { scrollbar-gutter: stable } main { font-family: Verdana, system-ui, sans-serif }" });
    }
    const progress = page.getByTestId("studio-workflow-stepper");
    const steps = progress.getByRole("button");
    await page.locator("#studio-prompt").fill("A cat with a scarf");
    await page.evaluate(() => document.fonts.ready);
    for (const [width, size] of [[320, 100], [320, 200], [640, 150], [1024, 200], [1280, 100]]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(scale => { document.documentElement.style.fontSize = scale + "%"; }, size);
      const names = width < 640
        ? ["Character", "Look", "Generate"]
        : ["1. Character & Style", "2. Look Preview", "3. Direct & Generate"];
      const labels = await steps.evaluateAll(buttons => buttons.map(button => {
        const box = button.getBoundingClientRect();
        const parts = [...button.querySelectorAll("span, div")].filter(el => el.getBoundingClientRect().height > 0);
        const visible = parts.every(el => {
          const rect = el.getBoundingClientRect();
          // Inline labels have no client box, even when Firefox reports a scroll width.
          const inline = getComputedStyle(el).display === "inline";
          const text = document.createRange();
          text.selectNodeContents(el);
          return rect.width > 0 && rect.left >= box.left - 1 && rect.right <= box.right + 1 &&
            el.scrollWidth <= (inline ? rect.width : el.clientWidth) + 1 &&
            el.scrollHeight <= (inline ? rect.height : el.clientHeight) + 1 &&
            [...text.getClientRects()].every(line => line.left >= box.left - 1 && line.right <= box.right + 1);
        });
        return { text: button.innerText, visible };
      }));
      assert.equal(labels.length, 3);
      for (const [index, label] of labels.entries()) {
        assert.ok(label.visible && label.text.includes(copy(names[index])), `${locale} ${width}px ${size}% step ${index + 1}`);
      }
      if (locale === "pt" && width === 320) {
        const title = steps.first().getByText(copy("Character"), { exact: true });
        assert.equal(await title.evaluate(el => {
          const text = document.createRange();
          text.selectNodeContents(el);
          return text.getClientRects().length;
        }), 1, "Portuguese name fits one line");
      }
      if (width >= 640) {
        const rebate = copy("Optional · {value0} cr rebated", { value0: getLookExploreCreditCost() });
        assert.ok(labels[1].text.includes(rebate), locale);
      }
    }
    for (const step of [2, 3, 1]) {
      const target = steps.nth(step - 1);
      await target.press("Enter");
      await page.getByTestId(`studio-stage-${step}`).waitFor();
      assert.equal(await target.getAttribute("aria-current"), "step");
      assert.equal(await target.evaluate(el => el === document.activeElement), true);
    }
  }
});

test("Studio arrows follow the step order without reversing GIF frames", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  for (const locale of ["en", "ar"]) {
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    await page.locator("#studio-prompt").fill("A sleepy kitten");
    const first = await page.getByTestId("stepper-step-1").boundingBox();
    const last = await page.getByTestId("stepper-step-3").boundingBox();
    const forward = Math.sign(last.x - first.x);
    assert.equal(forward, getLocaleDirection(locale) === "rtl" ? -1 : 1, locale);
    assert.equal(await arrowDirection(page.getByTestId("step1-skip-to-pack-btn")), forward, locale);
    assert.equal(await arrowDirection(page.getByTestId("step1-next-btn")), forward, locale);
    await page.getByTestId("step1-next-btn").click();
    assert.equal(await arrowDirection(page.getByTestId("step2-back-btn")), -forward, locale);
    assert.equal(await arrowDirection(page.getByTestId("skip-lookbook-btn")), forward, locale);
    assert.equal(await arrowDirection(page.getByTestId("step2-next-btn")), forward, locale);
    await page.getByTestId("step2-next-btn").click();
    assert.equal(await arrowDirection(page.getByTestId("step3-back-btn")), -forward, locale);
    await page.getByTestId("story-flip").click();
    const board = page.getByTestId("storyboard");
    assert.equal(await arrowDirection(board), 1, locale);

    await page.setViewportSize({ width: 320, height: 640 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    for (const [theme, length] of [["story-flip", 2], ["story-comic", 3]]) {
      await page.getByTestId(theme).press("Enter");
      for (const mode of [locale, "none"]) {
        await page.getByTestId("studio-stage-3").locator("select").selectOption(mode);
        assert.ok(await board.evaluate((el, length) => {
          const groups = [...el.lastElementChild.children];
          return groups.length === Math.floor(9 / length) && groups.every(group => {
            const frames = [...group.querySelectorAll("bdi")];
            const arrows = [...group.querySelectorAll("svg")];
            return frames.length === length && arrows.length === length - 1 &&
              frames.every((frame, index) => {
                const rect = frame.getBoundingClientRect();
                if (rect.width < 100 || frame.scrollWidth > frame.clientWidth + 1 ||
                    frame.scrollHeight > frame.clientHeight + 1) return false;
                if (!index) return true;
                const arrow = arrows[index - 1];
                const icon = arrow.getBoundingClientRect();
                return arrow.getScreenCTM().b > 0 && frames[index - 1].getBoundingClientRect().bottom <= icon.top &&
                  icon.bottom <= rect.top;
              });
          });
        }, length), `${locale} ${theme} ${mode}`);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
});

async function studioNoticeInView(notice) {
  return notice.evaluate(async el => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const r = el.getBoundingClientRect();
    const top = document.querySelector("header").getBoundingClientRect().bottom;
    const bar = document.querySelector('[data-testid="studio-bottom-bar"]');
    const bottom = Math.min(innerHeight, bar.getBoundingClientRect().top);
    return el === document.activeElement && r.top >= top && r.bottom <= bottom &&
      r.left >= 0 && r.right <= document.documentElement.clientWidth && el.scrollWidth <= el.clientWidth + 1;
  });
}

test("Studio reveals a sign-in link on each guest generation attempt and keeps the draft", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" });
  await blockServices(page);
  let submissions = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/packs") submissions++;
  });
  await page.goto(new URL("/studio", origin).href);
  await page.locator("#studio-prompt").fill("An orange kitten");
  await page.getByTestId("step1-skip-to-pack-btn").click();
  const generate = page.getByTestId("generate-pack-btn");
  const notice = page.getByRole("alert", { name: "Please sign in to continue." });
  const signIn = notice.getByRole("link", { name: "Sign In", exact: true });
  await generate.waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const [width, size] of [[1280, 100], [320, 200]]) {
    await page.setViewportSize({ width, height: 740 });
    await page.evaluate(scale => {
      document.documentElement.style.fontSize = scale + "%";
      window.scrollTo({ top: 0, behavior: "instant" });
    }, size);
    if (width === 1280) await generate.click();
    else await generate.press("Enter");
    await signIn.waitFor();
    assert.ok(await studioNoticeInView(notice), `Guest notice at ${width}px`);
  }
  assert.equal(submissions, 0);
  await signIn.press("Enter");
  await page.waitForURL(new URL("/auth", origin).href);
  await page.getByRole("button", { name: "Continue with Google" }).waitFor();
  const draft = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), studioDraftKey(null));
  assert.equal(draft.userPrompt, "An orange kitten");
  assert.equal(draft.workflowStep, 3);
});

test("Studio validation reveals the missing subject on each attempt and clears it on edit", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block" });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  for (const locale of ["en", "de", "ar"]) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    const prompt = page.locator("#studio-prompt");
    const hint = page.getByRole("alert", { name: copy("Please enter a character description or upload at least 1 reference photo") });
    await prompt.fill("   ");
    await page.evaluate(() => document.fonts.ready);
    for (const [width, height, size] of [[320, 740, 100], [320, 740, 200], [640, 360, 200]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; }, size);
      for (const id of ["step1-next-btn", "step1-skip-to-pack-btn"]) {
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        const action = page.getByTestId(id);
        if (id === "step1-next-btn") {
          await action.press("Enter");
        } else {
          // Reproduce the late caret scroll Firefox can deliver after a pointer interaction.
          await hint.evaluate(el => el.addEventListener("focus", () => {
            queueMicrotask(() => document.querySelector("#studio-prompt").scrollIntoView({ block: "start" }));
          }, { once: true }));
          await action.click();
        }
        await hint.waitFor();
        assert.ok(await studioNoticeInView(hint), `${locale} ${width}px ${size}% ${id}`);
        assert.equal(await page.getByTestId("stepper-step-1").getAttribute("aria-current"), "step");
      }
      const dismiss = hint.getByRole("button", { name: copy("Dismiss") });
      if (size === 100) {
        await dismiss.click();
      } else {
        await page.keyboard.press("Tab");
        assert.ok(await dismiss.evaluate(el => el === document.activeElement));
        await page.keyboard.press("Enter");
        const add = page.getByRole("button", { name: copy("Add Photo"), exact: true });
        assert.ok(await add.evaluate(el => el === document.activeElement));
      }
      assert.equal(await hint.count(), 0);
    }
    await page.getByTestId("stepper-step-2").press("Enter");
    await hint.waitFor();
    await prompt.fill(" ");
    assert.ok(await hint.isVisible());
    assert.ok(await prompt.evaluate(el => el === document.activeElement));
    await prompt.fill("A blue kitten");
    assert.equal(await hint.count(), 0);
    await page.getByTestId("step1-next-btn").click();
    await page.getByTestId("studio-stage-2").waitFor();
  }
});

test("Studio keyboard navigation back through the description keeps Add Photo and the previous step control visible", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 640, height: 360 } });
  await blockServices(page);
  await page.goto(new URL("/en/studio", origin).href);
  const prompt = page.locator("#studio-prompt");
  const add = page.getByRole("button", { name: "Add Photo", exact: true });
  await prompt.fill("A kitten");
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%"; });
  await page.evaluate(() => document.fonts.ready);
  const example = prompt.locator("..").getByRole("button").first();
  const previous = page.getByTestId("stepper-step-3");
  for (const target of [add, previous, add, previous]) {
    await example.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    if (target === previous) await page.keyboard.press("Shift+Tab");
    assert.ok(await target.evaluate(async el => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = el.getBoundingClientRect();
      return el === document.activeElement && box.top >= document.querySelector("header").getBoundingClientRect().bottom + 4 &&
        box.bottom <= innerHeight - 4;
    }));
  }
});

test("Studio keyboard focus clears both sticky bars without moving a pressed control", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", hasTouch: true, viewport: { width: 320, height: 740 } });
  await blockServices(page);
  await page.goto(new URL("/en/studio", origin).href);
  const prompt = page.locator("#studio-prompt");
  await prompt.fill("A sleepy kitten");
  await prompt.blur();
  await page.evaluate(() => document.fonts.ready);
  const tap = await prompt.evaluate(el => {
    const header = document.querySelector("header").getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    window.scrollBy(0, rect.y + rect.height / 2 - header.bottom);
    return { x: rect.x + rect.width / 2, y: header.bottom + 16, scroll: scrollY };
  });
  await page.touchscreen.tap(tap.x, tap.y);
  assert.equal(await page.evaluate(() => scrollY), tap.scroll, "a tap must not reposition the textarea");
  const next = page.getByTestId("step1-next-btn");
  await next.focus();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  const lastStyle = page.getByTestId("studio-stage-1").getByRole("button").last();
  assert.ok(await lastStyle.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el === document.activeElement && box.top >= document.querySelector("header").getBoundingClientRect().bottom + 4 &&
      box.bottom <= document.querySelector('[data-testid="studio-bottom-bar"]').getBoundingClientRect().top - 4;
  }), "returning from the footer exposes the last style and its focus ring");
  await next.click();
  const compare = page.getByTestId("look-mode-style-compare");
  const variants = page.getByTestId("look-mode-variant-takes");
  await variants.waitFor();

  // Leave part of the next control under a sticky bar, within the native viewport.
  const straddle = (action, edge) => action.evaluate((el, edge) => {
    const boundary = edge === "top"
      ? document.querySelector("header").getBoundingClientRect().bottom
      : document.querySelector('[data-testid="studio-bottom-bar"]').getBoundingClientRect().top;
    const box = el.getBoundingClientRect();
    window.scrollBy({ top: box.y + box.height / 2 - boundary, behavior: "instant" });
  }, edge);
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 740 });
    for (const [from, to, edge, key] of [[compare, variants, "bottom", "Tab"], [variants, compare, "top", "Shift+Tab"]]) {
      await from.focus();
      await straddle(to, edge);
      await page.keyboard.press(key);
      const visible = await to.evaluate(el => {
        const rect = el.getBoundingClientRect();
        const top = document.querySelector("header").getBoundingClientRect().bottom;
        const bottom = document.querySelector('[data-testid="studio-bottom-bar"]').getBoundingClientRect().top;
        return el === document.activeElement && el.matches(":focus-visible") &&
          rect.top >= top + 4 && rect.bottom <= bottom - 4;
      });
      assert.ok(visible, `${key} at ${width}px`);
    }
  }
  await straddle(variants, "bottom");
  const { x, y, width } = await variants.boundingBox();
  const before = await page.evaluate(() => scrollY);
  await page.mouse.move(x + width / 2, y + 12);
  await page.mouse.down();
  assert.equal(await page.evaluate(() => scrollY), before);
  await page.mouse.up();
  assert.equal(await variants.getAttribute("aria-pressed"), "true");
});

test("Studio bottom actions remain reachable without covering the footer", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block" });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  for (const locale of ["de", "es", "id", "ar"]) {
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    await page.locator("#studio-prompt").fill("A cat with a scarf");
    if (locale === "es") {
      await page.addStyleTag({ content: "html { scrollbar-gutter: stable } main button { font-family: Verdana, system-ui, sans-serif }" });
    }
    await page.evaluate(() => document.fonts.ready);
    for (const step of [1, 2, 3]) {
      const bar = page.getByTestId("studio-bottom-bar");
      await page.getByTestId(`studio-stage-${step}`).waitFor();
      for (const [width, height, size] of [[320, 740, 100], [1024, 768, 100], [320, 740, 200], [640, 360, 200]]) {
        await page.setViewportSize({ width, height });
        const layout = await bar.evaluate((el, size) => {
          document.documentElement.style.fontSize = size + "%";
          window.scrollTo({ top: 0, behavior: "instant" });
          const fits = node => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1;
          const buttons = [...el.querySelectorAll("button")].map(button => {
            // On compact screens the actions may follow the form in reading order.
            if (size > 100) button.scrollIntoView({ block: "center", behavior: "instant" });
            const rect = button.getBoundingClientRect();
            const bounds = el.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
            const label = button.querySelector("span").getBoundingClientRect();
            const readable = button.dataset.testid === "step3-back-btn" || (label.width > 1 && label.height > 1);
            return !button.disabled && readable && button.contains(hit) && fits(button) &&
              rect.left >= bounds.left && rect.right <= bounds.right &&
              rect.top >= document.querySelector("header").getBoundingClientRect().bottom && rect.bottom <= innerHeight &&
              [...button.querySelectorAll("svg")].every(icon => icon.getBoundingClientRect().width >= 10);
          });
          const bounds = el.getBoundingClientRect();
          const inside = bounds.left >= 0 && bounds.right <= document.documentElement.clientWidth && fits(el) &&
            [...el.querySelectorAll("span")].every(label => label.getBoundingClientRect().height <= 1 || fits(label));
          window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
          const clear = el.getBoundingClientRect().bottom <= document.querySelector("footer").getBoundingClientRect().top;
          return { buttons, inside, clear };
        }, size);
        assert.deepEqual(layout, { buttons: [true, true], inside: true, clear: true }, `${locale} step ${step} ${width}px ${size}%`);
        if ((locale === "de" || locale === "es") && step === 1 && width === 320 && size === 200) {
          const lines = await bar.locator("button span").evaluateAll(labels => labels.map(label => {
            const word = document.createRange();
            word.setStart(label.firstChild, 0);
            word.setEnd(label.firstChild, label.textContent.split(/[ :]/)[0].length);
            return word.getClientRects().length;
          }));
          assert.deepEqual(lines, [1, 1], "keep whole words together when buttons wrap");
        }
      }
      if (step === 1) await page.getByTestId("step1-next-btn").click();
      if (step === 2) await page.getByTestId("step2-next-btn").press("Enter");
    }
    await page.getByTestId("step3-back-btn").click();
    await page.getByTestId("studio-stage-2").waitFor();
  }
});

test("Studio character actions stay inside their card and navigate at 320px in every language", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  const subject = "A ginger cat wearing an unusually long scarf";
  for (const locale of supportedLocales) {
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    const prompt = page.locator("#studio-prompt");
    await prompt.fill(subject);
    await page.getByTestId("step1-skip-to-pack-btn").click();
    const card = page.getByTestId("studio-context-pill");
    const actions = card.getByRole("button");
    await actions.nth(1).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const layout = await viewportLayout(page);
    assert.equal(layout.content, layout.viewport, `${locale}: ${JSON.stringify(layout.overflowing)}`);
    const fits = await card.evaluate(container => {
      const cardBounds = container.getBoundingClientRect();
      return [...container.querySelectorAll("button")].map(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= cardBounds.left && bounds.right <= cardBounds.right &&
          bounds.bottom <= cardBounds.bottom && button.scrollWidth <= button.clientWidth;
      });
    });
    assert.deepEqual(fits, [true, true], locale);

    const enlarged = await card.evaluate(container => {
      document.documentElement.style.fontSize = "200%";
      const bounds = container.getBoundingClientRect();
      const fits = [...container.querySelectorAll("button, img, span, svg")].every(el => {
        const rect = el.getBoundingClientRect();
        return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
          (!el.matches("svg") || rect.width >= 10);
      });
      const breaks = [];
      for (const label of container.querySelectorAll("button span")) {
        for (const match of label.textContent.matchAll(/\p{Script=Latin}{3,}/gu)) {
          const word = document.createRange();
          word.setStart(label.firstChild, match.index);
          word.setEnd(label.firstChild, match.index + match[0].length);
          if (word.getClientRects().length > 1) breaks.push(match[0]);
        }
      }
      return { fits: fits && container.scrollWidth <= container.clientWidth, breaks };
    });
    assert.deepEqual(enlarged, { fits: true, breaks: [] }, locale);
    await actions.nth(1).click();
    await page.getByTestId("studio-stage-2").waitFor();
    assert.equal(await card.locator("p").textContent(), subject, locale);
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth), locale);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await page.getByTestId("step2-next-btn").click();
    await page.getByTestId("studio-stage-3").waitFor();
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    const back = page.getByTestId("studio-bottom-bar").getByRole("button", { name: copy("Back"), exact: true });
    assert.equal(await back.count(), 1, locale);
    await back.press("Enter");
    await page.getByTestId("studio-stage-2").waitFor();
    await actions.first().click();
    assert.equal(await prompt.inputValue(), subject, locale);
  }
});

test("Studio shows the start of each description even when its direction differs from the page", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  await blockServices(page);
  await page.addInitScript(key => sessionStorage.removeItem(key), studioDraftKey(null));
  for (const [locale, prefix, rest, direction] of [
    ["en", "42 قطة", " برتقالية لطيفة", "rtl"],
    ["ar", "🙂 Cat", " with a long scarf", "ltr"],
    ["ar", "小橘猫", "戴着一条蓝围巾", "ltr"],
  ]) {
    await page.goto(new URL(`/${locale}/studio`, origin).href);
    const prompt = page.locator("#studio-prompt");
    const subject = prefix + rest.repeat(16);
    await prompt.fill(subject);
    const card = page.getByTestId("studio-context-pill");
    for (const step of [2, 3]) {
      await page.getByTestId(`stepper-step-${step}`).press("Enter");
      await page.getByTestId(`studio-stage-${step}`).waitFor();
      const summary = card.locator("p");
      assert.equal(await summary.textContent(), subject);
      assert.equal(await card.evaluate(el => getComputedStyle(el).direction), getLocaleDirection(locale));
      const layout = await summary.evaluate((el, length) => {
        const start = document.createRange();
        start.setStart(el.firstChild, 0);
        start.setEnd(el.firstChild, length);
        const text = start.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          direction: getComputedStyle(el).direction,
          truncated: el.scrollWidth > el.clientWidth,
          startVisible: text.left >= box.left - 1 && text.right <= box.right + 1,
        };
      }, prefix.length);
      assert.deepEqual(layout, { direction, truncated: true, startVisible: true }, prefix);
    }
    await card.getByRole("button").first().press("Enter");
    assert.equal(await prompt.inputValue(), subject);
  }
});

function previewPriceFragments(button, price) {
  return button.locator("span").evaluate((el, digits) => {
    const start = el.textContent.indexOf(digits);
    if (start < 0) return 0;
    const range = document.createRange();
    range.setStart(el.firstChild, start);
    range.setEnd(el.firstChild, start + digits.length);
    return range.getClientRects().length;
  }, String(price));
}

test("Studio look options, comparison and pricing fit at 320px with enlarged text", async suite => {
  const browser = await launchBrowser(suite);
  const price = 2147483647;
  for (const [locale, balance] of [["fr", null], ["ar", 0], ["de", price], ["en", price]]) {
    const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
    await blockServices(page);
    if (balance !== null) {
      const user = { id: "preview-tester", name: "Preview Tester" };
      await page.route("**/api/auth/get-session*", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
      await page.route("**/api/credits*", route => route.fulfill({ json: {
        balance, gridCosts: { "3x3": 10, "4x4": 15 }, lookExploreCost: price,
      } }));
    }
    await page.goto(new URL(`/${locale}/studio?style=embroidered-patch`, origin).href);
    if (balance !== null) await page.getByTestId("studio-credit-balance").waitFor();
    await page.locator("#studio-prompt").fill("Calico kitten");
    await page.getByTestId("stepper-step-2").press("Enter");
    const panel = page.getByTestId("character-lookbook-panel");
    const compare = panel.getByTestId("look-mode-style-compare");
    const variants = panel.getByTestId("look-mode-variant-takes");
    const action = balance === null ? panel.getByRole("link")
      : balance === 0 ? panel.getByRole("button", { disabled: true }) : panel.getByTestId("generate-look-btn");
    await action.waitFor();
    await page.addStyleTag({ content: "html { font-size: 200%; scrollbar-gutter: stable }" });
    await page.evaluate(() => document.fonts.ready);
    await variants.press("Enter");
    assert.equal(await variants.getAttribute("aria-pressed"), "true");
    assert.ok(await action.evaluate(el => el.scrollWidth <= el.clientWidth + 1), locale);
    await compare.click();
    await panel.locator("button[aria-expanded=false]").press("Enter");
    assert.equal(await panel.getByRole("listitem").count(), 4);
    assert.equal(await panel.getByRole("button", { pressed: true }).count(), 5);
    const fits = await panel.evaluate(el => {
      const card = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll("button, a, li, svg")].every(control => {
        const box = control.getBoundingClientRect();
        return box.left >= card.left - 1 && box.right <= card.right + 1 && box.height <= innerHeight &&
          (control.matches("svg") ? box.width >= 10 : control.scrollWidth <= control.clientWidth + 1);
      });
    });
    assert.ok(fits, locale);
    if (balance === null) assert.equal(await action.getAttribute("href"), "/auth");
    else {
      assert.equal(await action.isDisabled(), balance === 0);
      assert.equal(await previewPriceFragments(action, price), 1, locale);
    }
    await page.close();
  }
});

test("Studio keeps the full preview price together in the character summary", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  const user = { id: "look-quote", name: "Quote Tester" };
  const price = 2147483647;
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
  await page.route("**/api/credits*", route => route.fulfill({ json: {
    balance: price, gridCosts: { "3x3": 10, "4x4": 15 }, lookExploreCost: price,
  } }));
  await page.goto(new URL("/en/studio", origin).href);
  await page.locator("#studio-prompt").fill("A tabby kitten");
  await page.getByTestId("step1-skip-to-pack-btn").click();
  const summary = page.getByTestId("studio-context-pill");
  const preview = summary.getByRole("button", { name: `Preview Look (${price} cr)`, exact: true });
  await preview.waitFor();
  await page.addStyleTag({ content: "html { font-size: 200%; scrollbar-gutter: stable } main button { font-family: Verdana, system-ui, sans-serif }" });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await previewPriceFragments(preview, price), 1);
  await preview.press("Enter");
  await page.getByTestId("studio-stage-2").waitFor();
});

test("signed-in gallery localizes filters and keeps card actions readable at 320px", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 800 } });
  const user = { id: "filter-fixture", name: "Gallery Tester", email: "gallery@example.invalid" };
  const pack = {
    id: "11111111-2222-4333-8444-555555555555", status: "PROCESSING", gridSize: "3x3",
    themeId: "daily-essentials", styleId: "flat-vector", userPrompt: "Kitten", masterImageUrl: null,
    createdAt: "2026-12-01T00:00:00Z",
  };
  const gallery = [
    pack,
    { ...pack, id: "11111111-2222-4333-8444-666666666666", themeId: "custom" },
    { ...pack, id: "11111111-2222-4333-8444-777777777777", styleId: "legacy-style", themeId: "legacy-theme" },
  ];
  let deletes = 0;
  page.on("request", request => {
    if (request.method() === "DELETE") deletes++;
  });
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 100 } }));
  await page.route("**/api/packs?*", route => {
    const status = new URL(route.request().url()).searchParams.get("status");
    const packs = status === "COMPLETED" ? [] : gallery;
    return route.fulfill({ json: { packs, totalCount: gallery.length, filteredCount: packs.length } });
  });
  for (const locale of supportedLocales) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8")));
    await page.goto(new URL(`/${locale}/packs`, origin).href);
    await page.getByRole("searchbox", { name: copy("Search prompt, style, or theme..."), exact: true }).waitFor();
    const style = copy("Flat Vector Sticker");
    await page.getByText(`${style} · ${copy("Daily Essentials")}`, { exact: true }).waitFor();
    await page.getByText(`${style} · ${copy("Custom")}`, { exact: true }).waitFor();
    await page.getByText("legacy-style · legacy-theme", { exact: true }).waitFor();
    const card = page.locator(".sticker-card").filter({ hasText: `${style} · ${copy("Daily Essentials")}` });
    const action = label => card.getByRole(label === "Slice" ? "link" : "button", { name: copy(label), exact: true });
    await action("Delete pack").click();
    for (const label of ["Slice", "Remix", "Confirm", "Cancel"]) {
      const layout = await action(label).evaluate(control => {
        const bounds = control.getBoundingClientRect();
        const card = control.closest(".sticker-card").getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(control.querySelector("span") ?? control);
        const lines = [...range.getClientRects()];
        return {
          fits: bounds.left >= card.left && bounds.right <= card.right && bounds.bottom <= card.bottom,
          singleLine: lines.length > 0 && lines.every(line => Math.abs(line.top - lines[0].top) < lines[0].height / 2),
        };
      });
      assert.deepEqual(layout, { fits: true, singleLine: true }, `${locale}: ${copy(label)}`);
    }
    await action("Cancel").click();
    await action("Delete pack").waitFor();
    assert.equal(await action("Confirm").count(), 0, locale);
    assert.equal(deletes, 0, locale);
    const all = page.getByRole("button", { name: copy("All ({value0})", { value0: gallery.length }), exact: true });
    assert.equal(await all.getAttribute("aria-pressed"), "true", locale);
    const completed = page.getByRole("button", { name: copy("Completed"), exact: true });
    await completed.click();
    await page.getByText(copy("No matching sticker packs found."), { exact: true }).waitFor();
    assert.equal(await completed.getAttribute("aria-pressed"), "true", locale);
    assert.equal(await all.getAttribute("aria-pressed"), "false", locale);
    const layout = await viewportLayout(page);
    assert.equal(layout.content, layout.viewport, `${locale}: ${JSON.stringify(layout.overflowing)}`);
  }
});

test("the admin link follows the page language on desktop and mobile without prefetching the dashboard", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" });
  const user = { id: "nav-admin", name: "Menu Tester" };
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 2147483647, isAdmin: true } }));
  let dashboardRequests = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/admin") dashboardRequests++;
  });

  for (const locale of supportedLocales) {
    const { nav } = JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8"));
    assert.ok(nav.admin, locale);
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto(new URL(`/${locale}/terms`, origin).href);
    const link = page.locator("header").getByRole("link", { name: nav.admin, exact: true });
    await page.locator('header a[href="/admin"]').waitFor();
    assert.equal(await link.getAttribute("href"), "/admin", locale);
    await page.evaluate(() => document.fonts.ready);
    const desktop = page.getByRole("navigation", { name: nav.mainNavigation });
    const wrapped = await desktop.getByRole("link").evaluateAll(links => links.filter(el => {
      const style = getComputedStyle(el);
      const textHeight = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      return textHeight > parseFloat(style.lineHeight) + 1;
    }).map(el => el.textContent));
    assert.deepEqual(wrapped, [], locale);
    await link.focus();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByRole("button", { name: nav.openMenu }).click();
    await page.getByRole("navigation", { name: nav.mobileNavigation }).waitFor();
    assert.equal(await link.getAttribute("href"), "/admin", locale);
  }
  assert.equal(dashboardRequests, 0);
});

test("legal notices and contact links stay inside the card at enlarged text sizes", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en", serviceWorkers: "block", viewport: { width: 320, height: 740 } });
  await blockServices(page);

  for (const [locale, width, size] of [["de", 320, 200], ["fr", 320, 200], ["ar", 320, 200], ["zh", 320, 200], ["en", 960, 100]]) {
    await page.setViewportSize({ width, height: 740 });
    for (const route of ["terms", "privacy"]) {
      const path = `/${locale}/${route}`;
      await page.goto(new URL(path, origin).href);
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; return document.fonts.ready; }, size);
      const layout = await viewportLayout(page);
      assert.equal(layout.content, layout.viewport, `${path} overflows: ${JSON.stringify(layout.overflowing)}`);
      const footer = page.locator("footer nav");
      assert.ok(await footer.evaluate(nav => {
        // A wider fallback font can push a long legal link outside the footer.
        nav.style.fontFamily = "Verdana, sans-serif";
        return nav.scrollWidth <= nav.clientWidth + 1 &&
          [...nav.querySelectorAll("a")].every(link => link.scrollWidth <= link.clientWidth + 1);
      }), `${path} footer links stay inside the navigation`);
      const card = page.locator("main .sticker-card");
      assert.ok(await card.evaluate(el => {
        const box = el.getBoundingClientRect();
        const items = el.querySelectorAll("span, h1, h2, p, a");
        return el.scrollWidth <= el.clientWidth + 1 && [...items].every(item => {
          const r = item.getBoundingClientRect();
          return r.width > 0 && r.left >= box.left && r.right <= box.right;
        });
      }), `${path} content must fit inside the card`);

      const mail = card.getByRole("link");
      assert.equal(await mail.getAttribute("href"), "mailto:" + (await mail.innerText()).trim());
      assert.equal(await mail.locator("span").evaluate(el => getComputedStyle(el).direction), "ltr");
      assert.ok(await mail.evaluate(link => {
        const mark = document.createRange();
        mark.selectNodeContents(link.parentElement.lastChild);
        const box = mark.getBoundingClientRect();
        return box.width > 0 && box.top < link.getBoundingClientRect().bottom;
      }), `${path} punctuation must stay with the email`);
      await mail.focus();
      assert.ok(await mail.evaluate(link => {
        const box = link.getBoundingClientRect();
        return document.activeElement === link &&
          link.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), `${path} focused email link is visible`);
    }
  }
});

test("resizing text keeps the full balance or sign-in link and mobile controls reachable", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en", serviceWorkers: "block" });
  const user = { id: "nav-size", name: "Layout Tester" };
  let signedIn = true;
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: signedIn ? { user, session: { userId: user.id } } : null }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 2147483647, isAdmin: true } }));
  const toggle = page.locator("header button[aria-expanded]");
  const panel = page.locator("header nav[id]");

  for (const locale of ["de", "ar", "fr"]) {
    signedIn = locale !== "fr";
    await page.goto(new URL(`/${locale}/terms`, origin).href);
    const account = page.locator(signedIn ? 'header a[aria-label*="2147483647"]' : 'header a[href="/auth"]');
    await account.waitFor();
    await page.locator("header select:enabled").waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, size] of [[320, 200], [640, 150], [1024, 150]]) {
      await page.setViewportSize({ width, height: 640 });
      await page.evaluate(size => { document.documentElement.style.fontSize = size + "%"; }, size);
      const clipped = await page.locator("header :is(a,button,select):visible").evaluateAll(items => items.filter(el => {
        const r = el.getBoundingClientRect();
        return r.left < -1 || r.right > document.documentElement.clientWidth + 1 ||
          !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(el => el.tagName));
      assert.deepEqual(clipped, [], `${locale} at ${width}px and ${size}%`);
      const { content, viewport } = await page.locator("header").evaluate(header => ({
        content: header.scrollWidth, viewport: document.documentElement.clientWidth,
      }));
      assert.equal(content, viewport, `header in ${locale} at ${width}px and ${size}%`);
      const layout = await viewportLayout(page);
      assert.equal(layout.content, layout.viewport, `page in ${locale} at ${width}px and ${size}%`);
      if (signedIn) assert.ok(await account.evaluate((link, lang) =>
        link.innerText.includes(new Intl.NumberFormat(lang).format(2147483647)), locale));
      await toggle.press("Enter");
      await panel.waitFor();
      await panel.getByRole("link").first().press("Escape");
      assert.ok(await toggle.evaluate(el => document.activeElement === el));
    }

    // The viewport stays at 1024px. Only the text size changes.
    await toggle.click();
    await panel.waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    await panel.waitFor({ state: "detached" });
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await page.locator("header nav:visible").waitFor();
  }
});

test("mobile navigation dismisses without moving the page or stealing the next interaction", async suite => {
  const browser = await launchBrowser(suite);
  const viewport = { width: 390, height: 844 };
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block", viewport, hasTouch: true });
  const user = { id: "nav-fixture", name: "Menu Tester", email: "menu@example.invalid" };
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 123456 } }));
  await page.goto(new URL("/terms", origin).href);
  const balance = page.locator('header a[aria-label*="123456"]');
  await balance.waitFor();
  const toggle = page.locator("header button[aria-expanded]");
  const panel = page.getByRole("navigation", { name: "Mobile navigation" });
  const closed = async () => {
    await page.locator('header button[aria-expanded="false"]').waitFor({ state: "attached" });
    assert.equal(await panel.count(), 0);
  };

  const mainY = (await page.locator("main").boundingBox()).y;
  await toggle.press("Enter");
  await panel.waitFor();
  assert.equal(await page.locator('header a[href="/admin"]').count(), 0);
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert.ok(await panel.getAttribute("id"));
  assert.equal(await toggle.getAttribute("aria-controls"), await panel.getAttribute("id"));
  assert.equal((await page.locator("main").boundingBox()).y, mainY);
  await panel.getByRole("link").first().press("Escape");
  await closed();
  assert.ok(await toggle.evaluate(button => button === document.activeElement));

  await toggle.click();
  await panel.waitFor();
  await page.locator("main a").first().focus();
  await closed();
  assert.ok(await page.locator("main a").first().evaluate(link => link === document.activeElement));

  await toggle.click();
  await panel.waitFor();
  await page.touchscreen.tap(160, 600);
  await closed();

  await toggle.click();
  await panel.waitFor();
  await page.mouse.move(160, 600);
  await page.mouse.down();
  await closed();
  await page.mouse.up();

  await toggle.click();
  await panel.waitFor();
  await page.setViewportSize({ width: 1024, height: 844 });
  await closed();
  await page.setViewportSize(viewport);
  await toggle.waitFor();
  await closed();

  await toggle.click();
  await panel.waitFor();
  await balance.click();
  await page.waitForURL(new URL("/studio", origin).href);
  await page.locator("#studio-prompt").waitFor();
  await closed();
  await toggle.click();
  await panel.waitFor();
  await page.goBack();
  await page.waitForURL(new URL("/terms", origin).href);
  await closed();
});

test("the mobile menu keeps its first and last actions reachable on a short screen", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", viewport: { width: 640, height: 240 }, hasTouch: true, serviceWorkers: "block" });
  const user = { id: "menu-height", name: "Menu Tester", email: "height@example.invalid" };
  await blockServices(page);
  await page.route("**/api/auth/get-session*", route => route.fulfill({ json: { user, session: { userId: user.id } } }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 12, isAdmin: true } }));
  await page.goto(new URL("/terms", origin).href);
  await page.locator('header a[href="/admin"]').waitFor({ state: "attached" });
  await page.getByRole("button", { name: "Open menu" }).click();
  const panel = page.getByRole("navigation", { name: "Mobile navigation" });
  const signOut = panel.getByRole("button", { name: "Sign Out" });
  await signOut.waitFor();
  assert.ok(await panel.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight && el.scrollHeight > el.clientHeight));

  // Press the exposed top of the button. Scrolling on pointerdown would move the target.
  const { x, y } = await signOut.boundingBox();
  await page.mouse.move(x + 20, y + 2);
  await page.mouse.down();
  assert.equal((await signOut.boundingBox()).y, y);
  await page.mouse.move(4, 90);
  await page.mouse.up();

  await page.setViewportSize({ width: 844, height: 220 });
  const lastLink = panel.getByRole("link").last();
  await lastLink.focus();
  assert.ok(await lastLink.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));

  const fullyFocused = action => action.evaluate(el => {
    const menu = el.closest("nav");
    const top = menu.getBoundingClientRect().top + menu.clientTop;
    const box = el.getBoundingClientRect();
    // The two-pixel outline and offset must also fit inside the scrollport.
    return el.matches(":focus-visible") && box.top - 4 >= top && box.bottom + 4 <= top + menu.clientHeight &&
      el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  const first = panel.getByRole("link").first();
  // At 270px most of the last action is visible. Firefox can leave it clipped on Tab.
  for (const height of [240, 270, 180]) {
    await page.setViewportSize({ width: 640, height });
    await panel.evaluate(el => { el.scrollTop = 0; });
    await lastLink.press("Tab");
    assert.ok(await fullyFocused(signOut), `sign-out and focus outline at ${height}px`);
    await first.focus();
    assert.ok(await fullyFocused(first), `first link and focus outline at ${height}px`);
  }
  await page.setViewportSize({ width: 640, height: 740 });
  assert.ok(await panel.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollTop === 0));

  // Firefox releases :active before focusing a tapped button and delivering its click.
  await page.setViewportSize({ width: 640, height: 240 });
  await page.route("**/api/auth/sign-out", route => route.fulfill({ json: { success: true } }));
  await Promise.all([
    page.waitForRequest("**/api/auth/sign-out", { timeout: 5000 }),
    page.touchscreen.tap(x + 20, y + 2),
  ]);
});

test("sign-out shares one pending action across layouts and allows retry after a failed or stalled request", { timeout: 30000 }, async suite => {
  const browser = await launchBrowser(suite);
  const mobile = { width: 640, height: 240 };
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block", viewport: mobile });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.install();
  await blockServices(page);
  const user = { id: "nav-retry", name: "Retry Tester" };
  const attempts = ["unavailable", "offline", "empty", "denied", "stalled", "confirmed"];
  let calls = 0;
  let ended = false;
  let release;
  await page.route("**/api/auth/get-session*", route => route.fulfill({
    json: ended ? null : { user, session: { userId: user.id, id: "first" } },
  }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 12, isAdmin: true } }));
  await page.route("**/api/auth/sign-out", async route => {
    const result = attempts[calls++];
    await release.promise;
    if (result === "unavailable") return route.fulfill({ status: 503, json: {} });
    if (result === "offline") return route.abort();
    if (result === "empty") return route.fulfill({ json: {} });
    if (result !== "confirmed") return route.fulfill({ json: { success: false } });
    ended = true;
    return route.fulfill({ json: { success: true } });
  });

  await page.goto(new URL("/terms", origin).href);
  const balance = page.locator('header a[aria-label*="Retry Tester"]');
  await balance.waitFor();
  await page.locator('header a[href="/admin"]').waitFor({ state: "attached" });
  const toggle = page.locator("header button[aria-expanded]");
  await toggle.click();
  const button = page.getByRole("button", { name: "Sign Out", exact: true });
  const alert = page.locator("header").getByRole("alert");
  for (const [index, result] of attempts.entries()) {
    release = Promise.withResolvers();
    try {
      await Promise.all([page.waitForRequest("**/api/auth/sign-out"), button.click()]);
      assert.equal(await button.isDisabled(), true);
      assert.equal(await button.getAttribute("aria-busy"), "true");
      assert.equal(await alert.count(), 0);
      if (index === 0) {
        await page.setViewportSize({ width: 1140, height: 740 });
        assert.equal(await button.isDisabled(), true);
        await button.evaluate(el => el.click());
      }
      if (result === "stalled") await page.clock.fastForward(21000);
      else release.resolve();
      if (result !== "confirmed") {
        await alert.waitFor({ timeout: 5000 });
        assert.match(await alert.textContent(), /confirm sign-out/);
        assert.ok(await balance.isVisible());
        assert.ok(await button.isEnabled());
        assert.ok(await button.evaluate(el => {
          const box = el.getBoundingClientRect();
          return box.bottom <= innerHeight && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }), "The error must leave the retry action in view");
        if (index === 0) {
          await page.getByRole("button", { name: "Dismiss", exact: true }).click();
          assert.equal(await alert.count(), 0);
          await page.setViewportSize(mobile);
          await toggle.click();
        }
      }
      assert.equal(calls, index + 1, result);
    } finally {
      release.resolve();
    }
  }
  await page.locator('header a[href="/auth"]').waitFor();
  await page.locator('header button[aria-expanded="false"]').waitFor();
  assert.equal(await alert.count(), 0);
  assert.equal(await balance.count(), 0);
  assert.deepEqual(errors, []);
});

test("a failed sign-out from an earlier login cannot interrupt the new session", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block", viewport: { width: 390, height: 740 } });
  await page.clock.install();
  await blockServices(page);
  const release = Promise.withResolvers();
  let login = "old";
  await page.route("**/api/auth/get-session*", route => route.fulfill({
    json: { user: { id: "same-user", name: login }, session: { id: login, userId: "same-user" } },
  }));
  await page.route("**/api/credits*", route => route.fulfill({ json: { balance: 12 } }));
  await page.route("**/api/auth/sign-out", async route => {
    await release.promise;
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto(new URL("/terms", origin).href);
  await page.locator('header a[aria-label*="old"]').waitFor();
  await page.getByRole("button", { name: "Open menu" }).click();
  const button = page.getByRole("button", { name: "Sign Out", exact: true });
  try {
    await Promise.all([page.waitForRequest("**/api/auth/sign-out"), button.click()]);
    await page.clock.fastForward(6100);
    login = "new";
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.locator('header a[aria-label*="new"]').waitFor();
    assert.ok(await button.isEnabled());
    const response = page.waitForResponse("**/api/auth/sign-out");
    release.resolve();
    await (await response).finished();
    await page.clock.fastForward(21000);
    assert.ok(await button.isEnabled());
    assert.equal(await page.locator("header [role=alert]").count(), 0);
  } finally {
    release.resolve();
  }
});

test("French signed-in navigation fits 640px with a large balance and keeps sign-out in the menu", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "fr-FR", serviceWorkers: "block", viewport: { width: 640, height: 900 } });
  const messages = JSON.parse(await readFile(new URL("../src/messages/fr.json", import.meta.url), "utf8"));
  const user = { id: "responsive-fixture", name: "Layout Tester", email: "layout@example.invalid" };
  const unexpected = [];
  await page.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: { user, session: { userId: user.id } } });
    if (url.pathname === "/api/credits") return route.fulfill({ json: { balance: 123456 } });
    if (request.method() !== "GET" || url.pathname.startsWith("/api/")) {
      unexpected.push(`${request.method()} ${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(new URL("/studio", origin).href);
  await page.locator('header a[aria-label*="123456"]').waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"), "fr");
  assert.equal(await page.getByRole("button", { name: messages.nav.signOut, exact: true }).isVisible(), false);
  async function assertFits() {
    const layout = await viewportLayout(page);
    assert.equal(layout.content, layout.viewport, `French navigation must fit a 640px viewport even with a large credit balance: ${JSON.stringify(layout.overflowing)}`);
  }
  await assertFits();
  await page.getByRole("button", { name: messages.nav.openMenu, exact: true }).click();
  await page.getByRole("navigation", { name: messages.nav.mobileNavigation, exact: true }).getByRole("button", { name: messages.nav.signOut, exact: true }).waitFor();
  await assertFits();
  assert.deepEqual(unexpected, [], "The layout check must never call live AI, billing, or sign-out services");
});

test("Japanese drafts keep their caption language, edited text, curated poses and uploaded references when UI language changes", async suite => {
  const browser = await launchBrowser(suite);
  const page = await browser.newPage({ locale: "ja-JP", serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
  const japanese = createCopy(JSON.parse(await readFile(new URL("../src/messages/ja.json", import.meta.url), "utf8")));
  const user = { id: "localization-fixture", name: "Language Tester", email: "language@example.invalid" };
  const reference = new URL(`/media/refs/${user.id}/11111111-2222-4333-8444-555555555555.jpg`, origin).href;
  const storageKey = studioDraftKey(user.id);
  const unexpected = [], errors = [];
  let previewRequests = 0;
  let imageBytes;
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: { user, session: { userId: user.id } }, headers: {
      "Access-Control-Allow-Origin": origin.origin, "Access-Control-Allow-Credentials": "true",
    } });
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === "/api/credits") return route.fulfill({ json: { balance: 100 } });
    if (url.pathname === "/api/uploads/presign" && request.method() === "POST") return route.fulfill({ json: {
      mode: "r2", uploadUrl: new URL("/media/fixture-upload", origin).href, url: reference,
    } });
    if (url.pathname === "/media/fixture-upload" && request.method() === "PUT") return route.fulfill({ status: 200, body: "" });
    if (url.pathname === "/api/uploads/preview" && request.method() === "POST") {
      previewRequests++;
      assert.deepEqual(request.postDataJSON().urls, [reference]);
      return route.fulfill({ json: { items: [{ url: reference, previewUrl: `${reference}?signature=local-fixture` }] } });
    }
    if (url.pathname === new URL(reference).pathname) return route.fulfill({ contentType: "image/png", body: imageBytes });
    if (request.method() !== "GET" || url.pathname.startsWith("/api/")) {
      unexpected.push(`${request.method()} ${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });

  await page.goto(new URL("/studio?style=pixel-retro&theme=daily-essentials", origin).href);
  await page.locator("main textarea").first().fill("サンプル猫 — custom character");
  imageBytes = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 32;
    const context = canvas.getContext("2d"); context.fillStyle = "#ff8fab"; context.fillRect(0, 0, 32, 32);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  await page.locator('input[type="file"]').setInputFiles({ name: "local-language-fixture.png", mimeType: "image/png", buffer: imageBytes });
  await page.waitForFunction(({ key, reference }) => {
    const draft = JSON.parse(sessionStorage.getItem(key) || "null");
    return draft?.references?.[0]?.url === reference;
  }, { key: storageKey, reference });

  // Advance to Step 3 (Direct Pack) and expand the slot editor to verify captions & curated poses
  await page.getByTestId("step1-skip-to-pack-btn").click();
  await page.getByTestId("studio-stage-3").waitFor();
  const captions = page.getByLabel(japanese("Sticker Captions"), { exact: true });
  await captions.waitFor();
  assert.equal(await captions.inputValue(), "ja");
  await page.getByTestId("toggle-slot-editor-btn").click();
  const firstCaption = page.getByLabel(japanese("Caption for #{value0}", { value0: 1 }), { exact: true });
  await firstCaption.waitFor();
  assert.equal(await firstCaption.inputValue(), "おはよう");
  await page.waitForFunction(key => Boolean(JSON.parse(sessionStorage.getItem(key) || "null")?.slots?.length), storageKey);
  const original = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).slots[0], storageKey);

  // Merely reading/focusing a translated preset description must not make it a custom AI action.
  await page.getByLabel(japanese("Slot {value0} action pose", { value0: 1 }), { exact: true }).focus();
  await captions.focus();
  const afterBlur = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).slots[0], storageKey);
  assert.equal(afterBlur.pose, original.pose);
  assert.equal(afterBlur.customPose, undefined);

  await captions.selectOption("ar");
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key) || "null")?.captionMode === "ar", storageKey);
  assert.equal(await firstCaption.inputValue(), "صباح الخير");
  assert.equal(await page.locator("html").getAttribute("lang"), "ja", "Caption language is independent of UI language");
  const customCaption = "मेरी बिल्ली 👩🏽‍🚀";
  await page.getByLabel(japanese("Caption for #{value0}", { value0: 2 }), { exact: true }).fill(customCaption);
  await page.waitForFunction(({ key, reference, caption }) => {
    const draft = JSON.parse(sessionStorage.getItem(key) || "null");
    return draft?.references?.[0]?.url === reference && draft?.slots?.[1]?.caption === caption && draft?.workflowStep === 3;
  }, { key: storageKey, reference, caption: customCaption });
  const before = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), storageKey);
  assert.equal(before.slots[0].pose, original.pose);
  assert.equal(before.slots[0].customPose, undefined);

  await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded" }),
    page.locator("header select").selectOption("en"),
  ]);
  await page.getByLabel("Sticker Captions", { exact: true }).waitFor();
  await page.waitForFunction(key => document.querySelector('img[src*="signature=local-fixture"]') &&
    JSON.parse(sessionStorage.getItem(key) || "null")?.references?.length === 1, storageKey);
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  assert.equal(await page.getByLabel("Sticker Captions", { exact: true }).inputValue(), "ar");
  assert.equal(await page.getByLabel("Caption for #1", { exact: true }).inputValue(), "صباح الخير");
  assert.equal(await page.getByLabel("Caption for #2", { exact: true }).inputValue(), customCaption);
  const after = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), storageKey);
  assert.deepEqual(after, before, "Only the interface language changes; the complete draft survives");
  await page.getByTestId("stepper-step-1").click();
  await page.getByTestId("studio-stage-1").waitFor();
  assert.equal(await page.locator("#studio-prompt").inputValue(), before.userPrompt);
  assert.ok(previewRequests >= 1, "Owned upload previews are re-signed after switching language");
  assert.deepEqual(unexpected, [], "The scenario must never call AI, payments, or other live APIs");
  assert.deepEqual(errors, []);
});
