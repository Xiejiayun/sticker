import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import tailwind from "@tailwindcss/postcss";
import postcss from "postcss";
import { mountClient } from "./client-fixture.mjs";

async function mountPricing(t, onCredits, { account = () => "owner", onCheckout, props = {} } = {}) {
  return mountClient(t, `
    import { NextIntlClientProvider } from "next-intl";
    import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
    import { PricingClient } from "./src/components/pricing/PricingClient";
    import {
      fetchCreditsBalanceSummary, getCachedCreditsBalance, getCachedIsAdmin, getCachedStudioCosts,
      resetCreditsStore, setCachedBalance,
    } from "./src/lib/credits-client";

    // A wallet summary may already be cached when the pricing session resolves.
    resetCreditsStore("owner");
    setCachedBalance(42, "owner");
    window.refreshSummary = () => fetchCreditsBalanceSummary({ userId: "owner", force: true });
    window.readWallet = () => ({
      balance: getCachedCreditsBalance("owner"), costs: getCachedStudioCosts("owner"), admin: getCachedIsAdmin("owner"),
    });
    // This isolated fixture runs outside Next.js. Record the route passed to prefetch.
    window.prefetches = [];
    const router = { prefetch: href => window.prefetches.push(href) };
    function Fixture() {
      return <AppRouterContext.Provider value={router}>
        <NextIntlClientProvider locale="en" messages={{}}>
          <PricingClient {...${JSON.stringify(props)}} />
        </NextIntlClientProvider>
      </AppRouterContext.Provider>;
    }
  `, (route, url, method) => {
    if (method === "GET" && url.pathname === "/api/auth/get-session") {
      const id = account();
      if (!id) return route.fulfill({ json: null });
      const user = { id, name: "Buyer", email: id + "@example.invalid" };
      return route.fulfill({ json: { user, session: { userId: user.id } } });
    }
    if (method === "GET" && url.pathname === "/api/credits") return onCredits(route, url);
    if (method === "POST" && url.pathname === "/api/billing/checkout" && onCheckout) return onCheckout(route);
    return route.abort();
  });
}

async function stylePricing(page) {
  const from = resolve("src/app/globals.css");
  const { css } = await postcss([tailwind()]).process(await readFile(from, "utf8"), { from });
  await page.addStyleTag({ content: css });
}

test("pricing retains a valid wallet and quotes on invalid numeric updates", { timeout: 30_000 }, async t => {
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: -1.5, gridCosts: { "3x3": 2.5, "4x4": -2 },
    ledger: [{ id: "first", type: "PURCHASE", delta: 42, note: "Test purchase", createdAt: "2026-01-01" }],
  } }));
  await page.getByText("Test purchase").waitFor();
  const body = await page.locator("body").innerText();
  assert.match(body, /3×3 packs cost 10 credits, 4×4 packs cost 15 credits/);
  assert.match(body, /Current Balance: 42 Credits/);
});

test("pricing keeps package amounts, balances and long ledger notes inside their cards", { timeout: 30_000 }, async t => {
  const packId = "11111111-2222-4333-8444-555555555555";
  const note = "A".repeat(300);
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: 2147483647,
    ledger: [
      { id: "signup", type: "SIGNUP_BONUS", delta: 2147483647, note: null, createdAt: "2026-01-01" },
      { id: "adjust", type: "ADJUSTMENT", delta: -1000000, note, createdAt: "2026-01-01" },
      { id: "refund", type: "REFUND", delta: 15, note: `Auto refund for failed pack ${packId}`, createdAt: "2026-01-01" },
    ],
  } }));
  await stylePricing(page);
  await page.getByText(note).waitFor();
  await page.getByText("Current Balance: 2,147,483,647 Credits").waitFor();
  for (const [width, size, dir] of [[768, 100, "ltr"], [320, 200, "rtl"], [1280, 100, "ltr"]]) {
    await page.setViewportSize({ width, height: 740 });
    const layout = await page.evaluate(({ dir, size }) => {
      const root = document.documentElement;
      root.dir = dir;
      root.style.scrollbarGutter = "stable";
      document.body.style.fontFamily = "Verdana, system-ui, sans-serif";
      root.style.fontSize = size + "%";
      const cards = [...document.querySelectorAll(".sticker-card")];
      const fits = cards.every(card => {
        const { left, right } = card.getBoundingClientRect();
        return card.scrollWidth <= card.clientWidth + 1 && [...card.querySelectorAll("bdi, span, button, div")].every(el => {
          const box = el.getBoundingClientRect();
          return box.left >= left - 1 && box.right <= right + 1;
        });
      });
      return { count: cards.length, fits, scroll: root.scrollWidth > root.clientWidth };
    }, { dir, size });
    assert.deepEqual(layout, { count: 4, fits: true, scroll: false }, `${width}px / ${size}% / ${dir}`);
    const lines = await page.getByText("+2,147,483,647", { exact: true }).evaluate(amount => {
      const range = new Range();
      range.selectNodeContents(amount);
      return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
    });
    assert.equal(lines, 1, `ledger amount at ${width}px / ${size}%`);
  }
  assert.equal(await page.getByText(packId, { exact: true }).getAttribute("dir"), "ltr");
  assert.equal(await page.getByRole("button", { name: "Buy Now" }).count(), 3);
});

test("pricing keeps valid entries and a paid receipt when part of the credit history is unusable", { timeout: 30_000 }, async t => {
  const id = "11111111-2222-4333-8444-555555555555";
  const entry = { id: "valid", type: "ADJUSTMENT", note: "Correction", delta: -15, createdAt: "2026-01-01" };
  const invalid = { ...entry, id: "bad", type: "PURCHASE", note: "Invalid entry" };
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: 55,
    order: { id, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z" },
    ledger: [
      null, entry, { ...invalid, id: entry.id }, { ...invalid, note: 12 },
      { ...invalid, id: "" }, { ...invalid, delta: "15" }, { ...invalid, delta: 1.5 },
      { ...invalid, delta: 2_147_483_648 }, { ...invalid, delta: -2_147_483_649 }, { ...invalid, type: "UNKNOWN" },
      { ...invalid, type: {} }, { ...invalid, createdAt: "not-a-date" }, { ...invalid, createdAt: null },
      { ...entry, id: "refund", type: "REFUND", note: null, delta: 10 },
    ],
  } }), { props: { checkoutStatus: "success", checkoutOrderId: id } });
  await page.getByText("Current Balance: 55 Credits").waitFor({ timeout: 5000 });
  await page.getByText(/Payment confirmed! 50 credits/).waitFor();
  const history = page.locator("section");
  await page.getByText(/credit history could not be loaded in full/).waitFor();
  assert.match(await history.innerText(), /Correction/);
  assert.doesNotMatch(await history.innerText(), /Invalid entry|NaN|Invalid Date|1970/);
  assert.deepEqual(await history.locator("bdi").allTextContents(), ["-15", "+10"]);
  assert.equal(await page.getByRole("button", { name: "Buy Now" }).count(), 3);
});

test("an invalid ledger can recover to only hidden adjustments without a blank history section", { timeout: 30_000 }, async t => {
  const id = "11111111-2222-4333-8444-555555555555";
  let reads = 0;
  const page = await mountPricing(t, route => route.fulfill({ json: ++reads === 1
    ? { balance: 42, ledger: {} }
    : { balance: 0, ledger: [{ id: "rebate", type: "ADJUSTMENT", delta: 0, note: "Internal marker", createdAt: "2026-01-01" }] },
  }), { props: { checkoutStatus: "success", checkoutOrderId: id } });
  const notice = page.getByText(/credit history could not be loaded in full/);
  await notice.waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "Recheck" }).click();
  await page.getByText("Current Balance: 0 Credits").waitFor();
  assert.equal(await notice.count(), 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /Recent Credit History|Internal marker/);
  assert.equal(reads, 2);
});

test("pricing publishes a settled zero balance and positive integer costs", { timeout: 30_000 }, async t => {
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: 0, gridCosts: { "3x3": 11, "4x4": 17 },
  } }));
  await page.getByText("Current Balance: 0 Credits").waitFor();
  assert.match(await page.locator("body").innerText(), /3×3 packs cost 11 credits, 4×4 packs cost 17 credits/);
});

test("a delayed wallet response cannot replace a newer summary or its prices", { timeout: 30_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const page = await mountPricing(t, async (route, url) => {
    if (url.searchParams.has("summary")) return route.fulfill({ json: {
      balance: 13, readAtMicros: 200, gridCosts: { "3x3": 21, "4x4": 26 }, lookExploreCost: 4, isAdmin: true,
    } });
    started.resolve();
    await release.promise;
    return route.fulfill({ json: {
      balance: 20, readAtMicros: 100, gridCosts: { "3x3": 7, "4x4": 14 }, lookExploreCost: 2, isAdmin: false,
      ledger: [{ id: "older", type: "ADJUSTMENT", delta: 20, note: "Original credit", createdAt: "2026-01-01" }],
    } });
  });
  try {
    await started.promise;
    await page.evaluate(() => window.refreshSummary());
    await page.getByText("Current Balance: 13 Credits").waitFor({ timeout: 5000 });
    release.resolve();
    await page.getByText("Original credit").waitFor();
    const text = await page.locator("body").innerText();
    assert.match(text, /Current Balance: 13 Credits/);
    assert.match(text, /3×3 packs cost 21 credits, 4×4 packs cost 26 credits/);
    assert.deepEqual(await page.evaluate(() => window.readWallet()), {
      balance: 13, costs: { cost3x3: 21, cost4x4: 26, lookExploreCost: 4 }, admin: true,
    });
  } finally {
    release.resolve();
  }
});

test("a full wallet shares the price and admin flag even before a pending summary finishes", { timeout: 30_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const page = await mountPricing(t, async (route, url) => {
    if (url.searchParams.has("summary")) {
      started.resolve();
      await release.promise;
      return route.fulfill({ json: {
        balance: 20, readAtMicros: 100, gridCosts: { "3x3": 10, "4x4": 15 }, lookExploreCost: 2, isAdmin: false,
      } });
    }
    await started.promise;
    return route.fulfill({ json: {
      balance: 70, readAtMicros: 200, gridCosts: { "3x3": 21, "4x4": 26 }, lookExploreCost: 4, isAdmin: true, ledger: [],
    } });
  });
  const pending = page.evaluate(() => window.refreshSummary());
  try {
    await page.getByText("Current Balance: 70 Credits").waitFor({ timeout: 5000 });
    const current = { balance: 70, costs: { cost3x3: 21, cost4x4: 26, lookExploreCost: 4 }, admin: true };
    assert.deepEqual(await page.evaluate(() => window.readWallet()), current);
    release.resolve();
    await pending;
    assert.deepEqual(await page.evaluate(() => window.readWallet()), current);
  } finally {
    release.resolve();
    await pending;
  }
});

test("only an exact, settled order with positive credits confirms payment", { timeout: 30_000 }, async t => {
  const id = "aaaaaaaa-2222-4333-8444-555555555555";
  const paid = { id, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z" };
  const invalid = [
    { ...paid, id: "bbbbbbbb-2222-4333-8444-555555555555" },
    { ...paid, id: "bbbbbbbb-2222-4333-8444-555555555555", status: "FAILED", credited: false },
    { ...paid, status: "PENDING" }, { ...paid, status: "FAILED" }, { ...paid, status: "UNKNOWN" },
    { ...paid, credited: false }, { ...paid, credited: "false" },
    { ...paid, creditsGranted: 0 }, { ...paid, creditsGranted: -1 },
    { ...paid, creditsGranted: 1.5 }, { ...paid, creditsGranted: Number.MAX_SAFE_INTEGER + 1 },
    { ...paid, creditsGranted: undefined }, undefined,
  ];
  const reads = [];
  const page = await mountPricing(t, (route, url) => {
    const order = reads.length < invalid.length ? invalid[reads.length] : paid;
    reads.push(url.searchParams.get("orderId"));
    return route.fulfill({ json: { balance: 0, order } });
  }, { props: { checkoutStatus: "success", checkoutOrderId: id.toUpperCase() } });
  const retry = page.getByRole("button", { name: "Recheck" });
  for (let index = 0; index < invalid.length; index++) {
    await retry.waitFor({ timeout: 4000 });
    assert.doesNotMatch(await page.locator("body").innerText(), /Payment confirmed|This order did not settle/);
    const next = page.waitForResponse(response => response.url().includes("/api/credits?orderId="));
    await retry.click();
    await (await next).finished();
  }
  await page.getByText("Payment confirmed! 50 credits have been added to your wallet.").waitFor();
  assert.deepEqual(reads, Array(invalid.length + 1).fill(id));
  assert.equal(await retry.count(), 0);
});

async function installRequestClock(page) {
  // Playwright advances window timers, not the browser's native timeout signal.
  await page.clock.install();
  await page.evaluate(() => {
    AbortSignal.timeout = ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
      return controller.signal;
    };
  });
}

test("interrupted payment reads can recheck the same order without claiming a settlement result", { timeout: 30_000 }, async t => {
  const id = "aaaaaaaa-2222-4333-8444-555555555555";
  const reads = [];
  const stalled = Promise.withResolvers();
  const release = Promise.withResolvers();
  const page = await mountPricing(t, async (route, url) => {
    reads.push(url.searchParams.get("orderId"));
    if (reads.length === 1) return route.fulfill({ status: 503, json: {} });
    if (reads.length === 2) return route.fulfill({ contentType: "application/json", body: '{"balance":' });
    if (reads.length === 3) return route.abort("connectionreset");
    if (reads.length === 4) {
      stalled.resolve(route.request());
      await release.promise;
      return route.fulfill({ json: { balance: 7 } });
    }
    return route.fulfill({ json: {
      balance: 92, ledger: [],
      order: { id, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z" },
    } });
  }, { props: { checkoutStatus: "success", checkoutOrderId: id } });
  const retry = page.getByRole("button", { name: "Recheck" });
  try {
    await installRequestClock(page);
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (attempt === 4) {
        const request = await stalled.promise;
        const aborted = page.waitForEvent("requestfailed", { predicate: r => r === request });
        await page.clock.fastForward(21_000);
        await aborted;
      }
      await retry.waitFor({ timeout: 4000 });
      assert.equal(reads.length, attempt);
      assert.equal(await page.getByText(/credit history could not be loaded in full/).count(), 1);
      assert.doesNotMatch(await page.locator("body").innerText(), /Payment confirmed|did not settle|not posted yet/);
      await retry.click();
    }
    await page.getByText(/Payment confirmed! 50 credits/).waitFor();
    await page.getByText("Current Balance: 92 Credits").waitFor();
    assert.deepEqual(reads, Array(5).fill(id));
    assert.equal(await page.getByText(/credit history could not be loaded in full/).count(), 0);
    assert.equal(await retry.count(), 0);
  } finally {
    release.resolve();
  }
});

test("a matching pending order polls until an explicit failure", { timeout: 30_000 }, async t => {
  const id = "aaaaaaaa-2222-4333-8444-555555555555";
  let reads = 0;
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: 15, order: { id, status: ++reads === 1 ? "PENDING" : "FAILED", creditsGranted: 50, credited: false, paidAt: null },
  } }), { props: { checkoutStatus: "success", checkoutOrderId: id } });
  await page.getByText("Current Balance: 15 Credits").waitFor();
  assert.match(await page.getByRole("status").innerText(), /Confirming your payment/);
  await page.getByRole("alert").getByText(/This order did not settle/).waitFor();
  assert.equal(reads, 2);
  assert.equal(await page.getByRole("button", { name: "Recheck" }).count(), 0);
});

test("a malformed order link only requests the buyer's own wallet", { timeout: 30_000 }, async t => {
  const reads = [];
  const page = await mountPricing(t, (route, url) => {
    reads.push(url.search);
    return route.fulfill({ json: { balance: 19 } });
  }, { props: { checkoutStatus: "success", checkoutOrderId: "not-an-order" } });
  await page.getByText("Current Balance: 19 Credits").waitFor();
  assert.deepEqual(reads, [""]);
  assert.match(await page.locator("body").innerText(), /If you completed checkout/);
  assert.equal(await page.getByRole("button", { name: "Recheck" }).count(), 0);
});

for (const changed of ["summary", "full"]) {
  test(`pricing hides the previous buyer's account when a ${changed} response belongs to someone else`, { timeout: 30_000 }, async t => {
    const id = "11111111-2222-4333-8444-555555555555";
    const entry = { id: "entry", type: "ADJUSTMENT", note: "First buyer", delta: 42, createdAt: "2026-01-01" };
    let reads = 0;
    const page = await mountPricing(t, (route, url) => {
      if (++reads === 1) return route.fulfill({ json: {
        userId: "owner", balance: 42, ledger: [entry],
        gridCosts: { "3x3": 15, "4x4": 20 }, lookExploreCost: 3, isAdmin: true,
      } });
      assert.equal(url.searchParams.has("summary"), changed === "summary");
      return route.fulfill({ json: {
        userId: "other", balance: 75, ledger: [{ ...entry, note: "Second buyer" }],
        gridCosts: { "3x3": 55, "4x4": 60 }, lookExploreCost: 7, isAdmin: true,
        order: { id, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z" },
      } });
    }, { props: { checkoutStatus: "success", checkoutOrderId: id } });
    await page.getByText("First buyer").waitFor({ timeout: 5000 });
    if (changed === "summary") {
      await page.setViewportSize({ width: 320, height: 480 });
      await stylePricing(page);
      // A tall footer can keep the page scrolled past a much shorter replacement.
      await page.evaluate(() => {
        const footer = document.createElement("footer");
        footer.style.height = "150vh";
        document.body.append(footer);
        window.scrollTo(0, document.body.scrollHeight);
      });
      assert.ok(await page.evaluate(() => window.scrollY > innerHeight));
      await page.evaluate(() => window.refreshSummary());
    } else {
      await page.getByRole("button", { name: "Recheck" }).click();
    }
    const notice = page.getByRole("alert").filter({ hasText: /account has changed/ });
    await notice.waitFor({ timeout: 4000 });
    assert.ok(await notice.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }));
    assert.doesNotMatch(await page.locator("body").innerText(), /First buyer|Second buyer|Current Balance|Payment confirmed|Buy Now/);
    assert.deepEqual(await page.evaluate(() => window.readWallet()), { balance: null, costs: null, admin: false });
    assert.equal(reads, 2);
    const reloaded = page.waitForEvent("domcontentloaded");
    await page.getByRole("button", { name: "Reload page" }).click();
    await reloaded;
  });
}

for (const source of ["summary", "recheck", "checkout"]) {
  test(`a 401 during ${source} hides the wallet even before the session hook updates`, { timeout: 30_000 }, async t => {
    const id = "11111111-2222-4333-8444-555555555555";
    const expired = route => route.fulfill({ status: 401, contentType: "text/plain", body: "Unauthorized" });
    let reads = 0;
    const page = await mountPricing(t, route => {
      if (++reads > 1) return expired(route);
      return route.fulfill({ json: {
        userId: "owner", balance: 92, isAdmin: true, gridCosts: { "3x3": 11, "4x4": 20 }, lookExploreCost: 3,
        ledger: [{ id: "item", type: "PURCHASE", delta: 50, note: "Private purchase", createdAt: "2026-01-01" }],
        order: source === "recheck" ? null : {
          id, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z",
        },
      } });
    }, { onCheckout: expired, props: { checkoutStatus: "success", checkoutOrderId: id } });
    await page.getByText("Private purchase").waitFor();
    if (source !== "recheck") await page.getByText(/Payment confirmed/).waitFor();
    if (source === "summary") await page.evaluate(() => window.refreshSummary());
    else await page.getByRole("button", { name: source === "recheck" ? "Recheck" : "Buy Now" }).first().click();

    await page.getByRole("alert").filter({ hasText: "Please sign in to continue." }).waitFor({ timeout: 4000 });
    assert.deepEqual(await page.evaluate(() => window.readWallet()), { balance: null, costs: null, admin: false });
    assert.doesNotMatch(await page.locator("body").innerText(), /Private purchase|Current Balance|Payment confirmed|Buy Now|Recheck/);
    const signIn = page.getByRole("link", { name: "Sign In", exact: true });
    assert.equal(await signIn.getAttribute("href"), "/auth");
    await signIn.focus();
    assert.deepEqual(await page.evaluate(() => window.prefetches), ["/auth"]);
  });
}

test("a failed wallet read after switching accounts cannot show the former buyer's ledger or receipt", { timeout: 30_000 }, async t => {
  let owner = "owner";
  const orderId = "11111111-2222-4333-8444-555555555555";
  const page = await mountPricing(t, route => {
    if (owner !== "owner") return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: {
      balance: 92,
      ledger: [{ id: "purchase", type: "PURCHASE", delta: 50, note: "First buyer only", createdAt: "2026-01-01" }],
      order: { id: orderId, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z" },
    } });
  }, { account: () => owner, props: { checkoutStatus: "success", checkoutOrderId: orderId } });
  await page.getByText("First buyer only").waitFor();
  await page.getByText(/Payment confirmed/).waitFor();
  owner = "other";
  const failed = page.waitForResponse(response => response.url().includes("/api/credits") && response.status() === 503);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await (await failed).finished();
  assert.doesNotMatch(await page.locator("body").innerText(), /First buyer only|Recent Credit History|Payment confirmed|92 Credits/);
});

test("sign-out cancels an in-flight order lookup and hides the payment status", { timeout: 30_000 }, async t => {
  let owner = "owner";
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const orderId = "11111111-2222-4333-8444-555555555555";
  const page = await mountPricing(t, async route => {
    started.resolve(route.request());
    await release.promise;
    await route.fulfill({ json: {
      balance: 92,
      order: { id: orderId, status: "PAID", credited: true, creditsGranted: 50, paidAt: "2026-01-01T00:00:00Z" },
    } });
  }, { account: () => owner, props: { checkoutStatus: "success", checkoutOrderId: orderId } });
  try {
    const request = await started.promise;
    const aborted = page.waitForEvent("requestfailed", { predicate: r => r === request });
    owner = null;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const signIn = page.getByText("Sign In to Buy").first();
    await signIn.waitFor();
    await aborted;
    assert.doesNotMatch(await page.locator("body").innerText(), /Confirming your payment|Payment confirmed|Current Balance/);
    assert.deepEqual(await page.evaluate(() => window.prefetches), []);
    // WebKit can put a new link under the stationary cursor after sign-out.
    await signIn.dispatchEvent("mouseover");
    assert.deepEqual(await page.evaluate(() => window.prefetches), []);
    await signIn.focus();
    assert.deepEqual(await page.evaluate(() => window.prefetches), ["/auth"]);

    const nextLink = page.getByText("Sign In to Buy").nth(1);
    await nextLink.evaluate(link => {
      link.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      link.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.prefetches), ["/auth"]);
    await nextLink.dispatchEvent("mousemove");
    await nextLink.dispatchEvent("mousemove");
    await page.waitForFunction(() => window.prefetches.length >= 2);
    assert.deepEqual(await page.evaluate(() => window.prefetches), ["/auth", "/auth"]);
  } finally {
    release.resolve();
  }
});

test("checkout errors stay with the selected pack without taking focus from another link", { timeout: 30_000 }, async t => {
  const retry = Promise.withResolvers();
  const release = Promise.withResolvers();
  const scrolled = Promise.withResolvers();
  const purchases = [];
  const page = await mountPricing(t, route => route.fulfill({ json: { balance: 42 } }), {
    onCheckout: async route => {
      purchases.push(route.request().postDataJSON().packageId);
      if (purchases.length === 2) {
        retry.resolve();
        await release.promise;
      }
      if (purchases.length === 4) await scrolled.promise;
      await route.fulfill({ status: 503, json: {} });
    },
  });
  try {
    await stylePricing(page);
    await page.setViewportSize({ width: 320, height: 480 });
    const buy = page.getByRole("button", { name: "Buy Now" });
    const studio = buy.last();
    const alert = page.getByRole("alert");
    await studio.evaluate(button => button.scrollIntoView({ block: "end" }));
    await studio.press("Enter");
    await alert.getByText("Failed to start checkout").waitFor();
    assert.ok(await alert.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    }), "the failure should be visible without searching above the packs");
    assert.ok(await studio.evaluate(button => document.activeElement === button));
    assert.equal(await page.locator("button[aria-describedby]").count(), 1);
    assert.equal(await studio.getAttribute("aria-describedby"), await alert.getAttribute("id"));
    assert.ok(await studio.evaluate(button => button.closest(".sticker-card").contains(document.querySelector('[role="alert"]'))));

    await page.keyboard.press("Enter");
    await retry.promise;
    await alert.waitFor({ state: "detached" });
    const contact = page.locator('a[href^="mailto:"]');
    await contact.focus();
    release.resolve();
    await alert.waitFor();
    assert.ok(await contact.evaluate(link => document.activeElement === link && link.getBoundingClientRect().bottom <= innerHeight));

    await page.setViewportSize({ width: 812, height: 375 });
    await buy.first().click();
    await page.locator(".sticker-card").first().getByRole("alert").waitFor();
    assert.equal(await alert.count(), 1);
    assert.equal(await studio.getAttribute("aria-describedby"), null);
    const tops = await buy.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top));
    assert.ok(Math.max(...tops) - Math.min(...tops) <= 2, "an inline error should keep adjacent packs aligned");
    await studio.click();
    await alert.waitFor({ state: "detached" });
    await contact.focus();
    await page.evaluate(() => window.scrollTo(0, 0));
    scrolled.resolve();
    await alert.waitFor();
    assert.equal(await page.evaluate(() => window.scrollY), 0, "keep a deliberate scroll away from the focused link");
    assert.deepEqual(purchases, ["pack-studio", "pack-studio", "pack-starter", "pack-studio"]);
  } finally {
    scrolled.resolve();
    release.resolve();
  }
});

test("a stalled checkout releases purchases without redirecting or resubmitting", { timeout: 30_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const purchases = [];
  const page = await mountPricing(t, route => route.fulfill({ json: { balance: 42, ledger: [] } }), {
    onCheckout: async route => {
      purchases.push(route.request().postDataJSON().packageId);
      if (purchases.length > 1) return route.fulfill({ status: 503, json: {} });
      started.resolve(route.request());
      await release.promise;
      await route.fulfill({ json: { checkoutUrl: "/timed-out-order" } });
      finished.resolve();
    },
  });
  try {
    await installRequestClock(page);
    const buy = page.getByRole("button", { name: "Buy Now" });
    await buy.first().click();
    const request = await started.promise;
    assert.equal(await page.locator("button:disabled").count(), 3);
    const aborted = page.waitForEvent("requestfailed", { predicate: r => r === request, timeout: 5000 });
    await page.clock.fastForward(31_000);
    await aborted;
    await page.getByRole("alert").getByText(/Could not connect to checkout/).waitFor();
    assert.equal(await buy.count(), 3);
    await page.clock.fastForward(60_000);
    assert.deepEqual(purchases, ["pack-starter"]);

    await buy.nth(1).click();
    await page.getByText("Failed to start checkout").waitFor();
    release.resolve();
    await finished.promise;
    assert.deepEqual(purchases, ["pack-starter", "pack-creator"]);
    assert.equal(new URL(page.url()).pathname, "/");
  } finally {
    release.resolve();
  }
});

test("checkout stays locked through navigation and recovers on return or cancellation", { timeout: 30_000 }, async t => {
  const purchases = [];
  const page = await mountPricing(t, route => route.fulfill({ json: { balance: 42, ledger: [] } }), {
    onCheckout: route => {
      purchases.push(route.request().postDataJSON().packageId);
      return route.fulfill({ json: { checkoutUrl: "/local-checkout" } });
    },
  });
  await installRequestClock(page);
  const buy = page.getByRole("button", { name: "Buy Now" });
  const start = async index => {
    // A 204 keeps the pricing page in place. Firefox reports it as a canceled navigation.
    const destination = Promise.withResolvers();
    await page.route("**/local-checkout", async route => {
      await route.fulfill({ status: 204 });
      destination.resolve(route.request());
    }, { times: 1 });
    await buy.nth(index).click();
    assert.ok((await destination.promise).isNavigationRequest());
    assert.equal(new URL(page.url()).pathname, "/");
    assert.equal(await page.locator("button:disabled").count(), 3);
    await page.locator("button:disabled").last().evaluate(button => button.click());
  };

  await start(0);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await buy.nth(2).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.clock.fastForward(10_000);
  await start(1);
  await page.clock.fastForward(21_000);
  assert.equal(await page.locator("button:disabled").count(), 3, "the previous redirect cannot release a new one");
  await page.clock.fastForward(10_000);
  await page.getByRole("alert").getByText(/Could not connect to checkout/).waitFor();
  await buy.nth(2).waitFor();
  assert.deepEqual(purchases, ["pack-starter", "pack-creator"]);
  await start(2);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await buy.nth(2).waitFor();
  await page.clock.fastForward(31_000);
  assert.equal(await page.getByRole("alert").count(), 0);
  assert.deepEqual(purchases, ["pack-starter", "pack-creator", "pack-studio"]);
});

test("checkout verifies the displayed buyer and hides the wallet only on an account conflict", { timeout: 30_000 }, async t => {
  const requests = [];
  const page = await mountPricing(t, route => route.fulfill({ json: {
    userId: "owner", balance: 42, isAdmin: true,
    ledger: [{ id: "one", type: "ADJUSTMENT", delta: 42, note: "Owner entry", createdAt: "2026-01-01" }],
  } }), { onCheckout: route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: requests.length === 1 ? {} : { code: "ACCOUNT_CHANGED" } });
  } });
  await page.getByText("Owner entry").waitFor();
  const buy = page.getByRole("button", { name: "Buy Now" }).first();
  await buy.click();
  await page.getByText("Failed to start checkout").waitFor();
  const expected = { packageId: "pack-starter", locale: "en", expectedUserId: "owner" };
  assert.deepEqual(requests, [expected]);
  assert.equal((await page.evaluate(() => window.readWallet())).balance, 42);

  await buy.click();
  await page.getByRole("alert").filter({ hasText: /account has changed/ }).waitFor({ timeout: 4000 });
  assert.deepEqual(requests, [expected, expected]);
  assert.doesNotMatch(await page.locator("body").innerText(), /Owner entry|Current Balance|Buy Now/);
  assert.deepEqual(await page.evaluate(() => window.readWallet()), { balance: null, costs: null, admin: false });
  assert.ok(await page.getByRole("button", { name: "Reload page" }).isEnabled());
});

test("an old checkout cannot disable purchases or redirect a new buyer", { timeout: 30_000 }, async t => {
  let owner = "owner";
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let checkouts = 0;
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: 20,
    ledger: [{ id: owner, type: "ADJUSTMENT", delta: 20, note: owner + " entry", createdAt: "2026-01-01" }],
  } }), { account: () => owner, onCheckout: async route => {
    if (++checkouts > 1) return route.fulfill({ status: 503, json: {} });
    started.resolve();
    await release.promise;
    await route.fulfill({ json: { orderId: "33333333-2222-4333-8444-555555555555", checkoutUrl: "/previous-order" } });
    finished.resolve();
  } });
  try {
    await page.getByText("owner entry").waitFor();
    const buy = page.getByRole("button", { name: "Buy Now" }).first();
    await buy.click();
    await started.promise;
    const aborted = page.waitForEvent("requestfailed", {
      predicate: request => request.url().endsWith("/api/billing/checkout"),
    });
    owner = "other";
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByText("other entry").waitFor();
    assert.ok(await buy.isEnabled());
    await aborted;
    release.resolve();
    await finished.promise;
    await buy.click();
    await page.getByText("Failed to start checkout").waitFor();
    assert.equal(checkouts, 2);
    assert.equal(new URL(page.url()).pathname, "/");
  } finally {
    release.resolve();
  }
});
