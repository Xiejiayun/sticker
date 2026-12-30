import { chromium, firefox, webkit } from "playwright-core";

export async function launchBrowser(suite) {
  const name = process.env.STICKER_TEST_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome");
  let browser;
  if (name === "msedge" || name === "chrome") browser = await chromium.launch({ channel: name });
  else if (name === "firefox") browser = await firefox.launch();
  else if (name === "webkit") browser = await webkit.launch();
  else throw new Error("STICKER_TEST_BROWSER must be msedge, chrome, firefox or webkit");
  suite.after(() => browser.close());
  return browser;
}
