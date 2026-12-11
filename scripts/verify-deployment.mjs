import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getLocaleDirection, supportedLocales } from '../src/i18n/locales.ts';
import publicRoutes from '../cloudflare/public-routes.json' with { type: 'json' };

const base = process.env.NEXT_PUBLIC_APP_URL || 'https://sticker.jeremyxie.com';
const buildId = (await readFile('.next/BUILD_ID', 'utf8')).trim();
let count = 0;

async function check(route, expected = 200, validate = () => {}, options = {}) {
  // Read-only retries allow the new version and its assets to propagate.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(new URL(route, base), {
        redirect: 'manual', signal: AbortSignal.timeout(20000), ...options,
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, expected, `${route}: HTTP ${response.status}`);
      validate(response, bytes.toString('utf8'), bytes);
      count++;
      return;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

for (const locale of supportedLocales) {
  for (const route of publicRoutes.pages.map(page => page || '/')) {
    await check(route, 200, (response, body) => {
      assert.equal(response.headers.get('x-sticker-rendering'), 'static');
      assert.equal(response.headers.get('x-sticker-locale'), locale);
      assert.equal(response.headers.get('content-language'), locale);
      assert.ok(body.includes(`lang="${locale}"`), `${route}: wrong document language`);
      assert.ok(body.includes(`dir="${getLocaleDirection(locale)}"`), `${route}: wrong document direction`);
      assert.ok(body.includes(buildId), `${route}: old build is still being served`);
      assert.ok(body.includes('brand-icon.svg'), `${route}: missing brand icon`);
      if (route === '/auth') {
        assert.ok(
          body.includes(locale === 'en' ? 'Continue with Google' : locale === 'zh' ? '使用 Google 账号继续' : 'Google'),
          'Google sign-in button missing'
        );
        assert.equal(body.includes('type="password"'), false, 'Email/password form must not be rendered');
      }
    }, { headers: { Cookie: `NEXT_LOCALE=${locale}` } });
  }
}
for (const locale of supportedLocales) {
  await check(`/${locale}/studio?style=pixel-retro`, 307, (response) => {
    const location = new URL(response.headers.get('location'), base);
    assert.equal(location.pathname, '/studio');
    assert.equal(location.searchParams.get('style'), 'pixel-retro');
    assert.ok((response.headers.get('set-cookie') || '').includes(`NEXT_LOCALE=${locale};`));
  });
}
for (const file of ['brand-icon.svg', 'favicon.ico', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'site.webmanifest']) {
  const expected = await readFile(`public/${file}`);
  await check(`/${file}`, 200, (_, __, bytes) => assert.ok(bytes.equals(expected), `${file}: deployed asset differs`));
}
await check('/studio?_rsc=deployment-check', 200, (response, body) => {
  assert.match(response.headers.get('content-type'), /text\/x-component/);
  assert.ok(body.length > 100);
}, { headers: { RSC: '1', Cookie: 'NEXT_LOCALE=zh' } });
await check('/api/health', 200, (_, body) => {
  const health = JSON.parse(body);
  assert.equal(health.ok, true);
  assert.equal(health.config.database, true);
  assert.equal(health.config.r2, true);
  assert.ok(['openai', 'openai-relay'].includes(health.config.aiProvider), `Unexpected aiProvider: ${health.config.aiProvider}`);
});
await check('/api/auth/get-session', 200, (_, body) => assert.equal(JSON.parse(body), null));
await check('/api/auth/sign-in/email', 400, (_, body) => {
  assert.equal(JSON.parse(body).code, 'EMAIL_PASSWORD_DISABLED', 'Expected email/password sign-in to be disabled');
}, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin },
  body: JSON.stringify({ email: 'release-check@example.invalid', password: 'Not-A-User-Password' }) });
if (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim()) {
  await check('/api/auth/sign-in/social', 403, (_, body) => {
    assert.equal(JSON.parse(body).code, 'TURNSTILE_REJECTED', 'Expected the Turnstile gate, not another 403');
  }, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin },
    body: JSON.stringify({ provider: 'google' }) });
}
for (const route of ['/api/packs', '/api/credits', '/api/packs/deployment-check', '/api/admin/overview']) await check(route, 401);
await check('/admin', 404);
await check('/pricing', 404);
await check('/__pages/en.html', 404);
for (const route of [
  '/api/uploads/presign',
  '/api/packs',
  '/api/characters/explore',
  '/api/themes/plan',
  '/api/billing/checkout',
  '/api/packs/deployment-check/assets',
]) {
  await check(route, 401, (_, body) => assert.equal(JSON.parse(body).error, 'Unauthorized'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(base).origin }, body: '{}',
  });
}
await check('/api/packs/deployment-check/thumb', 401, (_, body) => assert.equal(JSON.parse(body).error, 'Unauthorized'), {
  method: 'POST', headers: { 'Content-Type': 'image/webp', Origin: new URL(base).origin }, body: new Uint8Array([0]),
});
console.log(`Passed ${count} production checks for build ${buildId}. No images generated or credits charged.`);
