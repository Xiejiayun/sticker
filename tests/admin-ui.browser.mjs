import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright-core";

// Render the real client component without creating a public admin route.
// All page and API responses are local fixtures.
async function openDrawer(t, onAdjustment, getBalance = () => 5) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { useState } from "react";
        import { UserDetailDrawer } from "./src/components/admin/UserDetailDrawer";

        function Fixture() {
          const [open, setOpen] = useState(false);
          return <>
            <button onClick={() => setOpen(true)}>View account</button>
            {open && <UserDetailDrawer lang="en" userId="target" adminEmail="admin@example.invalid"
              onClose={() => setOpen(false)} onDataChanged={() => window.refreshes++}
              onNotify={(message, tone) => {
                window.lastMessage = message;
                window.notifications.push(tone);
              }} />}
          </>;
        }
        window.refreshes = 0;
        window.notifications = [];
        createRoot(document.getElementById("root")).render(<Fixture />);
      `,
    },
    bundle: true,
    jsx: "automatic",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));

  const origin = "http://127.0.0.1:4387";
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") {
      return route.fulfill({ contentType: "text/html", body: '<!DOCTYPE html><div id="root"></div>' });
    }
    if (url.pathname === "/api/admin/users/target" && method === "GET") {
      return route.fulfill({ json: {
        user: { id: "target", name: "Local", email: "target@example.invalid", createdAt: "2026-01-01" },
        wallet: { balance: getBalance() }, sessions: [], accounts: [], ledger: [], orders: [], packs: [],
      } });
    }
    if (url.pathname === "/api/admin/users/target/credits" && method === "POST") return onAdjustment(route);
    return route.abort();
  });
  await page.goto(origin);
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.getByRole("button", { name: "View account" }).click();
  await page.getByRole("spinbutton").waitFor();
  return page;
}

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
  await amount.fill("3");
  await reason.fill("Support");
  await submit.click();
  await page.waitForFunction(() => window.refreshes === 2);
  assert.notEqual(calls[2].requestId, calls[0].requestId);
  assert.equal(balance, 11);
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
  assert.equal(await amount.inputValue(), "");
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
