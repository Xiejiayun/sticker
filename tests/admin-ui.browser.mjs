import assert from "node:assert/strict";
import test from "node:test";
import { mountClient as mountAdmin } from "./client-fixture.mjs";

async function openDrawer(t, onAdjustment, getBalance = () => 5, onRead) {
  const page = await mountAdmin(t, `
    import { useState } from "react";
    import { UserDetailDrawer } from "./src/components/admin/UserDetailDrawer";

    function Fixture() {
      const [open, setOpen] = useState(false);
      const [userId, setUserId] = useState("target");
      window.selectUser = setUserId;
      return <>
        <button onClick={() => setOpen(true)}>View account</button>
        {open && <UserDetailDrawer lang="en" userId={userId} adminEmail="admin@example.invalid"
          onClose={() => setOpen(false)} onDataChanged={() => window.refreshes++}
          onNotify={(message, tone) => {
            window.lastMessage = message;
            window.notifications.push(tone);
          }} />}
      </>;
    }
    window.refreshes = 0;
    window.notifications = [];
  `, (route, url, method) => {
    const userId = url.pathname.match(/^\/api\/admin\/users\/(\w+)$/)?.[1];
    if (userId && method === "GET") {
      const detail = {
        user: { id: userId, name: userId, email: `${userId}@example.invalid`, createdAt: "2026-01-01" },
        wallet: { balance: getBalance() }, pendingSignupBonus: 0,
        sessions: [], accounts: [], ledger: [], orders: [], packs: [],
      };
      return onRead ? onRead(route, detail) : route.fulfill({ json: detail });
    }
    if (url.pathname === "/api/admin/users/target/credits" && method === "POST") return onAdjustment(route);
    return route.abort();
  });
  await page.getByRole("button", { name: "View account" }).click();
  await page.getByRole("spinbutton").waitFor();
  return page;
}

test("switching admin accounts clears unrelated edits and cancels the previous detail read", { timeout: 30_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const page = await openDrawer(t, route => route.abort(), undefined, async (route, detail) => {
    if (detail.user.id !== "slow") return route.fulfill({ json: detail });
    started.resolve();
    await release.promise;
    await route.fulfill({ json: detail });
    finished.resolve();
  });
  const select = id => page.evaluate(userId => window.selectUser(userId), id);
  const amount = page.getByRole("spinbutton");
  const reason = page.getByRole("textbox");
  await amount.fill("11");
  await reason.fill("First account");
  const cancelled = page.waitForEvent("requestfailed", {
    predicate: request => request.url().endsWith("/users/slow"), timeout: 5000,
  }).then(() => true, () => false);
  try {
    await select("slow");
    await started.promise;
    await select("second");
    await page.getByText("second@example.invalid").waitFor();
    assert.equal(await amount.inputValue(), "");
    assert.equal(await reason.inputValue(), "");
    assert.equal(await cancelled, true);
  } finally {
    release.resolve();
  }
  await finished.promise;
  assert.equal(await page.getByText("second@example.invalid").count(), 1);
  assert.equal(await page.getByText("slow@example.invalid").count(), 0);
});

test("a committed adjustment can refresh the list without notifying or resetting a different account", { timeout: 30_000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const page = await openDrawer(t, async route => {
    started.resolve();
    await release.promise;
    return route.fulfill({ json: { ok: true, changed: true, oldBalance: 5, newBalance: 8, delta: 3 } });
  });
  const amount = page.getByRole("spinbutton");
  await amount.fill("3");
  await page.getByRole("textbox").fill("Correction");
  await page.getByRole("button", { name: "Apply Adjustment" }).click();
  try {
    await started.promise;
    await page.evaluate(() => window.selectUser("second"));
    await page.getByText("second@example.invalid").waitFor();
    await amount.fill("9");
  } finally {
    release.resolve();
  }
  await page.waitForFunction(() => window.refreshes === 1);
  assert.deepEqual(await page.evaluate(() => window.notifications), []);
  assert.equal(await amount.inputValue(), "9");
  assert.equal(await page.getByText("second@example.invalid").count(), 1);
});

test("admin detail with another account ID never exposes the adjustment form", async t => {
  const page = await openDrawer(t, route => route.abort(), undefined, (route, detail) => {
    if (detail.user.id === "second") detail.user.id = "target";
    return route.fulfill({ json: detail });
  });
  await page.evaluate(() => window.selectUser("second"));
  await page.getByText("Action failed, please try again").waitFor({ timeout: 3000 });
  assert.equal(await page.getByRole("spinbutton").count(), 0);
  assert.equal(await page.getByText(/@example.invalid/).count(), 0);
});

const dashboard = `
  import { AdminDashboard } from "./src/components/admin/AdminDashboard";
  function Fixture() {
    return <AdminDashboard locale="en" adminEmail="operator@example.invalid" currentSessionId={null} />;
  }
`;

function overviewWithPack(id) {
  return {
    users: { total: 1, new24h: 0, new7d: 0, active24h: 1, active7d: 1, withPacks: 1 },
    sessions: { active: 1, logins24h: 1, logins7d: 1 },
    packs: { total: 1, completed: 0, failed: 0, stuck: 1, avgPerUser: 1, successRate: null,
      last7d: 1, last24h: 1, grid3x3: 1, grid4x4: 0 },
    credits: { totalBalance: 20, netConsumed: 10, lookbookExplores: 0, storeAssetGenerations: 0 },
    billing: { revenueByCurrency: [], pendingOrders: 0, failedOrders: 0, paidOrders: 0 },
    dailyTrends: [], topStyles: [], topThemes: [], topCreators: [], recentLogins: [],
    runtimeConfig: { adminCount: 1, adminEmail: "operator@example.invalid", allowlistEmails: [],
      gridCosts: { "3x3": 10, "4x4": 15 }, allowlistCount: 0 },
    stuckPacks: [{ id, userId: "target", userEmail: "target@example.invalid", status: "PROCESSING",
      gridSize: "3x3", styleId: "chibi-handdrawn", creditsCost: 10, updatedAt: "2026-01-01" }],
  };
}

test("admin refunds require the selected pack, an explicit refund and a valid balance", { timeout: 30_000 }, async t => {
  const id = "11111111-2222-4333-8444-555555555555";
  const receipt = { ok: true, refunded: true, packId: id, balance: 30 };
  const cases = [
    [{ json: { ...receipt, refunded: false } }, "Refund unconfirmed"],
    [{ json: { ...receipt, packId: "another" } }, "Refund unconfirmed"],
    [{ json: { ...receipt, balance: -1 } }, "Refund unconfirmed"],
    [{ status: 503, json: {} }, "Refund unconfirmed"],
    [{ status: 409, json: {} }, "No credits were refunded by this request"],
    [{ json: receipt }, "Marked failed & refunded. User balance: 30"],
  ];
  let requests = 0;
  const page = await mountAdmin(t, dashboard, (route, url, method) => {
    if (url.pathname === "/api/admin/overview") return route.fulfill({ json: { overview: overviewWithPack(id) } });
    if (url.pathname === `/api/admin/packs/${id}/fail-and-refund` && method === "POST") {
      return route.fulfill(cases[requests++][0]);
    }
    return route.abort();
  });
  const action = page.getByRole("button", { name: "Fail & Refund" });
  for (const [, message] of cases) {
    await action.waitFor();
    await Promise.all([page.waitForResponse("**/api/admin/overview", { timeout: 5000 }), action.click()]);
    await page.getByRole("status").filter({ hasText: message }).waitFor({ timeout: 3000 });
  }
  assert.equal(requests, cases.length);
});

test("drawer feedback stays with the active user until the next result or close", { timeout: 30_000 }, async t => {
  const id = "11111111-2222-4333-8444-555555555555";
  let attempts = 0;
  const page = await mountAdmin(t, dashboard, (route, url, method) => {
    if (url.pathname === "/api/admin/overview") return route.fulfill({ json: { overview: overviewWithPack(id) } });
    if (url.pathname === "/api/admin/users/target" && method === "GET") {
      return route.fulfill({ json: {
        user: { id: "target", name: "Local", email: "target@example.invalid", createdAt: "2026-01-01" },
        wallet: { balance: attempts < 2 ? 5 : 8 }, pendingSignupBonus: 0,
        accounts: [], sessions: [], ledger: [], orders: [], packs: [],
      } });
    }
    if (url.pathname === "/api/admin/users/target/credits" && method === "POST") {
      if (++attempts === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { ok: true, changed: true, oldBalance: 5, newBalance: 8, delta: 3 } });
    }
    return route.abort();
  });
  const open = page.getByRole("button", { name: "target@example.invalid" });
  const submit = page.getByRole("button", { name: "Apply Adjustment" });
  await open.click();
  await page.getByRole("spinbutton").fill("3");
  await page.getByRole("textbox").fill("Support");
  await page.clock.install();
  await submit.click();
  const retry = page.getByRole("alert").filter({ hasText: "Retry in this form" });
  await retry.waitFor({ timeout: 3000 });
  await page.clock.fastForward(6500);
  assert.equal(await retry.isVisible(), true);
  await submit.click();
  const success = page.getByRole("status").filter({ hasText: "Adjusted credits: 5 → 8" });
  await success.waitFor();
  assert.equal(await retry.count(), 0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await open.click();
  await submit.waitFor();
  assert.equal(await success.count(), 0);
  assert.equal(attempts, 2);
});

test("a missing pending bonus cannot be mistaken for a zero bonus", async t => {
  const page = await openDrawer(t, assert.fail, undefined, (route, detail) => {
    if (detail.user.id === "legacy") delete detail.pendingSignupBonus;
    return route.fulfill({ json: detail });
  });
  await page.evaluate(() => window.selectUser("legacy"));
  await page.getByText("Action failed, please try again", { exact: true }).waitFor();
  assert.equal(await page.getByRole("spinbutton").count(), 0);
});

test("adjustment previews include pending signup credits while the profile shows only posted credits", async t => {
  const calls = [];
  const page = await openDrawer(t, route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, changed: true, oldBalance: 20, newBalance: 3, delta: -17 } });
  }, () => 3, (route, detail) => {
    if (!calls.length) {
      detail.wallet = detail.user.id === "target" ? null : { balance: 5 };
      detail.pendingSignupBonus = 20;
    }
    return route.fulfill({ json: detail });
  });
  const amount = page.getByRole("spinbutton");
  const preview = page.locator("form");
  await amount.fill("3");
  assert.match(await preview.innerText(), /20 → 23/);
  assert.equal(await page.getByText("0 cr", { exact: true }).count(), 1);
  assert.match(await preview.innerText(), /20-credit sign-up bonus/);
  await page.evaluate(() => window.selectUser("other"));
  await page.getByText("5 cr", { exact: true }).waitFor();
  await amount.fill("-24");
  await page.getByRole("textbox").fill("Correction");
  assert.match(await preview.innerText(), /25 → 1/);
  assert.ok(await page.getByRole("button", { name: "Apply Adjustment" }).isEnabled());
  await page.evaluate(() => window.selectUser("target"));
  await page.getByText("0 cr", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Set Target" }).click();
  await amount.fill("3");
  await page.getByRole("textbox").fill("Correction");
  assert.match(await preview.innerText(), /20 → 3/);
  await page.getByRole("button", { name: "Apply Adjustment" }).click();
  await checkRefreshedAdjustment(page, 3);
  assert.doesNotMatch(await preview.innerText(), /sign-up bonus/);
  assert.deepEqual(calls.map(({ mode, amount }) => [mode, amount]), [["set", 3]]);
  assert.equal(calls[0].expectedBalance, 20);
});

async function checkRefreshedAdjustment(page, balance) {
  // onDataChanged runs before React replaces the previous, disabled form.
  await page.getByText(`${balance} cr`, { exact: true }).waitFor();
  assert.equal(await page.getByRole("spinbutton").inputValue(), "");
  assert.equal(await page.getByRole("textbox").inputValue(), "");
}

test("a changed balance refreshes the preview and requires another click with the original inputs", async t => {
  const calls = [];
  let balance = 5;
  const page = await openDrawer(t, route => {
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) {
      balance = 30;
      return route.fulfill({ status: 409, json: { code: "BALANCE_CHANGED", currentBalance: balance } });
    }
    balance = 3;
    return route.fulfill({ json: { ok: true, changed: true, oldBalance: 30, newBalance: 3, delta: -27 } });
  }, () => balance);
  await page.getByRole("button", { name: "Set Target" }).click();
  const amount = page.getByRole("spinbutton");
  const reason = page.getByRole("textbox");
  const submit = page.getByRole("button", { name: "Apply Adjustment" });
  await amount.fill("3");
  await reason.fill("Correction");
  assert.match(await page.locator("form").innerText(), /5 → 3/);
  await submit.click();
  await page.waitForFunction(() => window.notifications[0] === "error");
  assert.equal(calls[0].expectedBalance, 5);
  assert.match(await page.evaluate(() => window.lastMessage), /balance changed.*review/i);
  await page.getByText("Preview: 30 → 3", { exact: true }).waitFor();
  assert.equal(await amount.inputValue(), "3");
  assert.equal(await reason.inputValue(), "Correction");
  assert.equal(calls.length, 1);
  await submit.click();
  await checkRefreshedAdjustment(page, 3);
  assert.deepEqual(calls[1], { ...calls[0], expectedBalance: 30 });
  assert.deepEqual(await page.evaluate(() => window.notifications), ["error", "success"]);
});

test("the same adjustment survives a lost response and a confirmed new grant gets its own ID", async t => {
  const calls = [];
  const received = new Set();
  let balance = 5;
  const page = await openDrawer(t, route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    const oldBalance = balance;
    if (!body.requestId || !received.has(body.requestId)) balance += body.amount;
    received.add(body.requestId);
    if (calls.length === 1) return route.abort("connectionreset");
    return route.fulfill({ json: {
      ok: true, changed: balance !== oldBalance, oldBalance, newBalance: balance, delta: balance - oldBalance,
    } });
  }, () => balance);
  const amount = page.getByRole("spinbutton");
  const reason = page.getByRole("textbox");
  const submit = page.getByRole("button", { name: "Apply Adjustment" });
  await amount.fill("3");
  await reason.fill("Support");
  await submit.click();
  await page.waitForFunction(() => window.notifications[0] === "error");
  assert.equal(await amount.inputValue(), "3");
  assert.equal(await reason.inputValue(), "Support");
  await submit.click();
  await page.waitForFunction(() => window.refreshes === 1);
  assert.equal(calls.length, 2);
  assert.equal(balance, 8);
  assert.match(calls[0].requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(calls[1], calls[0]);
  await checkRefreshedAdjustment(page, 8);
  await amount.fill("3");
  await reason.fill("Support");
  await submit.click();
  await page.waitForFunction(() => window.refreshes === 2);
  assert.notEqual(calls[2].requestId, calls[0].requestId);
  assert.deepEqual(calls.map(call => call.expectedBalance), [5, 5, 8]);
  assert.equal(balance, 11);
  await checkRefreshedAdjustment(page, 11);
});

test("incomplete or inconsistent adjustment receipts keep the form and original request ID", { timeout: 30_000 }, async t => {
  const calls = [];
  const receipt = { ok: true, changed: true, oldBalance: 5, newBalance: 8, delta: 3 };
  const malformed = [
    { ok: true },
    { ...receipt, ok: "true" },
    { ...receipt, changed: false },
    { ...receipt, delta: undefined },
    { ...receipt, oldBalance: -1, newBalance: 2 },
    { ...receipt, oldBalance: 5.5, newBalance: 8.5 },
    { ...receipt, oldBalance: 30, newBalance: 33 },
    { ...receipt, newBalance: 10 },
    { ...receipt, newBalance: 10, delta: 5 },
  ];
  const page = await openDrawer(t, route => {
    calls.push(route.request().postDataJSON());
    // The first grant was committed. Its replay reports the current wallet.
    return route.fulfill({ json: malformed[calls.length - 1] ??
      { ok: true, changed: false, oldBalance: 8, newBalance: 8, delta: 0 } });
  }, () => calls.length ? 8 : 5);
  const amount = page.getByRole("spinbutton");
  const reason = page.getByRole("textbox");
  const submit = page.getByRole("button", { name: "Apply Adjustment" });
  await amount.fill("3");
  await reason.fill("Support");
  for (let i = 0; i < malformed.length; i++) {
    await submit.click();
    await page.waitForFunction(n => window.notifications.length === n, i + 1);
    assert.equal(await page.evaluate(() => window.notifications.at(-1)), "error");
    assert.match(await page.evaluate(() => window.lastMessage), /Retry in this form/);
    assert.equal(await amount.inputValue(), "3");
    assert.equal(await reason.inputValue(), "Support");
    assert.equal(await page.evaluate(() => window.refreshes), 0);
  }
  await submit.click();
  await page.waitForFunction(() => window.refreshes === 1);
  assert.equal(calls.length, malformed.length + 1);
  for (const call of calls) assert.deepEqual(call, calls[0]);
  assert.equal(await page.evaluate(() => window.notifications.at(-1)), "success");
  assert.match(await page.evaluate(() => window.lastMessage), /8.*ledger/);
  await checkRefreshedAdjustment(page, 8);
});

test("a set receipt must match the target but its replay can reflect a later purchase", async t => {
  const calls = [];
  const page = await openDrawer(t, route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: calls.length === 1
      ? { ok: true, changed: true, oldBalance: 5, newBalance: 4, delta: -1 }
      : { ok: true, changed: false, oldBalance: 7, newBalance: 7, delta: 0 } });
  }, () => calls.length ? 7 : 5);
  await page.getByRole("button", { name: "Set Target" }).click();
  const amount = page.getByRole("spinbutton");
  await amount.fill("0");
  await page.getByRole("textbox").fill("Correction");
  const submit = page.getByRole("button", { name: "Apply Adjustment" });
  await submit.click();
  await page.waitForFunction(() => window.notifications.length === 1);
  assert.equal(await page.evaluate(() => window.notifications[0]), "error");
  assert.equal(await amount.inputValue(), "0");
  await submit.click();
  await page.waitForFunction(() => window.refreshes === 1);
  assert.deepEqual(calls[1], calls[0]);
  assert.match(await page.evaluate(() => window.lastMessage), /7.*ledger/);
  await checkRefreshedAdjustment(page, 7);
});

test("adjustments cannot overlap and changing an unconfirmed amount starts a new request", { timeout: 30_000 }, async t => {
  const calls = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const page = await openDrawer(t, async route => {
    calls.push(route.request().postDataJSON());
    started.resolve();
    await release.promise;
    return route.fulfill({ status: 503, json: { error: "Unavailable" } });
  });
  const amount = page.getByRole("spinbutton");
  await amount.fill("3");
  await page.getByRole("textbox").fill("Support");
  try {
    await page.locator("form").evaluate(form => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await started.promise;
    assert.equal(await amount.isDisabled(), true);
    assert.equal(await page.getByRole("textbox").isDisabled(), true);
    assert.equal(await page.getByRole("button", { name: "Set Target" }).isDisabled(), true);
  } finally {
    release.resolve();
  }
  await page.waitForFunction(() => window.notifications.length === 1);
  await amount.fill("4");
  await page.getByRole("button", { name: "Apply Adjustment" }).click();
  await page.waitForFunction(() => window.notifications.length === 2);
  assert.deepEqual(calls.map(call => call.amount), [3, 4]);
  assert.notEqual(calls[0].requestId, calls[1].requestId);
});
