import assert from "node:assert/strict";
import test from "node:test";
import { mountClient } from "./client-fixture.mjs";

async function mountPricing(t, onCredits) {
  return mountClient(t, `
    import { NextIntlClientProvider } from "next-intl";
    import { PricingClient } from "./src/components/pricing/PricingClient";
    import { resetCreditsStore, setCachedBalance } from "./src/lib/credits-client";

    // A wallet summary may already be cached when the pricing session resolves.
    resetCreditsStore("owner");
    setCachedBalance(42, "owner");
    function Fixture() {
      return <NextIntlClientProvider locale="en" messages={{}}>
        <PricingClient />
      </NextIntlClientProvider>;
    }
  `, (route, url, method) => {
    if (method === "GET" && url.pathname === "/api/auth/get-session") {
      const user = { id: "owner", name: "Buyer", email: "buyer@example.invalid" };
      return route.fulfill({ json: { user, session: { userId: user.id } } });
    }
    if (method === "GET" && url.pathname === "/api/credits") return onCredits(route, url);
    return route.abort();
  });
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

test("pricing publishes a settled zero balance and positive integer costs", { timeout: 30_000 }, async t => {
  const page = await mountPricing(t, route => route.fulfill({ json: {
    balance: 0, gridCosts: { "3x3": 11, "4x4": 17 },
  } }));
  await page.getByText("Current Balance: 0 Credits").waitFor();
  assert.match(await page.locator("body").innerText(), /3×3 packs cost 11 credits, 4×4 packs cost 17 credits/);
});
