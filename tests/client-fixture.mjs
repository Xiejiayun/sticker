import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";

// Render private or feature-gated components without enabling public routes.
// All page and API responses are local fixtures.
export async function mountClient(t, fixture, onRequest) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        ${fixture}
        createRoot(document.getElementById("root")).render(<Fixture />);
      `,
    },
    bundle: true,
    jsx: "automatic",
    write: false,
    define: { "process.env": '{}', "process.env.NODE_ENV": '"production"' },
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
    return onRequest(route, url, method);
  });
  await page.goto(origin);
  await page.addScriptTag({ content: outputFiles[0].text });
  return page;
}
