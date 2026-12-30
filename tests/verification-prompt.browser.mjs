import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { isBillingPageEnabled } from "../src/config/pricing.ts";
import { studioDraftKey } from "../src/lib/studio-draft.ts";

const origin = new URL(process.env.VERIFICATION_UI_ORIGIN || "http://localhost:4387");
assert.ok(origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname), "Use a loopback preview with a test site key");

test("verification prompt stays centered, fits the viewport and can be retried", async ctx => {
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  ctx.after(() => browser.close());
  for (const [width, height, size] of [[1920, 960, "flexible"], [320, 640, "compact"]]) {
    await ctx.test(`${width}px: ${size}`, async scenario => {
      const page = await browser.newPage({ viewport: { width, height }, locale: "en-US" });
      scenario.after(() => page.close());
      let submissions = 0;
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.pathname === "/api/auth/sign-in/social") { submissions++; return route.abort(); }
        return url.origin === origin.origin ? route.continue() : route.abort();
      });
      await page.addInitScript(() => {
        window.turnstile = {
          render(host, options) {
            const frame = document.createElement("iframe");
            frame.title = "Local UI fixture (no token)";
            frame.style.width = options.size === "compact" ? "150px" : "100%";
            frame.style.minWidth = options.size === "compact" ? "150px" : "300px";
            frame.style.height = options.size === "compact" ? "140px" : "65px";
            frame.dataset.size = options.size;
            host.append(frame);
            window.requestInteraction = options["before-interactive-callback"];
            return "local-fixture";
          },
          remove() { document.querySelector('iframe[title="Local UI fixture (no token)"]')?.remove(); },
        };
      });
      await page.goto(new URL("/auth", origin).href);
      assert.equal(await page.locator('input[type="email"]').count(), 0);
      assert.equal(await page.locator('input[type="password"]').count(), 0);
      const googleButton = page.getByRole("button", { name: /Continue with Google|使用 Google 账号继续/ });
      const panel = page.getByRole("dialog");
      const frame = page.locator('iframe[title="Local UI fixture (no token)"]');
      await googleButton.click();
      await frame.waitFor({ state: "attached" });
      assert.equal(await panel.isVisible(), false);
      const mountedFrame = await frame.elementHandle();
      if (size === "compact") {
        await panel.waitFor();
        assert.match(await panel.getByRole("status").innerText(), /Checking your request|正在验证/);
      }
      await page.evaluate(() => window.requestInteraction());
      await panel.waitFor();
      await panel.getByText(/checkbox below|勾选下方/).waitFor();
      assert.equal(await panel.evaluate(element => element.matches(":modal")), true);
      assert.equal(await frame.evaluate((element, previous) => element === previous, mountedFrame), true);
      assert.equal(await frame.getAttribute("data-size"), size);
      const box = await panel.boundingBox();
      assert.ok(Math.abs(box.x + box.width / 2 - width / 2) <= 1 && Math.abs(box.y + box.height / 2 - height / 2) <= 1);
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth));
      const cancel = panel.getByRole("button", { name: /Cancel verification|取消验证/ });
      assert.ok((await cancel.boundingBox()).height >= 44);
      if (size === "flexible") {
        for (const layoutWidth of [320, 305]) {
          await page.setViewportSize({ width: layoutWidth, height: 640 });
          assert.equal(await frame.evaluate((element, previous) => element === previous, mountedFrame), true);
          assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth), `widget overflows at ${layoutWidth}px`);
        }
      }
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await page.waitForFunction(() => /Continue with Google|使用 Google 账号继续/.test(document.activeElement?.textContent || ""));
      await googleButton.click();
      await frame.waitFor({ state: "attached" });
      await page.evaluate(() => window.requestInteraction());
      await cancel.click();
      await panel.waitFor({ state: "detached" });
      assert.equal(submissions, 0);
    });
  }
});

test("Google sign-in retries incomplete or stalled requests and ignores replies after leaving", async ctx => {
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  ctx.after(() => browser.close());
  const page = await browser.newPage({ locale: "en-US", serviceWorkers: "block" });
  const target = "https://accounts.google.com/o/oauth2/v2/auth?test=local";
  const success = { url: target, redirect: true };
  let reply = {};
  let redirects = 0;
  await page.clock.install();
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.href === target) {
      redirects++;
      return route.fulfill({ contentType: "text/html", body: "<p>Local redirect fixture</p>" });
    }
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === "/api/auth/get-session") return route.fulfill({ json: null });
    if (url.pathname === "/api/auth/sign-in/social") return route.fulfill({ json: reply });
    return url.pathname.startsWith("/api/") ? route.abort() : route.continue();
  });
  await page.addInitScript(() => {
    window.turnstile = {
      render(_host, options) {
        queueMicrotask(() => options.callback("local-fixture"));
        return "local-widget";
      },
      remove() {},
    };
    // Hold an already received response so abort alone cannot prevent a late redirect.
    const fetch = window.fetch;
    window.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (window.delaySignIn && response.url.endsWith("/api/auth/sign-in/social")) {
        const data = await response.json();
        window.delaySignIn = false;
        window.signInSignal = options.signal;
        await new Promise(resolve => { window.releaseSignIn = resolve; });
        return Response.json(data);
      }
      return response;
    };
  });
  const signIn = page.getByRole("button", { name: "Continue with Google" });
  const retry = async () => {
    await page.getByRole("alert").filter({ hasText: "Google sign in failed" }).waitFor({ timeout: 5000 });
    assert.ok(await signIn.isEnabled());
  };
  const delay = async () => {
    await page.evaluate(() => { window.delaySignIn = true; window.releaseSignIn = null; });
    await signIn.click();
    await page.waitForFunction(() => !!window.releaseSignIn);
    assert.ok(await page.getByRole("button", { name: "Redirecting to Google..." }).isDisabled());
  };

  await page.goto(new URL("/auth", origin).href);
  await signIn.click();
  await retry();
  reply = success;
  await delay();
  await page.clock.fastForward(21_000);
  await retry();
  assert.equal(await page.evaluate(() => window.signInSignal.aborted), true);
  await page.evaluate(() => window.releaseSignIn());

  await delay();
  await page.locator('main a[href="/privacy"]').click();
  await page.waitForURL(new URL("/privacy", origin).href);
  await page.waitForFunction(() => window.signInSignal?.aborted);
  await page.evaluate(() => window.releaseSignIn());
  await page.goBack();
  await signIn.waitFor();
  assert.equal(redirects, 0);
  await signIn.click();
  await page.waitForURL(target);
  assert.equal(redirects, 1);
});

test("signed-in studio uploads two photos and submits generation without requesting Turnstile", async ctx => {
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  ctx.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  const user = { id: "studio-fixture", name: "Studio Fixture", email: "studio@example.invalid" };
  const presigns = [], uploads = [], generations = [], challenges = [];
  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname === "challenges.cloudflare.com") challenges.push(url.pathname);
    if (url.pathname === "/api/auth/get-session" && request.method() === "GET") {
      return route.fulfill({ json: { user, session: { userId: user.id } }, headers: {
        "Access-Control-Allow-Origin": origin.origin, "Access-Control-Allow-Credentials": "true",
      } });
    }
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === "/api/credits") return route.fulfill({ json: { balance: 100 } });
    if (url.pathname === "/api/uploads/presign" && request.method() === "POST") {
      presigns.push(request);
      const object = new URL(`/media/refs/${user.id}/${presigns.length}.jpg`, origin).href;
      return route.fulfill({ json: { mode: "r2", uploadUrl: object, url: object } });
    }
    if (url.pathname.startsWith(`/media/refs/${user.id}/`) && request.method() === "PUT") {
      uploads.push(request);
      return route.fulfill({ status: 201 });
    }
    if (url.pathname === "/api/packs" && request.method() === "POST") {
      generations.push(request);
      return route.fulfill({ status: 402, json: { code: "INSUFFICIENT_CREDITS" } });
    }
    return request.method() === "GET" ? route.continue() : route.abort();
  });
  await page.goto(new URL("/studio", origin).href);
  await page.getByTestId("studio-credit-balance").getByText(/^(Credits:\s*|当前余额：\s*)100$/).waitFor();
  const generate = page.getByRole("button", {
    name: /Generate HD Pack|一键生成高清表情包/,
  });
  const images = await page.evaluate(() => [2, 4].map(size => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    return canvas.toDataURL("image/png").split(",")[1];
  }));
  await Promise.all([
    ...[1, 2].map(number => page.waitForResponse(response =>
      response.request().method() === "PUT" && response.url().endsWith(`/${number}.jpg`))),
    page.locator('input[type="file"]').setInputFiles(images.map((png, index) => ({
      name: `photo-${index}.png`, mimeType: "image/png", buffer: Buffer.from(png, "base64"),
    }))),
  ]);
  await page.getByTestId("step1-skip-to-pack-btn").click();
  await page.getByTestId("studio-stage-3").waitFor();
  await generate.click();
  if (isBillingPageEnabled()) {
    await page.getByText(/Please top up on Pricing|请先前往积分页面充值/).waitFor();
  } else {
    await page.getByText(/^(Insufficient credits \(needs \d+\)\.|积分不足（需要 \d+ 积分）。)$/).waitFor();
    assert.equal(await page.getByText(/top up on Pricing|前往.*充值/i).count(), 0);
  }
  assert.equal(presigns.length, 2);
  assert.equal(uploads.length, 2);
  assert.equal(generations.length, 1);
  // The uploads run in parallel. Identify each photo by its pixels, regardless of PUT order.
  const byWidth = new Map();
  for (const upload of uploads) {
    const width = await page.evaluate(async bytes => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      const width = image.width;
      image.close();
      return width;
    }, [...upload.postDataBuffer()]);
    byWidth.set(width, upload.url());
  }
  assert.deepEqual(new Set(byWidth.keys()), new Set([2, 4]));
  assert.deepEqual(generations[0].postDataJSON().references.map(({ url, role }) => ({ url, role })), [
    { url: byWidth.get(2), role: "character" },
    { url: byWidth.get(4), role: "outfit" },
  ]);
  for (const request of [...presigns, ...generations]) assert.equal(await request.headerValue("x-turnstile-token"), null);
  assert.deepEqual(challenges, []);
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("uploaded studio references and roles survive locale reload without re-uploading, and stay isolated across accounts", async ctx => {
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  ctx.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  let activeUser = { id: "draft-user-a", name: "User A", email: "a@example.invalid" };
  const presigns = [];
  const previewCalls = [];
  let pngBuffer = Buffer.alloc(0);

  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === "/api/auth/get-session" && request.method() === "GET") {
      return route.fulfill({
        json: { user: activeUser, session: { userId: activeUser.id } },
        headers: {
          "Access-Control-Allow-Origin": origin.origin,
          "Access-Control-Allow-Credentials": "true",
        },
      });
    }
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === "/api/credits") return route.fulfill({ json: { balance: 100 } });
    if (url.pathname === "/api/uploads/presign" && request.method() === "POST") {
      presigns.push(request);
      const object = new URL(`/media/refs/${activeUser.id}/11111111-2222-4333-8444-00000000000${presigns.length}.jpg`, origin).href;
      return route.fulfill({ json: { mode: "r2", uploadUrl: object, url: object } });
    }
    if (url.pathname.startsWith(`/media/refs/${activeUser.id}/`) && request.method() === "PUT") {
      return route.fulfill({ status: 201 });
    }
    if (url.pathname === "/api/uploads/preview" && request.method() === "POST") {
      const body = request.postDataJSON();
      previewCalls.push({ userId: activeUser.id, urls: body.urls });
      const items = (body.urls || [])
        .filter((u) => u.includes(`/media/refs/${activeUser.id}/`))
        .map((u) => ({ url: u, previewUrl: `${u}?signature=restored` }));
      return route.fulfill({ json: { items } });
    }
    if (url.pathname.startsWith("/media/refs/") && request.method() === "GET") {
      return route.fulfill({ status: 200, contentType: "image/png", body: pngBuffer });
    }
    return request.method() === "GET" ? route.continue() : route.abort();
  });

  await page.goto(new URL("/studio", origin).href);
  await page.getByTestId("studio-credit-balance").getByText(/^(Credits:\s*|当前余额：\s*)100$/).waitFor();

  const pngBase64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ff6b6b";
    ctx.fillRect(0, 0, 4, 4);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  pngBuffer = Buffer.from(pngBase64, "base64");

  await Promise.all([
    page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("000000000002.jpg")),
    page.locator('input[type="file"]').setInputFiles(["a.png", "b.png"].map(name => ({
      name, mimeType: "image/png", buffer: pngBuffer,
    }))),
  ]);

  // Change second reference role from default "outfit" to "prop" and ensure draft persisted
  const roleSelects = page.locator("select").filter({ has: page.locator('option[value="prop"]') });
  assert.equal(await roleSelects.count(), 2);
  await roleSelects.nth(1).selectOption("prop");
  await page.waitForFunction(key => {
    const raw = sessionStorage.getItem(key);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.references) && parsed.references.length === 2 && parsed.references[1].role === "prop";
  }, studioDraftKey(activeUser.id));

  // Switch locale (which triggers window.location.reload())
  const localeSelect = page.locator("header select");
  const nextLocale = (await localeSelect.inputValue()) === "zh" ? "en" : "zh";
  await Promise.all([
    page.waitForResponse(r => r.url().includes("/api/uploads/preview")),
    localeSelect.selectOption(nextLocale),
  ]);

  // Both photos and their exact roles survive without any new presign upload!
  await page.waitForFunction(() => document.querySelectorAll('select option[value="prop"]').length === 2);
  assert.equal(presigns.length, 2);
  assert.equal(previewCalls.length, 1);
  assert.equal(await roleSelects.count(), 2);
  assert.equal(await roleSelects.nth(0).inputValue(), "character");
  assert.equal(await roleSelects.nth(1).inputValue(), "prop");

  // Switching to a different account in the same tab restores zero references from user A.
  const originalUser = activeUser;
  activeUser = { id: "draft-user-b", name: "User B", email: "b@example.invalid" };
  await page.reload();
  await page.getByTestId("studio-credit-balance").getByText(/^(Credits:\s*|当前余额：\s*)100$/).waitFor();
  assert.equal(await roleSelects.count(), 0);
  assert.equal(previewCalls.length, 1, "Account B must not request preview URLs for Account A references");
  await page.locator("#studio-prompt").fill("User B's new character");
  activeUser = originalUser;
  await page.reload();
  await page.getByTestId("studio-stage-1").waitFor();
  assert.equal(await roleSelects.count(), 2, "Returning to A must restore both photos");
  assert.equal(await roleSelects.nth(1).inputValue(), "prop");
  assert.equal(await page.locator("#studio-prompt").inputValue(), "");
  assert.equal(presigns.length, 2);
  assert.deepEqual(previewCalls[1], previewCalls[0]);
});
