import http from 'node:http';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8');
const compile = file => ts.transpileModule(read(file), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
}).outputText;
const routes = {
  '/': ['text/html', '<!doctype html><html lang="en"><meta charset="utf-8"><title>Slicer browser checks</title><h1>Real Canvas export regression checks</h1><p>Local fixtures only. No AI, billing or production APIs.</p><pre></pre><script src="/jszip.min.js"></script><script type="module" src="/test.js"></script></html>'],
  '/test.js': ['text/javascript', read('tests/slicer.browser.mjs')],
  '/jszip.min.js': ['text/javascript', fs.readFileSync(require.resolve('jszip/dist/jszip.min.js'), 'utf8')],
  '/jszip.js': ['text/javascript', 'export default window.JSZip;'],
};
for (const name of fs.readdirSync(new URL('src/lib/slicer/', root)).filter(name => name.endsWith('.ts'))) {
  routes[`/${name.replace(/\.ts$/, '.js')}`] = ['text/javascript', compile(`src/lib/slicer/${name}`)
    .replaceAll('from "jszip"', 'from "./jszip.js"').replace(/from ["'](\.\/[\w-]+)["']/g, 'from "$1.js"')];
}
const interactive = process.argv.includes('--serve');
const server = http.createServer((req, res) => {
  const route = routes[req.url];
  if (!route) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': route[0], 'Cache-Control': 'no-store' });
  res.end(route[1]);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(Number(process.env.SLICER_TEST_PORT ?? (interactive ? 4318 : 0)), '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
if (interactive) {
  console.log(`Open ${origin} in a browser. Ctrl+C stops the server.`);
} else {
  let browser;
  try {
    browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome' });
    const page = await browser.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    await page.waitForFunction(() => /^(PASS|FAIL) /.test(document.title), null, { timeout: 180_000 });
    console.log(await page.locator('pre').innerText());
    if (!(await page.title()).startsWith('PASS ')) process.exitCode = 1;
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
