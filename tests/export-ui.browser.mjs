import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import sharp from 'sharp';
import { createCopy } from '../src/i18n/copy.ts';
import { supportedLocales } from '../src/i18n/locales.ts';
import { derivePackIdFromRequest, UUID_RE } from '../src/lib/pack-request-id.ts';
import { pendingGenerationKey, studioDraftKey } from '../src/lib/studio-draft.ts';

const origin = new URL(process.env.EXPORT_UI_ORIGIN ?? 'http://127.0.0.1:4387');
assert.ok(origin.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname));
const id = '11111111-2222-4333-8444-555555555555';
const user = { id:'quality-fixture', name:'Quality Tester', email:'quality@example.invalid' };

// Share only the browser process. Each fixture owns its storage, routes, clock and downloads.
let browser;
test.before(async () => {
  browser = await chromium.launch({ channel:process.platform === 'win32' ? 'msedge' : 'chrome' });
});
test.after(async () => {
  if (!browser) return;
  const remaining = browser.contexts().length;
  await browser.close();
  assert.equal(remaining, 0, 'All export fixtures must close their contexts');
});

function pendingPack(page, owner = user.id) {
  return page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), pendingGenerationKey(owner));
}

function packReceipt(pack, remainingBalance) {
  return { packId:pack.id, status:pack.status, pack, remainingBalance };
}

async function browserFixture(suite, submit, { dims = 3, cellSize = 100, styleId = 'flat-vector', themeId = 'daily-essentials', distinctCells = false } = {}) {
  const context = await browser.newContext({ locale:'en-US', serviceWorkers:'block' });
  suite.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  suite.after(() => assert.deepEqual(errors, []));
  const master = await page.evaluate(({ dims, cellSize, styleId, distinctCells }) => {
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = dims*cellSize;
    const paint = sheet.getContext('2d');
    paint.fillStyle='white'; paint.fillRect(0,0,sheet.width,sheet.height);
    for (let index=0; index<dims*dims; index++) {
      const col=index%dims*cellSize, row=Math.floor(index/dims)*cellSize;
      if (distinctCells) {
        paint.fillStyle=`rgb(${(index + 1) * 20}, ${(index + 1) * 15}, ${240 - index * 20})`;
        paint.fillRect(col+20,row+20,cellSize-40,cellSize-40);
        continue;
      }
      paint.fillStyle='rgb(0,0,0)'; paint.fillRect(col+31,row+20,39,60);
      paint.fillStyle='#7f7f7f'; paint.fillRect(col+30,row+20,1,60);
      if (styleId === '3d-blindbox') {
        paint.fillStyle='rgb(249,230,219)'; paint.fillRect(col+20,row+35,15,20);
      }
      if (cellSize > 100) {
        paint.fillStyle='#232323'; paint.fillRect(col+20,row+20,cellSize-40,cellSize-40);
        paint.fillStyle='#919191'; paint.fillRect(col+19,row+20,1,cellSize-40);
        paint.fillStyle='#efefef';
        for (let stripe=100;stripe<cellSize-100;stripe+=2) paint.fillRect(col+stripe,row+100,1,cellSize-200);
      }
    }
    return sheet.toDataURL().split(',')[1];
  },{ dims, cellSize, styleId, distinctCells });
  const pack = { id, status:'COMPLETED', gridSize:`${dims}x${dims}`, themeId, styleId, userPrompt:'fixture',
    masterImageUrl:new URL('/media/fixture.png',origin).href, errorMessage:null, createdAt:'2026-11-29T00:00:00Z',
    slotsConfig:Array.from({length:dims*dims},(_,index) => ({ index,pose:'jump in place',caption:'' })) };
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/api/auth/get-session') return route.fulfill({ json:{ user,session:{userId:user.id} }, headers:{'Access-Control-Allow-Origin':origin.origin,'Access-Control-Allow-Credentials':'true'} });
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === '/api/credits') return route.fulfill({json:{balance:100}});
    if (request.method() === 'POST' && url.pathname === '/api/packs' && submit) {
      const packId = await derivePackIdFromRequest(user.id, request.postDataJSON().clientRequestId);
      return submit(route, { ...pack, id:packId });
    }
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname === `/api/packs/${id}`) return route.fulfill({json:{pack}});
    if (url.pathname === `/api/packs/${id}/assets`) return route.fulfill({json:{assets:{},creditCost:5}});
    if (url.pathname === '/media/fixture.png' || url.pathname.startsWith(`/media/packs/${user.id}/${id}/assets/`)) {
      return route.fulfill({contentType:'image/png',body:Buffer.from(master,'base64')});
    }
    return url.pathname.startsWith('/api/') ? route.abort() : route.continue();
  });
  return page;
}

async function installDeadlineClock(page) {
  // Playwright advances window timers but cannot advance Chromium's native signal deadline.
  await page.clock.install();
  await page.addInitScript(() => {
    AbortSignal.timeout = ms => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
      return controller.signal;
    };
  });
}

async function download(page, button, filename) {
  const [file] = await Promise.all([page.waitForEvent('download'),button.click()]);
  assert.equal(await file.failure(),null);
  if (filename) assert.match(file.suggestedFilename(),filename);
  const chunks=[];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function inspectFile(page, bytes, type) {
  // createImageBitmap can sniff a different format even with a PNG MIME type.
  if (type === 'image/png') assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  // Exercise the browser's own decoder even on engines without WebCodecs.
  const first = await page.evaluate(async ({ bytes, type }) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type }));
    try {
      const surface = document.createElement('canvas');
      surface.width = image.width;
      surface.height = image.height;
      const ctx = surface.getContext('2d');
      ctx.drawImage(image, 0, 0);
      const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
      let soft = 0;
      for (let off = 0; off < rgba.length; off += 4) {
        if (rgba[off] <= 8 && Math.abs(rgba[off + 3] - 128) <= 8) soft++;
      }
      const center = (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4;
      return { soft, red:rgba[center], cornerAlpha:rgba[3] };
    } finally {
      image.close();
    }
  }, { bytes:[...bytes], type });
  if (type === 'image/png') return { frames:[first] };

  // createImageBitmap only reads the first frame. Sharp stacks every GIF frame vertically.
  assert.equal(type, 'image/gif');
  const gif = sharp(bytes, { animated:true });
  const { width, pageHeight, pages, loop, delay } = await gif.metadata();
  const rgba = await gif.ensureAlpha().raw().toBuffer();
  const stride = width * pageHeight * 4;
  assert.equal(delay.length, pages);
  assert.equal(rgba.length, stride * pages);
  const center = (Math.floor(pageHeight / 2) * width + Math.floor(width / 2)) * 4;
  const frames = delay.map((ms, index) => {
    const frame = rgba.subarray(index * stride, (index + 1) * stride);
    let ink = 0, gold = 0;
    for (let off = 0; off < frame.length; off += 4) {
      if (frame[off] === 33 && frame[off + 1] === 28 && frame[off + 2] === 47) ink++;
      if (frame[off] === 255 && frame[off + 1] === 199 && frame[off + 2] === 69) gold++;
    }
    return { ms, ink, gold, cornerAlpha:frame[3], red:frame[center] };
  });
  assert.equal(first.red, frames[0].red);
  assert.equal(first.cornerAlpha, frames[0].cornerAlpha);
  return { plays:loop, frames };
}

for (const path of [`/en/packs/view?id=${id}`, `/en/packs/${id}`]) {
  test(`pack viewer drops the previous account's artwork and editor on ${path}`, { timeout:60000 }, async suite => {
    const page = await browserFixture(suite);
    const other = { ...user, id:'another-viewer' };
    const reads = [];
    let author = user;
    await page.clock.install();
    await page.route('**/api/auth/get-session*', route => route.fulfill({
      json:author && { user:author, session:{ userId:author.id } },
    }));
    await page.route('**/api/auth/sign-out', route => {
      author = null;
      return route.fulfill({ json:{ success:true } });
    });
    await page.route(`**/api/packs/${id}`, route => {
      reads.push(author?.id);
      return author === user ? route.fallback() : route.fulfill({ status:404, json:{} });
    });
    const changeSession = async next => {
      await page.clock.fastForward(6100);
      author = next;
      await Promise.all([
        page.waitForResponse('**/api/auth/get-session*'),
        page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
      ]);
    };
    const card = page.getByTestId('sticker-card-0');
    const zip = page.getByRole('button', { name:/Download native PNG ZIP/ });
    const modal = page.getByRole('dialog');
    await page.goto(new URL(path, origin).href);
    await card.waitFor();
    await page.getByTitle('Click to polish').first().click();
    await modal.waitFor();
    await changeSession(user);
    assert.equal(await modal.isVisible(), true);
    await changeSession(other);
    await page.getByText('Sticker pack not found', { exact:true }).waitFor({ timeout:5000 });
    assert.equal(await modal.count(), 0);
    assert.equal(await card.count(), 0);
    assert.equal(await zip.count(), 0);
    await changeSession(user);
    await card.waitFor();
    await zip.waitFor();
    assert.equal(await modal.count(), 0);
    await page.getByRole('button', { name:'Sign Out', exact:true }).click();
    await page.locator('main a[href$="/auth"]').waitFor({ timeout:5000 });
    assert.equal(await card.count(), 0);
    assert.equal(await zip.count(), 0);
    await page.reload();
    await page.locator('main a[href$="/auth"]').waitFor();
    assert.deepEqual(reads, [user.id, other.id, user.id]);
  });
}

test('confirmed sign-out hides artwork even when session refresh stalls or fails', { timeout:30000 }, async suite => {
  const page = await browserFixture(suite);
  const release = Promise.withResolvers();
  let current = 'first-session';
  await page.clock.install();
  await page.route('**/api/auth/get-session*', async route => {
    if (current === null) {
      await release.promise;
      return route.fulfill({ status:503, json:{} });
    }
    return route.fulfill({ json:{ user, session:{ id:current, userId:user.id } } });
  });
  await page.route('**/api/auth/sign-out', route => {
    current = null;
    return route.fulfill({ json:{ success:true } });
  });
  const card = page.getByTestId('sticker-card-0');
  const zip = page.getByRole('button', { name:/Download native PNG ZIP/ });
  const guest = page.locator('main a[href$="/auth"]');
  const signOut = page.getByRole('button', { name:'Sign Out', exact:true });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await card.waitFor();
  await zip.waitFor();
  try {
    await Promise.all([page.waitForRequest('**/api/auth/get-session*'), signOut.click()]);
    await guest.waitFor({ timeout:5000 });
    assert.equal(await card.count(), 0);
    assert.equal(await zip.count(), 0);
    assert.equal(await signOut.count(), 0);
    const failedRefresh = page.waitForResponse('**/api/auth/get-session*');
    release.resolve();
    assert.equal((await failedRefresh).status(), 503);
    await page.clock.fastForward(6100);
    assert.ok(await guest.isVisible());
    assert.equal(await card.count(), 0);
  } finally {
    release.resolve();
  }

  // A later login by the same user must be able to open the artwork again.
  current = 'next-session';
  await Promise.all([
    page.waitForResponse('**/api/auth/get-session*'),
    page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
  ]);
  await card.waitFor({ timeout:5000 });
  await signOut.waitFor();
  assert.equal(await guest.count(), 0);
});

test('a late sign-out cannot restore a newer signed-out account', { timeout:30000 }, async suite => {
  const page = await browserFixture(suite);
  const first = Promise.withResolvers();
  const second = { ...user, id:'second-author', name:'Second Author' };
  let current = user;
  await page.clock.install();
  await page.route('**/api/auth/get-session*', route => current
    ? route.fulfill({ json:{ user:current, session:{ id:current.id + '-login', userId:current.id } } })
    : route.fulfill({ status:503, json:{} }));
  await page.route('**/api/auth/sign-out', async route => {
    if (current === user) await first.promise;
    else current = null;
    return route.fulfill({ json:{ success:true } });
  });
  const button = page.getByRole('button', { name:'Sign Out', exact:true });
  const guest = page.locator('header a[href="/auth"]');
  await page.goto(new URL('/en/terms', origin).href);
  try {
    await Promise.all([page.waitForRequest('**/api/auth/sign-out'), button.click()]);
    await page.clock.fastForward(6100);
    current = second;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('header a[aria-label*="Second Author"]').waitFor();
    await Promise.all([page.waitForResponse('**/api/auth/get-session*'), button.click()]);
    await guest.waitFor({ timeout:5000 });
    const refresh = page.waitForResponse('**/api/auth/get-session*');
    first.resolve();
    await refresh;
    assert.ok(await guest.isVisible());
    assert.equal(await button.count(), 0);
  } finally {
    first.resolve();
  }
});

test('signing out while a PNG is encoding prevents a late download', async suite => {
  const page = await browserFixture(suite);
  let signedIn = true;
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:signedIn ? { user, session:{ userId:user.id } } : null,
  }));
  await page.route('**/api/auth/sign-out', route => {
    signedIn = false;
    return route.fulfill({ json:{ success:true } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-0');
  await card.waitFor();
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type !== 'image/png') return encode.call(this, done, type, quality);
      HTMLCanvasElement.prototype.toBlob = encode;
      encode.call(this, blob => { window.finishPng = () => done(blob); }, type, quality);
    };
    window.saved = [];
    document.addEventListener('click', event => {
      if (event.target instanceof HTMLAnchorElement && event.target.download) {
        event.preventDefault();
        window.saved.push(event.target.download);
      }
    });
  });
  await card.getByTitle(/^Save sticker/).first().click();
  await page.waitForFunction(() => Boolean(window.finishPng));
  await page.getByRole('button', { name:'Sign Out', exact:true }).click();
  await page.locator('header a[href$="/auth"]').waitFor();
  const saved = await page.evaluate(async () => {
    window.finishPng();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return window.saved;
  });
  assert.deepEqual(saved, []);
});

test('exporter rejects a different pack before loading media on first read and poll', async suite => {
  const page = await browserFixture(suite);
  const detail = {
    id, status:'PROCESSING', gridSize:'3x3', styleId:'old-style', themeId:'old-theme',
    masterImageUrl:'/media/fixture.png', userPrompt:'', createdAt:'2026-12-01T00:00:00Z', slotsConfig:[],
  };
  const media = [];
  await page.clock.install();
  await page.route('**/media/fixture.png', route => {
    media.push(route.request().method());
    return route.fallback();
  });
  const sheet = page.getByRole('link', { name:'Save Sheet' });
  const zip = page.getByRole('button', { name:/Download native PNG ZIP/ });
  const endpoint = `**/api/packs/${id}`;
  for (const poll of [false, true]) {
    let reads = 0;
    await page.route(endpoint, route => {
      reads++;
      if (poll && reads === 1) return route.fulfill({ json:{ pack:detail } });
      return route.fulfill({ json:{ pack:{ ...detail, id:id.replace('1', '3'), status:'COMPLETED' } } });
    });
    await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
    if (poll) {
      await page.getByText('Keep this page open; results appear automatically.').waitFor();
      assert.equal(await sheet.count(), 0);
      await page.clock.fastForward(3_000);
    }
    await page.locator('main [role="alert"]').waitFor({ timeout:5000 });
    await page.clock.fastForward(60_000);
    assert.equal(reads, poll ? 2 : 1);
    assert.equal(await sheet.count(), 0);
    assert.equal(await zip.count(), 0);
    assert.deepEqual(media, []);
    await page.unroute(endpoint);
  }
});

test('studio re-reads a malformed completed grid once without submitting another generation', async suite => {
  let original, posts = 0;
  const reads = [];
  const page = await browserFixture(suite, (route, pack) => {
    posts++;
    original = pack;
    return route.fulfill({ status:201, json:packReceipt({ ...pack, slotsConfig:[null] }, 90) });
  });
  await page.route('**/api/packs/*', route => {
    reads.push([route.request().method(), new URL(route.request().url()).pathname]);
    return route.fulfill({ json:{ pack:original } });
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('generate-pack-btn').click();
  const file = await download(page, page.getByRole('button', { name:/Download native PNG ZIP/ }));
  assert.equal((await JSZip.loadAsync(file, { checkCRC32:true })).file(/\.png$/).length, 9);
  assert.deepEqual(reads, [['GET', `/api/packs/${original.id}`]]);
  assert.equal(posts, 1);
  assert.equal(await pendingPack(page), null);
});

test('exporter can retry a stalled initial read, a stalled poll and a temporary error in place', { timeout:45000 }, async suite => {
  const page = await browserFixture(suite);
  await installDeadlineClock(page);
  const endpoint = `**/api/packs/${id}`;
  const pending = {
    id, status:'PENDING', gridSize:'3x3', styleId:'flat-vector', themeId:'daily-essentials',
    masterImageUrl:null, userPrompt:'', createdAt:'2026-12-01T00:00:00Z', slotsConfig:[],
  };
  const retry = page.getByRole('button', { name:'Retry', exact:true });
  const error = page.getByRole('alert').filter({ hasText:'Failed to load pack. Please try again.' });
  const card = page.getByTestId('sticker-card-8');
  for (const stage of ['first', 'poll', '503']) {
    const release = Promise.withResolvers();
    const requests = [];
    const failedRead = stage === 'poll' ? 2 : 1;
    await page.route(endpoint, async route => {
      requests.push(route.request().method());
      if (requests.length < failedRead) return route.fulfill({ json:{ pack:pending } });
      if (requests.length > failedRead) return route.fallback();
      if (stage !== '503') await release.promise;
      return route.fulfill({ status:503, json:{} });
    });
    try {
      await Promise.all([page.waitForRequest(endpoint), page.goto(new URL(`/en/packs/view?id=${id}`, origin).href)]);
      if (stage === 'poll') {
        await page.getByText('Keep this page open; results appear automatically.').waitFor();
        await Promise.all([page.waitForRequest(endpoint), page.clock.fastForward(3_000)]);
      }
      if (stage !== '503') await page.clock.fastForward(21_000);
      await error.waitFor({ timeout:5000 });
      await page.clock.fastForward(60_000);
      assert.equal(requests.length, failedRead);
      await retry.click();
      await card.waitFor({ timeout:5000 });
      assert.equal(await error.count(), 0);
      assert.deepEqual(requests, Array(failedRead + 1).fill('GET'));
    } finally {
      release.resolve();
      await page.unroute(endpoint);
    }
  }
});

test('exporter retries a transient poll but stops immediately on 401, 404 or 410', async suite => {
  const page=await browserFixture(suite);
  await page.clock.install();
  const detailUrl=new URL(`/api/packs/${id}`,origin).href;
  const pack={id,status:'PROCESSING',gridSize:'3x3',styleId:'flat-vector',themeId:'daily-essentials',
    masterImageUrl:null,userPrompt:'Processing',createdAt:'2026-12-01T00:00:00Z',slotsConfig:[]};
  for (const [status,message] of [[401,'Please sign in to continue.'],[404,'Sticker pack not found'],[410,'Sticker pack not found']]) {
    let reads=0;
    await page.route(detailUrl,route=>{
      reads++;
      if (reads===1) return route.fulfill({json:{pack}});
      return route.fulfill({status:reads===2 ? 503 : status,json:{}});
    });
    await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
    await page.getByText('Keep this page open; results appear automatically.').waitFor();
    await page.clock.fastForward(3_000);
    await page.getByText(message,{exact:true}).waitFor({timeout:10_000});
    assert.equal(await page.getByRole('button',{name:'Retry',exact:true}).count(),0);
    await page.clock.fastForward(60_000);
    assert.equal(reads,3);
    await page.unroute(detailUrl);
  }
});

test('a stalled sheet releases the shared image so Retry can load the same URL', { timeout:30000 }, async suite => {
  const page = await browserFixture(suite);
  await page.clock.install();
  const release = Promise.withResolvers();
  const methods = [];
  let images = 0;
  await page.route(`**/api/packs/${id}`, route => {
    methods.push(route.request().method());
    return route.fallback();
  });
  await page.route('**/media/fixture.png', async route => {
    images++;
    if (images > 1) return route.fallback();
    await release.promise;
    return route.fulfill({ status:503, body:'' });
  });
  try {
    await Promise.all([
      page.waitForRequest('**/media/fixture.png'),
      page.goto(new URL(`/en/packs/view?id=${id}`, origin).href),
    ]);
    await page.clock.fastForward(31_000);
    await page.getByText('Sticker sheet unavailable.', { exact:true }).waitFor({ timeout:5000 });
    assert.equal(images, 1);
    await page.getByRole('button', { name:'Retry', exact:true }).click();
    await page.getByTestId('sticker-card-8').waitFor({ timeout:5000 });
    const file = await download(page, page.getByRole('button', { name:/Download native PNG ZIP/ }));
    assert.equal((await JSZip.loadAsync(file, { checkCRC32:true })).file(/\.png$/).length, 9);
    assert.equal(images, 2);
    assert.deepEqual(methods, ['GET', 'GET']);
  } finally {
    release.resolve();
  }
});

test('completed packs show unavailable sheets and refresh the original detail before retrying export', async suite => {
  const page=await browserFixture(suite);
  const missing={id,status:'COMPLETED',gridSize:'3x3',styleId:'flat-vector',themeId:'daily-essentials',
    userPrompt:'Missing sheet',masterImageUrl:null,createdAt:'2026-12-01T00:00:00Z',
    slotsConfig:Array.from({length:9},(_,index)=>({index,pose:'jump',caption:''}))};
  const expired='/media/expired.png';
  await page.route('**/media/expired.png',route=>route.fulfill({status:403,body:''}));
  await page.route('**/api/packs?*',route=>route.fulfill({json:{packs:[missing,
    {...missing,id:'expired',userPrompt:'Expired link',masterImageUrl:expired},
    {...missing,id:'fallback',userPrompt:'Missing thumbnail',thumbImageUrl:expired,masterImageUrl:'/media/fixture.png'},
  ],totalCount:3}}));
  await page.goto(new URL('/en/packs',origin).href);
  const unavailable=page.getByText('Sticker sheet unavailable.',{exact:true});
  await unavailable.nth(1).waitFor();
  await page.locator('main img[src="/media/fixture.png"]').waitFor();
  assert.equal(await page.locator('main .animate-spin').count(),0);
  let reads=0;
  await page.route(new URL(`/api/packs/${id}`,origin).href,route=>{
    reads++;
    if (reads===1) return route.fulfill({json:{pack:missing}});
    if (reads===2) return route.fulfill({json:{pack:{...missing,masterImageUrl:expired}}});
    return route.fallback();
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  await unavailable.waitFor();
  const retry=page.getByRole('button',{name:'Retry',exact:true});
  await Promise.all([page.waitForResponse('**/media/expired.png'),retry.click()]);
  await unavailable.waitFor();
  await retry.click();
  const zip=await JSZip.loadAsync(await download(page,page.getByRole('button',{name:/Download native PNG ZIP/})));
  assert.equal(zip.file(/\.png$/).length,9);
  assert.equal(reads,3);
});

test('export card move and share buttons stay clickable before focus can scroll the card', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value:() => true });
    Object.defineProperty(navigator, 'share', { value:async ({ files }) => {
      window.sharedName = files[0].name;
    } });
  });

  for (const locale of ['en', 'ar']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.setViewportSize({ width:320, height:560 });
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    const card = page.getByTestId('sticker-card-6');
    const button = name => card.getByRole('button', { name:copy(name), exact:true });
    await button('Share').waitFor();
    await page.evaluate(async () => { await document.fonts.ready; document.documentElement.style.fontSize = '150%'; });
    await card.evaluate(node => node.scrollIntoView({ block:'center' }));
    assert.ok(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    for (const key of ['Move sticker earlier', 'Move sticker later', 'Share']) {
      const { x, y, accessible } = await button(key).evaluate(node => {
        const box = node.getBoundingClientRect();
        const x = box.left + box.width / 2, y = box.top + box.height / 2;
        return { x, y, accessible:box.width >= 24 && box.height >= 24 && node.contains(document.elementFromPoint(x, y)) };
      });
      assert.ok(accessible, `${locale} ${key}`);
      // Locator clicks can scroll clipped controls into view before clicking.
      if (key === 'Share') await page.mouse.click(x, y);
    }
    await page.waitForFunction(() => window.sharedName === 'stickerjam_07.png');
  }
});

async function mockCardClipboard(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value:() => { throw new Error('Unexpected share'); } });
    Object.defineProperty(navigator, 'clipboard', { value:{ write:async items => {
      window.mockCopiedBytes = (await items[0].getType('image/png')).size;
    } } });
  });
}

test('quick chat recommends pasting only when PNG clipboard writes are available', async suite => {
  const page = await browserFixture(suite);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value:{} });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-0');
  const button = card.getByRole('button', { name:'Copy', exact:true });
  const tip = page.getByRole('complementary').getByText('Tip: Click Copy on any card to paste straight into chat.');
  await button.waitFor();
  assert.equal(await tip.count(), 0);

  // A rejected write is retryable, unlike a missing clipboard API.
  await page.evaluate(() => {
    navigator.clipboard.write = async () => { throw new DOMException('Denied by fixture', 'NotAllowedError'); };
  });
  await button.click();
  await card.getByRole('alert').filter({ hasText:'Failed to copy image' }).waitFor();
  await page.evaluate(() => {
    navigator.clipboard.write = async ([item]) => { window.writtenBytes = (await item.getType('image/png')).size; };
  });
  await button.click();
  await card.getByRole('button', { name:'Copied', exact:true }).waitFor();
  assert.ok(await page.evaluate(() => window.writtenBytes > 0));
  assert.ok(await tip.isVisible());

  await page.evaluate(() => { Object.defineProperty(window, 'ClipboardItem', { value:undefined }); });
  await card.getByRole('button', { name:/^(Copy|Copied)$/ }).click();
  await card.getByRole('alert').filter({ hasText:'Clipboard image copy is not supported' }).waitFor();
  assert.equal(await tip.count(), 0);
  assert.ok(await card.getByRole('button', { name:'Native PNG', exact:true }).isEnabled());
});

test('export cards fit localized copy feedback and download labels at 320px', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:320, height:800 });
  await mockCardClipboard(page);
  const clipped = [];
  for (const locale of supportedLocales) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    const card = page.getByTestId('sticker-card-0');
    const button = label => card.getByRole('button', { name:copy(label), exact:true });
    await button('Share').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const tip = page.getByRole('complementary').getByText(copy('Tip: Click Copy on any card to paste straight into chat.'), { exact:true });
    const pngSupported = await page.evaluate(() => ClipboardItem.supports?.('image/png') !== false);
    assert.equal(await tip.isVisible(), pngSupported, locale);
    for (const label of ['Native PNG', 'Copy', 'Copied']) {
      if (label === 'Copied') await button('Copy').click();
      const layout = await button(label).evaluate(control => {
        const bounds = control.getBoundingClientRect();
        const card = control.closest('[data-sticker-position]').getBoundingClientRect();
        const text = control.querySelector('span');
        return {
          fits:bounds.left >= card.left && bounds.right <= card.right && bounds.bottom <= card.bottom,
          available:text.clientWidth, required:text.scrollWidth,
          height:control.clientHeight, content:control.scrollHeight,
        };
      });
      if (!layout.fits || layout.required > layout.available || layout.content > layout.height + 1) {
        clipped.push({ locale, label, ...layout });
      }
    }
    assert.ok(await page.evaluate(() => window.mockCopiedBytes > 0));
    assert.ok(await tip.isVisible(), locale);
  }
  assert.deepEqual(clipped, []);
});

test('export cards keep whole words and dimensions readable at larger font sizes', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const copy = createCopy(JSON.parse(await readFile(new URL('../src/messages/de.json', import.meta.url), 'utf8')));
  await mockCardClipboard(page);
  await page.goto(new URL(`/de/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-6');
  const button = name => card.getByRole('button', { name, exact:true });
  await button(copy('Share')).waitFor();
  await page.evaluate(() => document.fonts.ready);

  const resize = async (width, scale) => {
    await page.setViewportSize({ width, height:800 });
    await page.evaluate(size => { document.documentElement.style.fontSize = size + '%'; }, scale);
  };
  for (const [width, columns] of [[320, 2], [1024, 4]]) {
    await resize(width, 100);
    assert.equal(await page.locator('[data-sticker-position]').evaluateAll(nodes =>
      nodes.filter(node => node.offsetTop === nodes[0].offsetTop).length
    ), columns);
  }

  const checkLabel = async name => {
    const issues = await button(name).evaluate(control => {
      const card = control.closest('[data-sticker-position]');
      const problems = [];
      if (card.scrollWidth > card.clientWidth + 1 || control.scrollWidth > control.clientWidth + 1) problems.push('overflow');
      const nodes = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (nodes.nextNode()) {
        const text = nodes.currentNode;
        for (const match of text.data.matchAll(/\S+/gu)) {
          range.setStart(text, match.index);
          range.setEnd(text, match.index + match[0].length);
          const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
          if (!lines.length || lines.some(rect => Math.abs(rect.top - lines[0].top) > 1)) problems.push(match[0]);
        }
      }
      return problems;
    });
    assert.deepEqual(issues, [], name);
  };
  await resize(320, 200);
  await checkLabel(copy('Native PNG'));
  await checkLabel(copy('Copy'));
  await button(copy('Copy')).click();
  await checkLabel(copy('Copied'));
  assert.ok(await page.evaluate(() => window.mockCopiedBytes > 0));
  await Promise.all([
    download(page, button(copy('Native PNG')), /_07_original\.png$/),
    checkLabel(copy('Saved')),
  ]);

  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:copy('Store Pack'), exact:true }).click();
  await panel.getByRole('button', { name:copy('LINE Creators Market') }).click();
  for (const [width, scale] of [[320, 200], [1024, 150]]) {
    await resize(width, scale);
    await checkLabel('370×320 PNG');
    await checkLabel(copy('Save native PNG instead'));
  }

  const last = page.getByTestId('sticker-card-15');
  await last.getByTitle(copy('Click to polish')).press('Enter');
  const modal = page.getByRole('dialog');
  await modal.getByRole('slider').first().press('ArrowUp');
  await page.keyboard.press('Escape');
  await modal.waitFor({ state:'detached' });
  for (const width of [468, 692, 868]) {
    await resize(width, 200);
    const handle = await last.getByTitle(copy('Drag to reorder')).boundingBox();
    const badge = await last.getByTitle(copy('Polished'), { exact:true }).boundingBox();
    assert.ok(handle.x + handle.width < badge.x, `overlapping badges at ${width}px`);
  }
});

test('export settings dismiss on Escape or outside interaction without trapping focus', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const focused = control => control.evaluate(node => document.activeElement === node);
  const names = ['Cutout settings', 'Caption style'];
  for (const name of names) {
    const trigger = page.getByRole('button', { name, exact:true });
    const panel = page.getByRole('group', { name, exact:true });
    const first = panel.getByRole('checkbox').first();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    await trigger.press('Enter');
    await panel.waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    assert.ok(await panel.getAttribute('id'));
    assert.equal(await trigger.getAttribute('aria-controls'), await panel.getAttribute('id'));

    await page.keyboard.press('Tab');
    assert.ok(await focused(first));
    const initial = await first.isChecked();
    await page.keyboard.press('Space');
    assert.equal(await first.isChecked(), !initial);
    await first.dispatchEvent('keydown', { key:'Escape', isComposing:true });
    await first.dispatchEvent('keydown', { key:'Escape', keyCode:229 });
    assert.ok(await panel.isVisible());
    await trigger.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - 20));
    await page.keyboard.press('Escape');
    await panel.waitFor({ state:'detached' });
    assert.ok(await focused(trigger));
    assert.ok(await trigger.evaluate(node =>
      node.getBoundingClientRect().top >= document.querySelector('header').getBoundingClientRect().bottom
    ), 'Escape should reveal the focused settings button below the sticky header');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');

    await trigger.press('Enter');
    assert.equal(await first.isChecked(), !initial);
    await panel.locator('button, input').last().press('Tab');
    await panel.waitFor({ state:'detached' });
    assert.equal(await focused(trigger), false);

    await trigger.click();
    await panel.waitFor();
    await page.locator('footer p').first().dispatchEvent('pointerdown', { pointerType:'touch' });
    await panel.waitFor({ state:'detached' });
  }

  await page.getByRole('button', { name:names[0] }).click();
  await page.getByRole('button', { name:names[1] }).click();
  assert.equal(await page.getByRole('group', { name:names[0] }).count(), 0);
  await page.getByRole('group', { name:names[1] }).waitFor();
  await page.locator('footer p').first().click();
  assert.equal(await page.getByRole('group', { name:names[1] }).count(), 0);
});

test('export settings and font names fit narrow screens in both writing directions', async suite => {
  const page = await browserFixture(suite);
  for (const locale of ['en', 'de', 'ar']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    await page.getByTestId('sticker-card-8').waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const name of ['Cutout settings', 'Caption style']) {
      const trigger = page.getByRole('button', { name:copy(name), exact:true });
      await trigger.focus();
      for (const key of ['Shift+Tab', 'Tab']) {
        await page.keyboard.press(key);
        const focus = await page.locator('button:focus-visible').evaluate(node => {
          const style = getComputedStyle(node);
          const width = parseFloat(style.outlineWidth);
          return {
            visible:style.outlineStyle !== 'none' && width >= 2 && width + parseFloat(style.outlineOffset) <= 0,
            divider:parseFloat(style.borderInlineStartWidth) > 0,
          };
        });
        assert.deepEqual(focus, { visible:true, divider:key === 'Tab' }, `${locale} ${name} after ${key}`);
      }
      assert.ok(await trigger.evaluate(node => node === document.activeElement));
      await trigger.click();
      const panel = page.getByRole('group', { name:copy(name), exact:true });
      await panel.waitFor();
      for (const [width, size] of [[320, 100], [360, 100], [640, 100], [320, 125]]) {
        await page.setViewportSize({ width, height:600 });
        const layout = await panel.evaluate((node, size) => {
          document.documentElement.style.fontSize = size + '%';
          const box = node.getBoundingClientRect();
          const controls = [...node.querySelectorAll('button, input')];
          return {
            visible:box.left >= 0 && box.right <= document.documentElement.clientWidth,
            clipped:controls.filter(control => {
              const bounds = control.getBoundingClientRect();
              return bounds.left < box.left || bounds.right > box.right ||
                (control.tagName === 'BUTTON' && control.scrollWidth > control.clientWidth + 1);
            }).map(control => control.textContent || control.type),
          };
        }, size);
        assert.deepEqual(layout, { visible:true, clipped:[] }, `${locale} ${name} at ${width}px, ${size}%`);
      }
      await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
      await trigger.click();
    }
  }
});

for (const editor of ['sticker polish', 'action library']) {
  test(`${editor} keeps focus inside the dialog and returns it to the opener`, async suite => {
    const page = await browserFixture(suite);
    await page.setViewportSize({ width:390, height:730 });
    const polish = editor === 'sticker polish';
    const modal = page.getByRole('dialog');
    const trigger = polish
      ? page.getByTitle('Click to polish').first()
      : page.getByRole('button', { name:'Pick library action for slot 1', exact:true });
    const close = modal.getByRole('button', { name:polish ? 'Close' : 'Close action library', exact:true });
    const initial = polish ? close : modal.getByRole('searchbox');
    if (polish) {
      await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
    } else {
      await page.goto(new URL('/en/studio', origin).href);
      await page.locator('#studio-prompt').fill('An expressive tabby');
      await page.getByTestId('step1-skip-to-pack-btn').click();
      await page.getByTestId('toggle-slot-editor-btn').click();
    }
    const focused = element => element.evaluate(node => node === document.activeElement);
    const opener = await trigger.elementHandle();
    await trigger.press('Enter');
    await modal.waitFor();
    assert.ok(await focused(initial));
    assert.ok(await modal.evaluate(node => node.matches(':modal')));
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden');
    await opener.evaluate(node => node.focus());
    assert.ok(await focused(initial), 'background controls should be inert');
    await page.keyboard.press('Shift+Tab');
    assert.ok(await modal.evaluate(node => node.contains(document.activeElement)));
    await page.keyboard.press('Tab');
    assert.ok(await focused(initial));
    await initial.dispatchEvent('keydown', { key:'Escape', isComposing:true, keyCode:229 });
    assert.ok(await modal.isVisible());
    if (polish) {
      const next = modal.getByRole('button', { name:'Next sticker' });
      await next.press('Enter');
      assert.equal(await modal.getAttribute('aria-label'), 'Polish sticker #2');
      assert.ok(await focused(next));
    }
    await page.keyboard.press('Escape');
    await modal.waitFor({ state:'detached' });
    assert.ok(await focused(trigger));
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY), 'hidden');

    await trigger.press('Enter');
    await close.click();
    assert.ok(await focused(trigger));
    await trigger.press('Enter');
    await modal.waitFor();
    await page.mouse.click(4, 4);
    await modal.waitFor({ state:'detached' });
    assert.ok(await focused(trigger));
  });
}

test('sticker polish follows the physical grid order in both writing directions', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:390, height:760 });
  for (const locale of ['ar', 'en']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    const first = page.getByTestId('sticker-card-0');
    const second = page.getByTestId('sticker-card-1');
    assert.ok((await first.boundingBox()).x < (await second.boundingBox()).x);
    await first.getByTitle(copy('Click to polish')).press('Enter');
    const modal = page.getByRole('dialog');
    const button = name => modal.getByRole('button', { name:copy(name), exact:true });
    const previous = button('Previous sticker'), next = button('Next sticker'), close = button('Close');
    const [prevX, nextX, closeX] = await Promise.all(
      [previous, next, close].map(async control => (await control.boundingBox()).x)
    );
    assert.ok(prevX < nextX);
    assert.ok(locale === 'ar' ? closeX < prevX : closeX > nextX);
    const badge = modal.getByText('#1 / 16', { exact:true });
    assert.equal(await badge.evaluate(node => getComputedStyle(node).direction), 'ltr');

    await previous.click();
    await modal.getByText('#16 / 16', { exact:true }).waitFor();
    await close.press('ArrowRight');
    await badge.waitFor();
    await next.click();
    await modal.getByText('#2 / 16', { exact:true }).waitFor();
    await page.keyboard.press('Escape');
    await modal.waitFor({ state:'detached' });
  }
});

test('chat preview fits the message and the whole sticker inside its frame', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:640, height:750 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTitle('Click to polish').first().click();
  const modal = page.getByRole('dialog');
  const button = name => modal.getByRole('button', { name, exact:true });
  const sticker = modal.getByRole('img', { name:'Sticker 1', exact:true });
  assert.ok(await sticker.evaluate(image => {
    const frame = image.closest('.aspect-square').getBoundingClientRect();
    const photo = image.getBoundingClientRect();
    return Math.abs((photo.top - frame.top) - (frame.bottom - photo.bottom)) <= 1;
  }), 'center the plain preview inside the frame border');
  await button('Chat').click();
  await sticker.evaluate(async image => { await image.decode(); await document.fonts.ready; });
  for (const mode of ['Dark Mode', 'Light Mode']) {
    for (const size of [100, 150]) {
      const fits = await sticker.evaluate((image, size) => {
        document.documentElement.style.fontSize = size + '%';
        const frame = image.closest('.aspect-square');
        const box = frame.getBoundingClientRect();
        const photo = image.getBoundingClientRect();
        return photo.height > 40 && photo.width > 40 && getComputedStyle(image).objectFit === 'contain' &&
          photo.left >= box.left && photo.right <= box.right && photo.top >= box.top && photo.bottom <= box.bottom &&
          frame.scrollHeight <= frame.clientHeight + 1 && frame.scrollWidth <= frame.clientWidth + 1;
      }, size);
      assert.ok(fits, `${mode} at ${size}%`);
    }
    await button(mode).click();
  }
});

test('sticker polish keeps the full counter, title and navigation visible at large text sizes', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const lines = element => element.evaluate(node => {
    const text = document.createRange();
    text.selectNodeContents(node);
    return new Set([...text.getClientRects()].map(box => Math.round(box.y))).size;
  });
  for (const locale of ['en', 'ar', 'de', 'hi']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.setViewportSize({ width:320, height:535 });
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    await page.getByTestId('sticker-card-15').getByTitle(copy('Click to polish')).press('Enter');
    const modal = page.getByRole('dialog');
    const badge = modal.getByText('#16 / 16', { exact:true });
    const button = key => modal.getByRole('button', { name:copy(key), exact:true });
    await badge.waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const scale of [100, 150]) {
      await page.evaluate(size => { document.documentElement.style.fontSize = size + '%'; }, scale);
      const context = `${locale} ${scale}%`;
      assert.equal(await lines(badge), 1, context);
      assert.ok(await lines(modal.getByRole('heading', { name:copy('Sticker Quick Polish') })) <= 2, context);
      for (const key of ['Previous sticker', 'Next sticker', 'Close']) {
        assert.ok(await button(key).evaluate(node => {
          const box = node.getBoundingClientRect();
          return [box.left + 5, box.right - 5].every(x =>
            node.contains(document.elementFromPoint(x, box.top + box.height / 2))
          );
        }), `${context}: ${key}`);
      }
    }
    await button('Close').click();
    await modal.waitFor({ state:'detached' });
  }
});

test('sticker polish keeps localized export labels and edit controls inside the scrolling panel', async suite => {
  const page = await browserFixture(suite);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value:() => { throw new Error('Unexpected share'); } });
  });
  for (const locale of ['de', 'ja', 'ar']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.setViewportSize({ width:320, height:600 });
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    await page.getByTitle(copy('Click to polish')).first().press('Enter');
    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name:copy('Share'), exact:true }).waitFor();
    await modal.getByRole('slider', { name:copy('Shift X') }).press('Home');
    await modal.getByRole('checkbox', { name:copy('Override'), exact:true }).check();
    await modal.getByRole('button', { name:copy('Reset'), exact:true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [width, scale] of [[320, 100], [320, 150], [640, 150], [1024, 100]]) {
      await page.setViewportSize({ width, height:600 });
      const layout = await modal.locator('.overflow-y-auto').evaluate((panel, scale) => {
        document.documentElement.style.fontSize = scale + '%';
        const box = panel.getBoundingClientRect();
        const outside = [...panel.querySelectorAll('button, input, select')].filter(control => {
          const rect = control.getBoundingClientRect();
          return rect.left < box.left - 1 || rect.right > box.right + 1;
        });
        const clipped = [...panel.querySelectorAll('button, button span')].filter(node =>
          node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1
        );
        return {
          fits:panel.scrollWidth <= panel.clientWidth + 1,
          outside:outside.map(node => node.textContent || node.type),
          clipped:clipped.map(node => node.textContent),
        };
      }, scale);
      assert.deepEqual(layout, { fits:true, outside:[], clipped:[] }, `${locale} at ${width}px, ${scale}%`);
    }
    await page.keyboard.press('Escape');
    await modal.waitFor({ state:'detached' });
  }
});

test('export errors follow the selected card and quick ZIP, then clear on retry', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:320, height:520 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value:undefined });
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && !window.allowDownload) throw new DOMException('Blocked by fixture', 'NotAllowedError');
      return click.call(this);
    };
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.locator('[data-sticker-cell="15"]');
  const button = name => card.getByRole('button', { name, exact:true });
  await button('Copy').waitFor();
  await page.evaluate(async () => { await document.fonts.ready; document.documentElement.style.fontSize = '150%'; });

  async function checkError(scope, control, message) {
    await control.evaluate(node => node.scrollIntoView({ block:'end' }));
    await control.press('Enter');
    const alert = scope.getByRole('alert').filter({ hasText:message });
    await alert.waitFor();
    assert.ok(await alert.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.top >= -1 && box.bottom <= innerHeight + 1 && node.scrollWidth <= node.clientWidth + 1 &&
        node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), message);
    assert.equal(await page.getByRole('alert').filter({ hasText:message }).count(), 1);
  }
  await button('Move sticker earlier').press('Enter');
  assert.equal(await card.getAttribute('data-sticker-position'), '14');
  for (let attempt = 0; attempt < 2; attempt++) {
    await checkError(card, button('Copy'), 'Clipboard image copy is not supported');
    assert.ok(await button('Copy').evaluate(node => document.activeElement === node));
  }
  await checkError(card, button('Native PNG'), 'Could not save this sticker');
  const panel = page.getByRole('complementary');
  const zip = panel.getByRole('button', { name:/^Download native PNG ZIP/ });
  await checkError(panel, zip, 'ZIP export failed');
  assert.equal(await card.getByRole('alert').count(), 0);
  await page.evaluate(() => { window.allowDownload = true; });
  const bundle = await JSZip.loadAsync(await download(page, zip), { checkCRC32:true });
  assert.equal(bundle.file(/\.png$/).length, 16);
  assert.equal(await panel.getByRole('alert').count(), 0);

  // The sticky header can obscure the focused button when a long warning pushes it up.
  const de = createCopy(JSON.parse(await readFile(new URL('../src/messages/de.json', import.meta.url), 'utf8')));
  await page.setViewportSize({ width:640, height:350 });
  await page.goto(new URL(`/de/packs/view?id=${id}`, origin).href);
  const trigger = button(de('Copy'));
  await trigger.waitFor();
  await page.evaluate(async () => { await document.fonts.ready; document.documentElement.style.fontSize = '150%'; });
  await checkError(card, trigger, de('Clipboard image copy is not supported in this browser; please download instead.'));
  assert.ok(await trigger.evaluate(node => {
    const box = node.getBoundingClientRect();
    return document.activeElement === node && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }));
});

test('the grid discards delayed copy failures after a trip through store mode', async suite => {
  const page = await browserFixture(suite);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value:{ write:async () => {
      await new Promise(done => { window.finishCopy = done; });
      throw new DOMException('Denied by fixture', 'NotAllowedError');
    } } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-8');
  await card.getByRole('button', { name:'Copy', exact:true }).click();
  await page.waitForFunction(() => !!window.finishCopy);
  await page.getByRole('button', { name:'Store Pack', exact:true }).click();
  await card.getByRole('button', { name:'Save native PNG instead' }).waitFor();
  await page.getByRole('button', { name:'Quick Chat', exact:true }).click();
  await card.getByRole('button', { name:'Native PNG', exact:true }).waitFor();
  await page.evaluate(async () => {
    window.finishCopy();
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  assert.equal(await page.locator('[role="alert"]').filter({ hasText:'Failed to copy image' }).count(), 0);
});

test('unsupported file sharing downloads the checked PNG without encoding it again', async suite => {
  const page = await browserFixture(suite);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value:async () => { window.shared = true; } });
    Object.defineProperty(navigator, 'canShare', { value:({ files }) => {
      window.checkedFile = files[0];
      return false;
    } });
  });
  await page.goto(new URL('/en/packs/view?id=' + id, origin).href);
  const share = page.getByTestId('sticker-card-8').getByRole('button', { name:'Share', exact:true });
  await share.waitFor();
  await page.evaluate(() => {
    window.extraEncodes = 0;
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (window.checkedFile && type === 'image/png') window.extraEncodes++;
      return encode.call(this, done, type, quality);
    };
  });
  const png = await download(page, share, /_09_original\.png$/);
  const checked = await page.evaluate(async () => ({
    bytes:Array.from(new Uint8Array(await window.checkedFile.arrayBuffer())),
    extra:window.extraEncodes,
    shared:!!window.shared,
  }));
  assert.equal(checked.shared, false);
  assert.equal(checked.extra, 0);
  assert.deepEqual(png, Buffer.from(checked.bytes));
});

test('sticker polish shows copy and share fallback failures beside the actions and keeps edits on retry', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:320, height:520 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value:undefined });
    Object.defineProperty(navigator, 'canShare', { value:() => window.cancelShare });
    Object.defineProperty(navigator, 'share', { value:async () => {
      window.shared = true;
      throw new DOMException('Cancelled by fixture', 'AbortError');
    } });
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && !window.allowDownload) throw new DOMException('Blocked by fixture', 'NotAllowedError');
      return click.call(this);
    };
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTitle('Click to polish').first().click();
  const modal = page.getByRole('dialog');
  const button = name => modal.getByRole('button', { name, exact:true });
  const shift = modal.getByRole('slider', { name:'Shift X', exact:true });
  await shift.press('End');
  await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });

  async function checkError(name, message) {
    await button(name).evaluate(node => node.scrollIntoView({ block:'end' }));
    await button(name).click();
    const alert = modal.getByRole('alert').filter({ hasText:message });
    await alert.waitFor();
    assert.ok(await alert.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), message);
    assert.equal(await page.locator('[role="alert"]').filter({ hasText:message }).count(), 1);
  }
  await checkError('Copy', 'Clipboard image copy is not supported');
  await checkError('Share', 'Could not save this sticker');
  await page.evaluate(() => { window.cancelShare = true; });
  await button('Share').click();
  await page.waitForFunction(() => window.shared);
  await modal.getByRole('alert').waitFor({ state:'detached' });
  await page.evaluate(() => { window.allowDownload = true; window.cancelShare = false; });
  const png = await download(page, button('Share'), /_01_original\.png$/);
  assert.equal((await sharp(png).metadata()).format, 'png');
  assert.equal(await shift.getAttribute('aria-valuetext'), '25%');
  assert.equal(await modal.getByRole('alert').count(), 0);
});

test('sticker polish ignores delayed feedback after changing stickers or reopening the same sticker', async suite => {
  const page = await browserFixture(suite);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value:{ write:() => new Promise((resolve, reject) => {
      window.finishCopy = ok => {
        delete window.finishCopy;
        if (ok) resolve();
        else reject(new DOMException('Blocked by fixture', 'NotAllowedError'));
      };
    }) } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const open = page.getByTitle('Click to polish').first();
  const modal = page.getByRole('dialog');
  const button = name => modal.getByRole('button', { name, exact:true });
  const startCopy = async () => {
    await button('Copy').click();
    await page.waitForFunction(() => !!window.finishCopy);
  };
  const finishCopy = ok => page.evaluate(async ok => {
    window.finishCopy(ok);
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, ok);

  await open.click();
  await startCopy();
  await button('Next sticker').click();
  await finishCopy(false);
  assert.equal(await page.locator('[role="alert"]').filter({ hasText:'Failed to copy image' }).count(), 0);
  await button('Previous sticker').click();
  await startCopy();
  await button('Close').click();
  await open.click();
  await finishCopy(true);
  assert.equal(await button('Copied').count(), 0);

  await startCopy();
  await finishCopy(false);
  await modal.getByRole('alert').filter({ hasText:'Failed to copy image' }).waitFor();
  await startCopy();
  await finishCopy(true);
  await button('Copied').waitFor();
  assert.equal(await modal.getByRole('alert').count(), 0);
});

test('export editing fields retain names and announce the displayed slider units', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const slider = (root, name) => root.getByRole('slider', { name, exact:true });
  async function checkCutout(root) {
    assert.equal(await slider(root, 'Tolerance').count(), 1);
    const border = slider(root, 'White Border');
    await border.press('End');
    assert.equal(await border.getAttribute('aria-valuetext'), '24px');
    await border.press('Home');
    assert.equal(await border.getAttribute('aria-valuetext'), '0px');
  }
  const cutout = page.getByRole('button', { name:'Cutout settings', exact:true });
  await cutout.click();
  await page.getByRole('checkbox', { name:'Transparent Cutout', exact:true }).check();
  await checkCutout(page);
  await cutout.click();

  await page.getByTitle('Click to polish').first().click();
  const modal = page.getByRole('dialog');
  await modal.getByRole('checkbox', { name:'Override', exact:true }).check();
  await checkCutout(modal);
  for (const name of ['Zoom', 'Shift X', 'Shift Y']) {
    const input = slider(modal, name);
    await input.press('Home');
    assert.equal(await input.getAttribute('aria-valuetext'), name === 'Zoom' ? '75%' : '-25%');
  }
  const caption = modal.getByLabel('Caption for #1', { exact:true });
  await caption.fill('Hello');
  assert.equal(await caption.inputValue(), 'Hello');
  await modal.getByRole('button', { name:'Next sticker', exact:true }).click();
  assert.equal(await modal.getByLabel('Caption for #2', { exact:true }).count(), 1);
  await page.keyboard.press('Escape');

  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
  await panel.getByRole('button', { name:/^WeChat Sticker Store/ }).click();
  assert.equal(await slider(panel, 'Zoom').getAttribute('aria-valuetext'), '110%');
  await slider(panel, 'Vertical').press('ArrowLeft');
  assert.equal(await slider(panel, 'Vertical').getAttribute('aria-valuetext'), '-1%');
  for (const name of [/Store Cover/, /Chat Panel Icon/, /Detail Banner/, /Appreciation Guide/, /Appreciation Thanks/]) {
    const group = panel.getByRole('group', { name });
    await group.getByRole('button', { name:'✨ AI', exact:true }).click();
    const note = panel.getByRole('textbox', { name:'Optional instructions for ' + await group.getAttribute('aria-label'), exact:true });
    await note.fill('Keep the colors');
    assert.equal(await note.inputValue(), 'Keep the colors');
  }
});

test('sticker polish reaches the full crop range and returns to neutral in one percent steps', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTitle('Click to polish').first().click();
  const modal = page.getByRole('dialog');
  const sliders = modal.getByRole('slider');
  for (const [index, min, max, neutral] of [[0, 0.75, 1.5, 1], [1, -0.25, 0.25, 0], [2, -0.25, 0.25, 0]]) {
    const slider = sliders.nth(index);
    assert.equal(Number(await slider.inputValue()), neutral);
    await slider.press('Home');
    assert.equal(Number(await slider.inputValue()), min);
    await slider.press('End');
    assert.equal(Number(await slider.inputValue()), max);
    await slider.fill(String(neutral - 0.01));
    assert.equal(Number(await slider.inputValue()), neutral - 0.01);
    await slider.press('ArrowUp');
    assert.equal(Number(await slider.inputValue()), neutral);
  }
  assert.equal(await modal.getByRole('button', { name:'Reset', exact:true }).count(), 0);
});

test('sticker polish clears the grid badge only when the last adjustment is gone', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-0');
  await card.getByTitle('Click to polish').click();
  const modal = page.getByRole('dialog');
  const zoom = modal.getByRole('slider').first();
  const override = modal.getByRole('checkbox', { name:'Override', exact:true });
  const badge = card.getByTitle('Polished', { exact:true });
  const reset = modal.getByRole('button', { name:'Reset', exact:true });
  async function checkAdjustments(count) {
    assert.equal(await badge.count(), count);
    assert.equal(await reset.count(), count);
  }

  await checkAdjustments(0);
  await zoom.press('ArrowUp');
  await checkAdjustments(1);
  await zoom.press('ArrowDown');
  await checkAdjustments(0);
  await override.check();
  await checkAdjustments(1);
  await zoom.press('Home');
  await override.uncheck();
  await checkAdjustments(1);
  await override.check();
  await zoom.fill('1');
  await checkAdjustments(1);
  await override.uncheck();
  await checkAdjustments(0);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state:'detached' });
  assert.equal(await badge.count(), 0);
});

test('sticker polish keeps arrow keys with controls, shortcuts and input methods', async suite => {
  const page = await browserFixture(suite, undefined, { cellSize:512 });
  await page.setViewportSize({ width:320, height:780 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTitle('Click to polish').first().click();
  const modal = page.getByRole('dialog');
  const close = modal.getByRole('button', { name:'Close', exact:true });
  const checkSticker = async number => {
    assert.equal(await modal.getAttribute('aria-label'), `Polish sticker #${number}`);
  };

  await modal.getByLabel('Inspect encoded file (1:1)').check();
  const file = modal.getByRole('region', { name:'Encoded file' });
  await file.getByRole('img').click();
  assert.ok(await file.evaluate(node => node === document.activeElement && node.scrollWidth > node.clientWidth));
  const frame = await file.boundingBox();
  assert.ok(frame.x >= 0 && frame.x + frame.width <= 320);
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.activeElement.scrollLeft > 0, null, { timeout:5000 });
  await checkSticker(1);
  const backdrop = modal.getByRole('combobox', { name:'File backdrop' });
  await backdrop.press('ArrowRight');
  await checkSticker(1);
  const zoom = modal.getByRole('slider').first();
  const start = Number(await zoom.inputValue());
  await zoom.press('ArrowRight');
  assert.ok(Number(await zoom.inputValue()) > start);
  await checkSticker(1);
  const caption = modal.getByRole('textbox');
  await caption.fill('Cat');
  await caption.press('ArrowLeft');
  assert.equal(await caption.evaluate(input => input.selectionStart), 2);
  await checkSticker(1);

  for (const init of [{ altKey:true }, { ctrlKey:true }, { metaKey:true }, { shiftKey:true }, { isComposing:true }, { keyCode:229 }]) {
    await close.dispatchEvent('keydown', { key:'ArrowRight', ...init });
    await checkSticker(1);
  }
  await close.evaluate(node => node.addEventListener('keydown', event => event.preventDefault(), { once:true }));
  await close.press('ArrowLeft');
  await checkSticker(1);
  await close.press('ArrowRight');
  await checkSticker(2);
  await close.press('ArrowLeft');
  await checkSticker(1);
  assert.equal(await caption.inputValue(), 'Cat');
});

for (const [width, dims, themeId] of [[320, 3, 'daily-essentials'], [1024, 4, 'story-flip']]) {
  test(`image readiness preserves the first cutout click on ${themeId} at ${width}px`, { timeout:30000 }, async suite => {
    const page = await browserFixture(suite, undefined, { dims, themeId });
    await page.setViewportSize({ width, height:720 });
    const release = Promise.withResolvers();
    await page.route('**/media/fixture.png', async route => {
      await release.promise;
      return route.fallback();
    });
    try {
      await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href, { waitUntil:'domcontentloaded' });
      const trigger = page.getByRole('button', { name:'Cutout settings' });
      await trigger.click();
      const checkbox = page.getByLabel('Transparent Cutout', { exact:true });
      await checkbox.scrollIntoViewIfNeeded();
      const before = await checkbox.boundingBox();
      assert.ok(before);
      assert.equal(await checkbox.isChecked(), false);
      await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
      await page.mouse.down();
      release.resolve();
      await page.getByTitle('Click to polish').first().waitFor();
      if (themeId === 'story-flip') await page.getByTestId('story-preview').waitFor();
      const after = await checkbox.boundingBox();
      await page.mouse.up();
      assert.deepEqual(after, before, 'A new sheet or GIF preview must not move the in-progress click');
      assert.ok(await checkbox.isChecked());
    } finally {
      release.resolve();
    }
  });
}

test('corrupt grid and polish previews retry locally without losing adjustments', async suite => {
  const page = await browserFixture(suite, undefined, { distinctCells:true });
  const requests = [];
  page.on('request', request => {
    if (request.method() !== 'GET' || request.url().endsWith('/media/fixture.png')) requests.push(request.method());
  });
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.previewFault = 'first';
    HTMLCanvasElement.prototype.toBlob = function (done, mime, quality) {
      if (this.width === 66 && window.previewFault) {
        if (window.previewFault === 'first') window.previewFault = null;
        if (window.previewFault === 'encode') return done(null);
        return done(new Blob(['corrupt preview fixture'], { type:mime }));
      }
      return encode.call(this, done, mime, quality);
    };
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const error = scope => scope.getByRole('alert').filter({ hasText:'Preview unavailable. Retry without using credits.' });
  const retry = scope => error(scope).getByRole('button', { name:'Retry', exact:true });
  const thumbnail = index => page.getByTestId(`sticker-card-${index}`).locator('img');
  await retry(page).waitFor();
  const goodUrl = await thumbnail(1).getAttribute('src');
  await retry(page).press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-sticker-position] img')]
    .filter(img => img.complete && img.naturalWidth).length === 9);
  assert.equal(await thumbnail(1).getAttribute('src'), goodUrl);
  assert.equal(await error(page).count(), 0);

  await page.getByTestId('sticker-card-4').getByTitle('Click to polish').click();
  const dialog = page.getByRole('dialog');
  const preview = dialog.getByRole('img', { name:'Sticker 5', exact:true });
  const zoom = dialog.getByRole('slider').first();
  await preview.waitFor();
  await dialog.getByRole('button', { name:'Chat', exact:true }).click();
  await page.evaluate(() => { window.previewFault = 'decode'; });
  await zoom.press('Home');
  const adjusted = await zoom.inputValue();
  assert.ok(Number(adjusted) < 1);
  await retry(dialog).waitFor();
  assert.equal(await preview.count(), 0);
  await page.evaluate(() => { window.previewFault = null; });
  await retry(dialog).press('Enter');
  await preview.evaluate(img => img.decode());
  assert.equal(await zoom.inputValue(), adjusted);
  assert.equal(await error(dialog).count(), 0);

  await page.evaluate(() => { window.previewFault = 'encode'; });
  await dialog.getByLabel(/Inspect encoded file/).check();
  await retry(dialog).waitFor();
  assert.doesNotMatch(await error(dialog).innerText(), /image\/png|encoding failed/i);
  await page.evaluate(() => { window.previewFault = null; });
  await retry(dialog).click();
  await dialog.getByRole('img', { name:'Encoded file' }).evaluate(img => img.decode());
  assert.equal(await zoom.inputValue(), adjusted);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state:'detached' });
  await page.locator('[data-sticker-position="4"][draggable="true"]').waitFor();
  await thumbnail(4).evaluate(img => img.decode());
  assert.equal(await error(page).count(), 0);
  assert.deepEqual(requests, ['GET']);
});

test('sticker polish and grid use the selected sticker file frame across platform changes', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4, distinctCells:true });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.locator('[data-sticker-position="4"][draggable="true"]');
  const modal = page.getByRole('dialog');
  const dimensions = image => image.evaluate(async node => {
    await node.decode();
    return [node.naturalWidth, node.naturalHeight];
  });
  let previous = null;
  async function checkFrame(expected) {
    await page.waitForFunction(last => {
      const img = document.querySelector('[data-sticker-position="4"][draggable="true"] img');
      return img?.complete && img.currentSrc === img.src && img.src !== last;
    }, previous);
    const thumbnail = card.locator('img');
    const size = await dimensions(thumbnail);
    assert.deepEqual(size, expected);
    previous = await thumbnail.getAttribute('src');
    await card.getByTitle('Click to polish').click();
    const inspect = modal.getByLabel(/Inspect encoded file/);
    await inspect.uncheck();
    const preview = modal.getByRole('img', { name:'Sticker 5', exact:true });
    assert.deepEqual(await dimensions(preview), size);
    assert.equal(await preview.getAttribute('src'), previous);
    await inspect.check();
    assert.deepEqual(await dimensions(modal.getByRole('img', { name:'Encoded file' })), size);
    await modal.getByRole('button', { name:'Close', exact:true }).click();
    await modal.waitFor({ state:'detached' });
  }
  await checkFrame([66, 66]);
  await page.getByRole('button', { name:'Store Pack', exact:true }).click();
  const panel = page.locator('aside');
  await panel.getByRole('button', { name:/^LINE Creators Market/ }).click();
  await checkFrame([370, 320]);
  await panel.getByRole('button', { name:/^WeChat Sticker Store/ }).click();
  await checkFrame([240, 240]);
  await page.getByRole('button', { name:'Quick Chat', exact:true }).click();
  await checkFrame([64, 64]);
});

async function pausePngSaves(page) {
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.pendingPng = [];
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type !== 'image/png') return encode.call(this, done, type, quality);
      window.pendingPng.push(ok => ok ? encode.call(this, done, type, quality) : done(null));
    };
  });
}

test('saving by keyboard retains focus without repeating a file or pulling focus back', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-0');
  const save = card.getByTitle(/^Save sticker/);
  const copy = card.getByRole('button', { name:'Copy', exact:true });
  await save.waitFor();
  await pausePngSaves(page);
  await save.press('Enter');
  await page.waitForFunction(() => window.pendingPng.length === 1);
  assert.ok(await save.isDisabled());
  assert.ok(await save.evaluate(node => document.activeElement === node));
  await page.keyboard.press('Space');
  assert.equal(await page.evaluate(() => window.pendingPng.length), 1);
  await page.evaluate(() => window.pendingPng[0](false));
  await card.getByRole('alert').waitFor();
  assert.ok(await save.isEnabled());
  assert.ok(await save.evaluate(node => document.activeElement === node));

  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.pendingPng.length === 2);
  await copy.focus();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => window.pendingPng[1](true)),
  ]);
  assert.match(file.suggestedFilename(), /_01_original\.png$/);
  assert.ok(await copy.evaluate(node => document.activeElement === node));
  assert.equal(await card.getByRole('alert').count(), 0);
});

test('a focused ZIP button accepts only one activation before and during packaging', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const zip = page.getByRole('button', { name:/^Download native PNG ZIP/ });
  const control = await zip.elementHandle();
  await page.waitForFunction(node => !node.disabled, control);
  await control.evaluate(node => {
    // Hold the first PNG and count the actual output cells for this 3×3 pack.
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.encoded = 0;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type === 'image/png' && ++window.encoded === 1) {
        window.resumeFirst = () => encode.call(this, done, type, quality);
        return;
      }
      return encode.call(this, done, type, quality);
    };
    node.focus();
    node.click();
    node.click();
  });
  await page.waitForFunction(() => Boolean(window.resumeFirst));
  assert.ok(await control.isDisabled());
  assert.ok(await control.evaluate(node => document.activeElement === node));
  await page.keyboard.press('Enter');
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => window.resumeFirst()),
  ]);
  const archive = await JSZip.loadAsync(await readFile(await file.path()), { checkCRC32:true });
  assert.equal(archive.file(/\.png$/).length, 9);
  assert.equal(await page.evaluate(() => window.encoded), 9);
  assert.ok(await zip.isEnabled());
  assert.ok(await zip.evaluate(node => document.activeElement === node));
});

test('parallel sticker saves block only the files still encoding and allow a failed file to retry', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const first = page.getByTestId('sticker-card-0').getByTitle(/^Save sticker/);
  const second = page.getByTestId('sticker-card-1').getByTitle(/^Save sticker/);
  await second.waitFor();
  await pausePngSaves(page);

  await first.click();
  await page.waitForFunction(() => window.pendingPng.length === 1);
  assert.ok(await first.isDisabled() && await second.isEnabled());
  await second.click();
  await page.waitForFunction(() => window.pendingPng.length === 2);
  assert.ok(await first.isDisabled() && await second.isDisabled());
  await first.evaluate(button => button.click());
  await page.evaluate(() => window.pendingPng[1](false));
  await page.getByTestId('sticker-card-1').getByRole('alert').waitFor();
  assert.ok(await first.isDisabled() && await second.isEnabled());
  await second.click();
  await page.waitForFunction(() => window.pendingPng.length === 3);

  async function finish(index, filename) {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(i => window.pendingPng[i](true), index),
    ]);
    assert.match(file.suggestedFilename(), filename);
    assert.equal((await sharp(await readFile(await file.path())).metadata()).format, 'png');
  }
  await finish(2, /_02_original\.png$/);
  assert.ok(await first.isDisabled() && await second.isEnabled());
  await finish(0, /_01_original\.png$/);
  assert.ok(await first.isEnabled() && await second.isEnabled());
  assert.equal(await page.evaluate(() => window.pendingPng.length), 3);
});

test('concurrent PNG failures stay with their cards until each file is retried', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:320, height:560 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const card = index => page.getByTestId(`sticker-card-${index}`);
  const save = index => card(index).getByTitle(/^Save sticker/);
  const failure = index => card(index).getByRole('alert').filter({ hasText:'Could not save this sticker' });
  await save(8).waitFor();
  await pausePngSaves(page);
  await save(0).click();
  await page.waitForFunction(() => window.pendingPng.length === 1);
  await save(8).click();
  await page.waitForFunction(() => window.pendingPng.length === 2);
  await page.evaluate(() => window.pendingPng[1](false));
  await failure(8).waitFor();

  // A late failure above the viewport must not move us back to the first card.
  const copy = card(8).getByRole('button', { name:'Copy', exact:true });
  await copy.focus();
  await page.evaluate(() => window.pendingPng[0](false));
  await failure(0).waitFor();
  assert.ok(await failure(8).isVisible());
  assert.ok(await copy.evaluate(node => {
    const box = node.getBoundingClientRect();
    return document.activeElement === node &&
      node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }));

  for (const [index, attempt] of [[8, 2], [0, 3]]) {
    await save(index).click();
    await page.waitForFunction(i => window.pendingPng.length === i + 1, attempt);
    await failure(index).waitFor({ state:'detached' });
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(i => window.pendingPng[i](true), attempt),
    ]);
    assert.ok(file.suggestedFilename().endsWith(`_0${index + 1}_original.png`));
    assert.equal(await failure(0).count(), index === 8 ? 1 : 0);
  }
});

test('a rejected download releases its temporary link and file URL and can be retried', async suite => {
  const page = await browserFixture(suite);
  await page.clock.install();
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const save = page.getByTestId('sticker-card-0').getByRole('button', { name:'Native PNG', exact:true });
  await save.waitFor();
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    const revoke = URL.revokeObjectURL;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download || window.blockedDownload) return click.call(this);
      window.blockedDownload = this;
      throw new DOMException('Download blocked by fixture', 'NotAllowedError');
    };
    URL.revokeObjectURL = function (url) {
      if (url === window.blockedDownload?.href) window.downloadReleased = true;
      return revoke.call(URL, url);
    };
  });

  await save.click();
  const alert = page.getByRole('alert').filter({ hasText:'Could not save this sticker. Please try again.' });
  await alert.waitFor();
  assert.equal(await page.evaluate(() => window.blockedDownload.isConnected), false);
  await page.clock.fastForward(1500);
  assert.equal(await page.evaluate(() => window.downloadReleased), true);

  const png = await download(page, save, /_01_original\.png$/);
  assert.equal((await sharp(png).metadata()).format, 'png');
  await alert.waitFor({ state:'detached' });
});

test('static pack: change matte, inspect real file, save PNG and compare downloaded ZIP', async suite => {
  const page=await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  const settings=page.getByRole('button',{name:'Cutout settings'});
  await settings.click();
  assert.equal(await page.getByLabel(/Soft matte/).isChecked(),true,'Soft matte should be enabled by default');
  await page.getByLabel(/Transparent Cutout/).check();
  await settings.click();
  await page.getByTitle('Click to polish').first().click();
  const modal=page.getByRole('dialog');
  const draft=modal.getByRole('img',{name:'Sticker 1',exact:true});
  await draft.waitFor();
  const draftUrl=await draft.getAttribute('src');
  const stalePreview=await modal.evaluateHandle((root, draftUrl) => {
    let displayed=false;
    const check=node => {
      if (!(node instanceof Element)) return;
      for (const image of node.matches('img') ? [node] : node.querySelectorAll('img')) {
        if (image.alt==='Encoded file' && image.src===draftUrl) displayed=true;
      }
    };
    const observer=new MutationObserver(records => {
      for (const record of records) {
        if (record.type==='attributes') check(record.target);
        else record.addedNodes.forEach(check);
      }
    });
    observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['src','alt']});
    return () => { observer.disconnect(); return displayed; };
  },draftUrl);
  await modal.getByLabel(/Inspect encoded file/).check();
  const preview=modal.getByRole('img',{name:'Encoded file'});
  await preview.waitFor();
  const viewed=await preview.evaluate(async img => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
  const single=await download(page,modal.getByRole('button',{name:'Native PNG',exact:true}));
  assert.deepEqual(single,Buffer.from(viewed));
  assert.equal(await stalePreview.evaluate(stop=>stop()),false,'The editing raster must never be shown as the encoded file');
  await stalePreview.dispose();
  assert.equal((await inspectFile(page,single,'image/png')).frames[0].soft,60);
  await modal.getByRole('button',{name:'Close',exact:true}).click();
  const zip=await JSZip.loadAsync(await download(page,page.getByRole('button',{name:/Download native PNG ZIP/})));
  assert.equal(zip.file(/\.png$/).length,9);
  assert.deepEqual(await zip.file(/^sticker_01.*\.png$/)[0].async('nodebuffer'),single);
});

test('export selections keep canvas toggles, caption choices and preview backgrounds in sync', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const button = (scope, name) => scope.getByRole('button', { name, exact:true });
  const group = (scope, name) => scope.getByRole('group', { name, exact:true });
  const checkChoice = async (area, name, count) => {
    assert.equal(await area.getByRole('button', { pressed:false }).count(), count - 1);
    const selected = area.getByRole('button', { pressed:true });
    assert.equal(await selected.innerText(), name);
    assert.match(await selected.evaluate(node => getComputedStyle(node).textDecorationLine), /underline/);
  };
  const backgrounds = group(page, 'Preview background');
  await checkChoice(backgrounds, 'Light', 4);
  if (await page.evaluate(() => matchMedia('(hover:hover)').matches)) {
    const dark = button(backgrounds, 'Dark');
    const border = () => dark.evaluate(node => getComputedStyle(node).borderTopColor);
    await page.mouse.move(0, 0);
    const idle = await border();
    await dark.hover();
    assert.notEqual(await border(), idle);
    assert.equal(await dark.getAttribute('aria-pressed'), 'false');
  }
  for (const [label, settings, checkbox] of [
    ['Cutout', 'Cutout settings', 'Transparent Cutout'],
    ['Text', 'Caption style', 'Enable Caption Overlay'],
  ]) {
    const toggle = button(page, label);
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    await toggle.press('Space');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    if (label === 'Cutout') await checkChoice(backgrounds, 'Grid', 4);
    await button(page, settings).press('Enter');
    const box = group(page, settings).getByRole('checkbox', { name:checkbox, exact:true });
    assert.equal(await box.isChecked(), true);
    await box.press('Space');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    if (label === 'Cutout') await checkChoice(backgrounds, 'Light', 4);
    await page.keyboard.press('Escape');
  }

  await button(page, 'Caption style').press('Enter');
  const panel = group(page, 'Caption style');
  for (const [name, initial, next, count] of [
    ['Style', 'Pop', 'Pill', 3],
    ['Font', 'Auto Match', 'Rounded Cute', 6],
    ['Position', 'Bottom', 'Top', 2],
  ]) {
    const choices = group(panel, name);
    await checkChoice(choices, initial, count);
    await button(choices, next).press('Enter');
    await checkChoice(choices, next, count);
    assert.equal(await button(page, 'Text').getAttribute('aria-pressed'), 'true');
  }
  await page.keyboard.press('Escape');
  await button(backgrounds, 'Dark').press('Space');
  await page.getByTestId('sticker-card-0').getByTitle('Click to polish').click();
  const modal = page.getByRole('dialog');
  const preview = group(modal, 'Preview background');
  await preview.waitFor();
  await checkChoice(preview, 'Dark', 4);
  await button(preview, 'Chat').press('Space');
  await button(modal, 'Dark Mode').press('Enter');
  await checkChoice(preview, 'Chat', 4);

  const actual = modal.getByLabel('Inspect encoded file (1:1)');
  const backdrop = modal.getByRole('combobox', { name:'File backdrop' });
  await actual.check();
  assert.equal(await preview.count(), 0);
  await backdrop.selectOption({ label:'Blue' });
  await actual.uncheck();
  assert.equal(await backdrop.count(), 0);
  await checkChoice(preview, 'Chat', 4);
  await page.keyboard.press('Escape');
  await modal.waitFor({ state:'detached' });
  await checkChoice(backgrounds, 'Chat', 4);
});

test('export selections expose the active mode, platform and companion asset choices to assistive technology', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  const chat = panel.getByRole('button', { name:'Quick Chat', exact:true });
  const store = panel.getByRole('button', { name:'Store Pack', exact:true });
  assert.equal(await chat.getAttribute('aria-pressed'), 'true');
  await store.press('Enter');
  assert.equal(await store.getAttribute('aria-pressed'), 'true');
  assert.equal(await chat.getAttribute('aria-pressed'), 'false');

  const platforms = panel.getByRole('group', { name:'1. Target Platform' });
  const selected = platforms.getByRole('button', { pressed:true });
  assert.match(await selected.innerText(), /WhatsApp Stickers/);
  await platforms.getByRole('button', { name:/Discord/ }).press('Space');
  assert.match(await selected.innerText(), /Discord/);
  await panel.getByRole('button', { name:'Sticker (320×320)' }).press('Enter');
  assert.equal(await panel.getByRole('button', { name:'Sticker (320×320)' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await panel.getByRole('button', { name:'Emoji (128×128)' }).getAttribute('aria-pressed'), 'false');

  await platforms.getByRole('button', { name:/WeChat Sticker Store/ }).press('Enter');
  assert.match(await selected.innerText(), /WeChat Sticker Store/);
  const cover = panel.getByRole('group', { name:/Store Cover/ });
  const icon = panel.getByRole('group', { name:/Chat Panel Icon/ });
  const banner = panel.getByRole('group', { name:/Detail Banner/ });
  await icon.getByRole('button', { name:'#16', exact:true }).press('Enter');
  assert.equal(await icon.getByRole('button', { name:'#16', exact:true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await icon.getByRole('button', { name:'#1', exact:true }).getAttribute('aria-pressed'), 'false');
  assert.equal(await cover.getByRole('button', { name:'#1', exact:true }).getAttribute('aria-pressed'), 'true');
  await banner.getByRole('button', { name:'Mint Breeze' }).press('Space');
  assert.equal(await banner.getByRole('button', { name:'Mint Breeze' }).getAttribute('aria-pressed'), 'true');
  await chat.press('Enter');
  assert.equal(await store.getAttribute('aria-pressed'), 'false');
  assert.equal(await chat.getAttribute('aria-pressed'), 'true');
});

test('mixed-case pack links load the stored artwork and price using the canonical ID', async suite => {
  const page = await browserFixture(suite);
  const packId = 'aa11bb22-cc33-4d44-aa44-ffee88889999';
  const requests = [];
  const icon = new URL('/media/fixture.png?icon', origin).href;
  await page.route('**/api/packs/**', route => {
    const path = new URL(route.request().url()).pathname;
    requests.push([route.request().method(), path]);
    if (path.endsWith('/assets')) return route.fulfill({ json:{ assets:{icon}, creditCost:7 } });
    return route.fulfill({ json:{ pack:{
      id:packId, status:'COMPLETED', gridSize:'3x3', styleId:'flat-vector', themeId:'daily-essentials',
      userPrompt:'A cat', masterImageUrl:'/media/fixture.png', errorMessage:null,
      createdAt:'2026-11-29T00:00:00Z', slotsConfig:[],
    } } });
  });
  for (const path of ['/en/packs/view?id=' + packId.toUpperCase(), '/en/packs/' + packId.replace('cc', 'CC')]) {
    requests.length = 0;
    await page.goto(new URL(path, origin).href);
    await page.getByTestId('sticker-card-8').waitFor();
    const detail = '/api/packs/' + packId;
    assert.deepEqual(requests, [['GET', detail]]);
    const panel = page.getByRole('complementary');
    await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
    await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
    await panel.getByText('7 credits / AI', { exact:true }).waitFor({ timeout:5000 });
    await panel.getByRole('group', { name:/Chat Panel Icon/ }).getByRole('button', { name:'✨ AI', pressed:true }).waitFor();
    assert.deepEqual(requests, [['GET', detail], ['GET', detail + '/assets']]);
  }
});

test('late store assets restore untouched choices without replacing manual crops or templates', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const endpoint = `**/api/packs/${id}/assets`;
  const listing = Promise.withResolvers();
  const requests = [];
  await page.route(endpoint, async route => {
    requests.push(route.request().method());
    await listing.promise;
    const assets = Object.fromEntries(['cover', 'icon', 'banner', 'reward_guide', 'reward_thanks'].map(kind =>
      [kind, new URL(`/media/fixture.png?${kind}`, origin).href]
    ));
    return route.fulfill({ json:{ assets, creditCost:7 } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  const store = panel.getByRole('button', { name:'Store Pack', exact:true });
  await Promise.all([page.waitForRequest(endpoint), store.click()]);
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const icon = panel.getByRole('group', { name:/Chat Panel Icon/ });
  const banner = panel.getByRole('group', { name:/Detail Banner/ });
  const thanks = panel.getByRole('group', { name:/Appreciation Thanks/ });
  await icon.getByRole('button', { name:'#16', exact:true }).click();
  await icon.getByRole('button', { name:'Full Center' }).click();
  await banner.getByRole('button', { name:'Mint Breeze' }).click();
  await thanks.getByRole('button', { name:'#15', exact:true }).click();
  listing.resolve();
  await panel.getByText('7 credits / AI', { exact:true }).waitFor();
  for (const name of [/Store Cover/, /Appreciation Guide/]) {
    assert.equal(await panel.getByRole('group', { name }).getByRole('button', { name:'✨ AI', pressed:true }).count(), 1);
  }
  assert.equal(await icon.getByRole('button', { name:'#16', pressed:true }).count(), 1);
  assert.equal(await icon.getByRole('button', { name:'Full Center', pressed:true }).count(), 1);
  assert.equal(await banner.getByRole('button', { name:'Mint Breeze', pressed:true }).count(), 1);
  assert.equal(await thanks.getByRole('button', { name:'#15', pressed:true }).count(), 1);
  await icon.getByRole('button', { name:'✨ AI' }).click();
  await icon.getByRole('button', { name:'Regenerate (7 cr)' }).waitFor();
  await icon.getByRole('button', { name:'Crop' }).click();
  await panel.getByRole('button', { name:'Quick Chat' }).click();
  await store.click();
  assert.equal(await icon.getByRole('button', { name:'#16', pressed:true }).count(), 1);
  assert.deepEqual(requests, ['GET']);
});

function storeReceipt({ kind, clientRequestId }, remainingBalance = 93) {
  const imageUrl = new URL(`/media/packs/${user.id}/${id}/assets/${kind}-${clientRequestId}.png?v=1`, origin).href;
  return { kind, clientRequestId, remainingBalance, imageUrl };
}

function storePostReceipt(request, remainingBalance) {
  return { ...storeReceipt(request, remainingBalance), creditsCost:request.expectedCreditCost };
}

test('late store generation keeps the chosen crop and replaces the previously listed AI image', async suite => {
  const page = await browserFixture(suite);
  const endpoint = `**/api/packs/${id}/assets`;
  const listing = Promise.withResolvers();
  const generation = Promise.withResolvers();
  let newIcon;
  const requests = [];
  await page.route(endpoint, async route => {
    const method = route.request().method();
    requests.push(method);
    if (method === 'POST') {
      await generation.promise;
      const result = storePostReceipt(route.request().postDataJSON(), 95);
      newIcon = result.imageUrl;
      return route.fulfill({ status:201, json:result });
    }
    await listing.promise;
    return route.fulfill({ json:{ assets:{ icon:new URL('/media/fixture.png?old-icon', origin).href }, creditCost:7 } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await Promise.all([page.waitForRequest(endpoint), panel.getByRole('button', { name:'Store Pack' }).click()]);
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByRole('button', { name:'✨ AI' }).click();
  assert.equal(await icon.getByRole('button', { name:/Generate AI Icon/ }).isDisabled(), true);
  listing.resolve();
  await panel.getByText('7 credits / AI', { exact:true }).waitFor();
  const [submission] = await Promise.all([page.waitForRequest(endpoint), icon.getByRole('button', { name:'Regenerate (7 cr)' }).click()]);
  assert.equal(submission.postDataJSON().expectedCreditCost, 7);
  await icon.getByRole('button', { name:'Crop' }).click();
  await icon.getByRole('button', { name:'Full Center' }).click();
  const refreshed = page.waitForResponse('**/api/credits?summary=1');
  generation.resolve();
  await refreshed;
  assert.equal(await icon.getByRole('button', { name:'Full Center', pressed:true }).count(), 1);
  await Promise.all([page.waitForRequest(newIcon), icon.getByRole('button', { name:'✨ AI' }).click()]);
  assert.deepEqual(requests, ['GET', 'POST']);
});

test('store bundles wait only for selected AI assets and use the new image when ready', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const endpoint = `**/api/packs/${id}/assets`;
  const posts = [];
  let generation;
  await page.route(endpoint, async route => {
    if (route.request().method() === 'GET') return route.fallback();
    const request = route.request().postDataJSON();
    posts.push(request.kind);
    await generation.promise;
    if (posts.length === 1) return route.fulfill({ status:201, json:storePostReceipt(request) });
    return route.fulfill({ status:402, json:{ code:'INSUFFICIENT_CREDITS' } });
  });
  const redCover = await page.evaluate(() => {
    const surface = document.createElement('canvas');
    surface.width = surface.height = 240;
    const ctx = surface.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(40, 40, 160, 160);
    return surface.toDataURL().split(',')[1];
  });
  await page.route('**/media/**/assets/cover-*.png*', route =>
    route.fulfill({ contentType:'image/png', body:Buffer.from(redCover, 'base64') }));
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const wechat = panel.getByRole('button', { name:/^WeChat Sticker Store/ });
  await wechat.click();
  const bundle = panel.getByRole('button', { name:/^Export WeChat/ });
  const ready = bundle.and(page.locator('button:enabled'));
  await ready.waitFor();
  const include = panel.getByRole('checkbox', { name:'Include in bundle' });
  for (const [kind, label] of [
    ['cover', /^Store Cover/], ['cover', /^Store Cover/], ['icon', /^Chat Panel Icon/],
    ['banner', /^Detail Banner/], ['reward_guide', /^Appreciation Guide/], ['reward_thanks', /^Appreciation Thanks/],
  ]) {
    const card = panel.getByRole('group', { name:label });
    const ai = card.getByRole('button', { name:'✨ AI' });
    await ai.click();
    generation = Promise.withResolvers();
    const generate = card.getByRole('button', { name:/Generate AI|Regenerate/ });
    const [request] = await Promise.all([page.waitForRequest(endpoint), generate.click()]);
    assert.equal(request.postDataJSON().kind, kind);
    await card.getByRole('button', { name:/Generating/ }).waitFor();
    assert.equal(await bundle.isDisabled(), true, kind);
    await panel.getByRole('status').filter({ hasText:"The selected AI image isn't ready" }).waitFor();
    if (posts.length === 1) {
      await panel.getByRole('button', { name:/^LINE Creators Market/ }).click();
      assert.equal(await panel.getByRole('button', { name:/^Export LINE/ }).isDisabled(), true);
      await panel.getByRole('button', { name:/^Discord/ }).click();
      await download(page, panel.getByRole('button', { name:/^Export Discord/ }), /_discord_emoji_store_/);
      await wechat.click();
      assert.equal(await bundle.isDisabled(), true);
      await card.getByRole('button', { name:'Sticker', exact:true }).click();
      const manual = await JSZip.loadAsync(await download(page, bundle));
      const cover = await manual.file('03_表情封面_240x240.png').async('nodebuffer');
      assert.equal((await inspectFile(page, cover, 'image/png')).frames[0].red, 0);
      await ai.click();
      assert.equal(await bundle.isDisabled(), true);
    }
    if (kind.startsWith('reward_')) {
      await include.uncheck();
      assert.equal(await bundle.isEnabled(), true);
      await include.check();
      assert.equal(await bundle.isDisabled(), true);
    }
    generation.resolve();
    await ready.waitFor();
    if (posts.length === 1) {
      const result = await JSZip.loadAsync(await download(page, bundle));
      const cover = await result.file('03_表情封面_240x240.png').async('nodebuffer');
      assert.equal((await inspectFile(page, cover, 'image/png')).frames[0].red, 255);
    } else {
      await panel.getByText('Insufficient credits (needs 5).', { exact:true }).waitFor();
    }
  }
  assert.deepEqual(posts, ['cover', 'cover', 'icon', 'banner', 'reward_guide', 'reward_thanks']);
});

test('unreadable store media drops all five stale previews and retries with one free listing', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const listing = Promise.withResolvers();
  const previews = [
    ['cover', 'Store cover preview'], ['icon', 'Icon preview'], ['banner', 'Store banner preview'],
    ['reward_guide', 'Appreciation guide preview'], ['reward_thanks', 'Appreciation thanks preview'],
  ];
  const methods = [];
  const failed = new Set();
  const recovered = new Set();
  await page.route(`**/api/packs/${id}/assets*`, async route => {
    methods.push(route.request().method());
    if (route.request().method() !== 'GET') return route.abort();
    await listing.promise;
    const assets = Object.fromEntries(previews.map(([kind]) => {
      // A transient read can recover at the same URL. Expired links need a fresh one.
      const version = methods.length === 1 || kind === 'icon' ? 'expired' : 'new';
      return [kind, new URL(`/media/fixture.png?${version}=${kind}`, origin).href];
    }));
    return route.fulfill({ json:{ assets, creditCost:5 } });
  });
  await page.route('**/media/fixture.png?*', route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has('expired') && (methods.length === 1 || !query.has('expired', 'icon'))) {
      failed.add(query.get('expired'));
      return route.fulfill({ status:403, body:'Expired' });
    }
    recovered.add(query.get('new') ?? query.get('expired'));
    return route.fallback();
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const images = previews.map(([, alt]) => panel.getByAltText(alt, { exact:true }));
  const originals = await Promise.all(images.map(img => img.getAttribute('src')));
  listing.resolve();
  const alerts = panel.getByRole('alert').filter({ hasText:'Preview unavailable. Retry without using credits.' });
  await alerts.nth(4).waitFor();
  assert.equal(failed.size, 5);
  assert.deepEqual(await Promise.all(images.map(img => img.count())), [0, 0, 0, 0, 0]);
  assert.equal(await panel.getByAltText('1:1 icon').count(), 0);
  assert.equal(await panel.getByText('Rendering preview...').count(), 0);
  await alerts.first().getByRole('button', { name:'Retry' }).press('Enter');
  const restored = await Promise.all(images.map(img => img.getAttribute('src')));
  assert.deepEqual(recovered, failed);
  assert.ok(restored.every((url, index) => url && url !== originals[index]));
  assert.equal(await alerts.count(), 0);
  const zip = await JSZip.loadAsync(await download(page, panel.getByRole('button', { name:/Export WeChat/ })));
  assert.equal(zip.file(/\.(png|jpg)$/).length, 37);
  assert.deepEqual(methods, ['GET', 'GET']);
});

test('a late preview retry cannot replace a newly paid image or a manual crop', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const methods = [];
  const generating = Promise.withResolvers();
  const retrying = Promise.withResolvers();
  const expired = new URL('/media/fixture.png?expired', origin).href;
  const stale = new URL('/media/fixture.png?stale', origin).href;
  const cover = new URL('/media/fixture.png?cover', origin).href;
  const endpoint = `**/api/packs/${id}/assets`;
  let requestedStale = false;
  page.on('request', req => { if (req.url() === stale) requestedStale = true; });
  await page.route(expired, route => route.fulfill({ status:403 }));
  await page.route(endpoint, async route => {
    const req = route.request();
    methods.push(req.method());
    if (req.method() === 'POST') {
      await generating.promise;
      return route.fulfill({ status:201, json:storePostReceipt(req.postDataJSON(), 95) });
    }
    if (methods.length > 1) await retrying.promise;
    return route.fulfill({ json:{ assets:{ cover, icon:methods.length === 1 ? expired : stale }, creditCost:5 } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const icon = panel.getByRole('group', { name:/Chat Panel Icon/ });
  const retry = icon.getByRole('button', { name:'Retry' });
  await retry.waitFor();
  const coverPreview = panel.getByAltText('Store cover preview');
  const before = await coverPreview.getAttribute('src');
  const [paid] = await Promise.all([
    page.waitForRequest(endpoint), icon.getByRole('button', { name:/Regenerate/ }).click(),
  ]);
  await Promise.all([page.waitForRequest(endpoint), retry.click()]);
  assert.equal(await coverPreview.getAttribute('src'), before);
  await icon.getByRole('button', { name:'Crop' }).click();
  await icon.getByRole('button', { name:'Full Center' }).click();
  const refreshed = page.waitForResponse('**/api/credits?summary=1');
  generating.resolve();
  await refreshed;
  retrying.resolve();
  await panel.getByText('5 credits / AI', { exact:true }).waitFor();
  assert.equal(await coverPreview.getAttribute('src'), before);
  assert.equal(await icon.getByRole('button', { name:'Full Center', pressed:true }).count(), 1);
  const { imageUrl } = storeReceipt(paid.postDataJSON());
  await Promise.all([page.waitForRequest(imageUrl), icon.getByRole('button', { name:'✨ AI' }).click()]);
  await icon.getByAltText('Icon preview').waitFor();
  assert.equal(requestedStale, false);
  assert.deepEqual(methods, ['GET', 'POST', 'GET']);
});

test('a manual store preview can be redrawn locally without another request', async suite => {
  const page = await browserFixture(suite);
  const methods = [];
  await page.route(`**/api/packs/${id}/assets*`, route => {
    methods.push(route.request().method());
    return route.fallback();
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByAltText('Icon preview').waitFor();
  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (...args) {
      if (this.width === 96 && this.height === 96) throw new Error('Simulated tray preview failure');
      return getContext.apply(this, args);
    };
    window.restoreIconCanvas = () => { HTMLCanvasElement.prototype.getContext = getContext; };
  });
  await icon.getByRole('button', { name:'Full Center' }).click();
  await icon.getByRole('alert').waitFor();
  assert.equal(await icon.getByAltText('Icon preview').count(), 0);
  await page.evaluate(() => window.restoreIconCanvas());
  await icon.getByRole('button', { name:'Retry' }).click();
  await icon.getByAltText('Icon preview').waitFor();
  assert.equal(await icon.getByRole('button', { name:'Full Center', pressed:true }).count(), 1);
  assert.deepEqual(methods, ['GET']);
});

test('store generation waits for valid pricing while manual bundles and retry stay available', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const endpoint = `**/api/packs/${id}/assets`;
  const first = Promise.withResolvers();
  const replies = [
    { status:503, json:{} },
    { json:{ assets:{} } },
    { json:{ assets:{}, creditCost:0 } },
    { json:{ assets:{}, creditCost:1.5 } },
    { json:{ assets:null, creditCost:7 } },
    { json:{ assets:{}, creditCost:7 } },
  ];
  const methods = [];
  await page.route(endpoint, async route => {
    methods.push(route.request().method());
    if (methods.length === 1) {
      await first.promise;
      return route.fulfill({ json:{ assets:{}, creditCost:99 } });
    }
    return route.fulfill(replies[methods.length - 2]);
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  await page.clock.install();
  const panel = page.getByRole('complementary');
  await Promise.all([page.waitForRequest(endpoint), panel.getByRole('button', { name:'Store Pack' }).click()]);
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const sources = panel.getByRole('button', { name:'✨ AI', exact:true });
  assert.equal(await sources.count(), 5);
  for (const source of await sources.all()) await source.click();
  const generate = panel.getByRole('button', { name:/Generate AI / });
  assert.equal(await generate.count(), 5);
  assert.equal(await generate.and(page.locator('button:disabled')).count(), 5);
  assert.doesNotMatch(await panel.innerText(), /5 (cr\)|credits \/ AI)/);
  await page.clock.fastForward(20_000);
  const alert = panel.getByRole('alert').filter({ hasText:'Could not load AI images or pricing' });
  await alert.waitFor({ timeout:5_000 });
  const zip = await JSZip.loadAsync(await download(page, panel.getByRole('button', { name:/Export WeChat Sticker Store Bundle/ })));
  assert.ok(zip.file('01_表情主图_240x240/01.png'));
  for (const reply of replies) {
    assert.equal(await generate.and(page.locator('button:disabled')).count(), 5);
    await Promise.all([page.waitForResponse(endpoint), alert.getByRole('button', { name:'Retry' }).click()]);
    if (reply !== replies.at(-1)) await alert.waitFor({ timeout:5_000 });
  }
  await panel.getByText('7 credits / AI', { exact:true }).waitFor();
  first.resolve();
  await page.clock.fastForward(500);
  assert.equal(await alert.count(), 0);
  assert.equal(await generate.filter({ hasText:'(7 cr)' }).and(page.locator('button:enabled')).count(), 5);
  assert.deepEqual(methods, Array(replies.length + 1).fill('GET'));
});

test('a repeated store request shows the localized duplicate message without resubmitting', async suite => {
  const page = await browserFixture(suite);
  let posts = 0;
  await page.route(`**/api/packs/${id}/assets`, route => {
    if (route.request().method() === 'GET') return route.fallback();
    posts++;
    return route.fulfill({ status:409, json:{ code:'DUPLICATE_REQUEST', error:'Duplicate asset request is already processed' } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByRole('button', { name:'✨ AI' }).click();
  await icon.getByRole('button', { name:/Generate AI Icon/ }).click();
  await panel.getByText('We already received this request. No extra credits were charged.', { exact:true }).waitFor();
  assert.equal(posts, 1);
});

test('store recovery matches UUID spelling changes but requires the billed filename', async suite => {
  const page = await browserFixture(suite);
  const key = `sticker:pending-asset:${user.id}:${id}`;
  const request = { kind:'icon', clientRequestId:'AABB2222-CCCC-4333-8444-555555555555' };
  await page.addInitScript(({ key, request }) => sessionStorage.setItem(key, JSON.stringify(request)), { key, request });
  const receipt = storeReceipt({ ...request, clientRequestId:request.clientRequestId.toLowerCase() });
  const checks = [];
  await page.route(`**/api/packs/${id}/assets*`, route => {
    const req = route.request();
    const params = new URL(req.url()).searchParams;
    if (req.method() === 'GET' && !params.size) return route.fallback();
    checks.push([req.method(), Object.fromEntries(params)]);
    const imageUrl = checks.length === 1 ? storeReceipt(request).imageUrl : receipt.imageUrl;
    return route.fulfill({ json:{ ...receipt, status:'COMPLETED', imageUrl } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const retry = panel.getByRole('alert').getByRole('button', { name:'Retry' });
  await retry.waitFor();
  assert.deepEqual(await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), key), request);
  await Promise.all([page.waitForRequest(receipt.imageUrl, { timeout:5000 }), retry.click()]);
  await retry.waitFor({ state:'hidden', timeout:5000 });
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByRole('button', { name:/Regenerate/ }).waitFor();
  assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), null);
  assert.deepEqual(checks, [['GET', request], ['GET', request]]);
});

test('store recovers one paid request across disconnect, reload and mismatched receipts without overriding a crop', async suite => {
  const page = await browserFixture(suite);
  let original;
  let posts = 0;
  const checks = [];
  await page.route(`**/api/packs/${id}/assets*`, route => {
    const req = route.request();
    if (req.method() === 'POST') {
      posts++;
      original = req.postDataJSON();
      return route.abort('connectionclosed');
    }
    const query = new URL(req.url()).searchParams;
    if (!query.size) return route.fallback();
    checks.push(Object.fromEntries(query));
    const receipt = { ...storeReceipt(original), status:'COMPLETED' };
    const other = crypto.randomUUID();
    if (checks.length === 1) return route.fulfill({ status:202, json:{ ...checks.at(-1), status:'PENDING' } });
    if (checks.length === 2) receipt.clientRequestId = other;
    if (checks.length === 3) receipt.imageUrl = receipt.imageUrl.replace(original.clientRequestId, other);
    if (checks.length === 4) receipt.kind = 'cover';
    if (checks.length === 5) receipt.remainingBalance = -1;
    return route.fulfill({ json:receipt });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const panel = page.getByRole('complementary');
  const store = panel.getByRole('button', { name:'Store Pack', exact:true });
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  const ai = icon.getByRole('button', { name:'✨ AI' });
  const generate = icon.getByRole('button', { name:/Generate AI Icon/ });
  const retry = panel.getByRole('alert').getByRole('button', { name:'Retry' });
  const saved = () => page.evaluate(() => Object.values(sessionStorage).filter(item => item.includes('clientRequestId')));
  await page.getByTestId('sticker-card-8').waitFor();
  await store.click();
  await ai.click();
  await icon.getByRole('textbox').fill('Keep this direction out of the receipt');
  await generate.click();
  await retry.waitFor();
  assert.equal(await generate.isDisabled(), true);
  const bundle = panel.getByRole('button', { name:/^Export WhatsApp/ });
  assert.equal(await bundle.isDisabled(), true);
  assert.match(original.clientRequestId, UUID_RE);
  const request = { kind:'icon', clientRequestId:original.clientRequestId };
  assert.deepEqual((await saved()).map(item => JSON.parse(item)), [request]);
  await page.reload();
  await page.getByTestId('sticker-card-8').waitFor();
  await store.click();
  await retry.waitFor();
  await ai.click();
  for (let i=2; i<5; i++) {
    assert.equal(checks.length, i);
    assert.equal(await generate.isDisabled(), true);
    await retry.click();
    await retry.waitFor();
  }
  assert.equal(await generate.isDisabled(), true);
  await icon.getByRole('button', { name:'Crop' }).click();
  await icon.getByRole('button', { name:'Full Center' }).click();
  await bundle.and(page.locator('button:enabled')).waitFor();
  await Promise.all([page.waitForResponse('**/api/credits?summary=1'), retry.click()]);
  await retry.waitFor({ state:'hidden' });
  assert.equal(await icon.getByRole('button', { name:'Full Center', pressed:true }).count(), 1);
  await Promise.all([page.waitForRequest(storeReceipt(original).imageUrl), ai.click()]);
  assert.equal(await icon.getByRole('button', { name:/Regenerate/ }).isEnabled(), true);
  assert.deepEqual(await saved(), []);
  assert.deepEqual(checks, Array(6).fill(request));
  assert.equal(posts, 1);
});

test('store checks a gateway error in memory when storage is blocked, and only confirms an explicit refund', async suite => {
  const page = await browserFixture(suite);
  await page.addInitScript(() => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('sticker:pending-asset:')) throw new DOMException('Storage unavailable');
      return save.call(this, key, value);
    };
  });
  const posts = [];
  const reads = [];
  await page.route(`**/api/packs/${id}/assets*`, route => {
    const req = route.request();
    if (req.method() === 'POST') {
      posts.push(req.postDataJSON().clientRequestId);
      return posts.length === 1
        ? route.fulfill({ status:502, contentType:'text/html', body:'Bad Gateway' })
        : route.fulfill({ status:201, json:{ ...storePostReceipt(req.postDataJSON()), kind:'cover' } });
    }
    const query = new URL(req.url()).searchParams;
    if (!query.size) return route.fallback();
    reads.push(query.get('clientRequestId'));
    if (reads.length !== 2) return route.fulfill({ status:404, json:{} });
    return route.fulfill({ json:{ ...Object.fromEntries(query), status:'REFUNDED', remainingBalance:87 } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByRole('button', { name:'✨ AI' }).click();
  const generate = icon.getByRole('button', { name:/Generate AI Icon/ });
  await generate.click();
  const alert = panel.getByRole('alert');
  await alert.getByRole('button', { name:'Retry' }).waitFor();
  assert.doesNotMatch(await alert.innerText(), /Auto-Refunded/);
  await alert.getByRole('button', { name:'Retry' }).click();
  await alert.getByText('Generation Failed (Credits Auto-Refunded)').waitFor();
  await page.getByRole('link', { name:`Credits: 87 · ${user.name}` }).waitFor();
  assert.equal(posts.length, 1);
  assert.deepEqual(reads, [posts[0], posts[0]]);
  await generate.click();
  await alert.getByRole('button', { name:'Dismiss' }).click();
  assert.equal(await generate.isEnabled(), true);
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0], posts[1]);
  assert.deepEqual(reads, [posts[0], posts[0], posts[1]]);
});

test('store verifies the submitted price before accepting an image or a refunded balance', async suite => {
  const page = await browserFixture(suite);
  const replies = [63, 4, 0, 5.5, '5', undefined, null].map(creditsCost => ({ status:201, creditsCost }));
  replies.push({ status:502, creditsCost:63 });
  const posts = [], checks = [], images = [];
  page.on('request', req => {
    if (req.url().includes('/assets/icon-')) images.push(req.url());
  });
  await page.route(`**/api/packs/${id}/assets*`, route => {
    const req = route.request();
    if (req.method() === 'POST') {
      const request = req.postDataJSON();
      posts.push(request);
      const { status, creditsCost } = replies[posts.length - 1];
      const body = status === 201 ? storeReceipt(request, 37)
        : { code:'GENERATION_FAILED', error:'Credits refunded.', remainingBalance:37 };
      return route.fulfill({ status, json:{ ...body, creditsCost } });
    }
    const query = new URL(req.url()).searchParams;
    if (!query.size) return route.fallback();
    const lookup = Object.fromEntries(query);
    checks.push(lookup);
    if (checks.length % 2) return route.fulfill({ status:202, json:{ ...lookup, status:'PENDING' } });
    return route.fulfill({ json:{ ...lookup, status:'REFUNDED', remainingBalance:100 } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByRole('button', { name:'✨ AI' }).click();
  const generate = icon.getByRole('button', { name:/Generate AI Icon/ });
  const alert = panel.getByRole('alert');
  const retry = alert.getByRole('button', { name:'Retry' });
  for (const i of replies.keys()) {
    await generate.click();
    await retry.waitFor({ timeout:5000 });
    assert.equal(posts[i].expectedCreditCost, 5);
    const expected = { kind:'icon', clientRequestId:posts[i].clientRequestId };
    assert.equal(await generate.isDisabled(), true);
    assert.equal(await page.getByRole('link', { name:`Credits: 100 · ${user.name}` }).count(), 1);
    assert.doesNotMatch(await alert.innerText(), /refunded/i);
    assert.deepEqual(images, []);
    assert.deepEqual(checks.at(-1), expected);
    await retry.click();
    await alert.getByText('Generation Failed (Credits Auto-Refunded)').waitFor();
    assert.deepEqual(checks.slice(i * 2), [expected, expected]);
    assert.equal(posts.length, i + 1);
  }
});

test('store price changes require a new click at the refreshed price', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:320, height:800 });
  const quotes = [];
  await page.route(`**/api/packs/${id}/assets`, route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json:{ assets:{}, creditCost:quotes.length ? 9 : 7 } });
    }
    quotes.push(route.request().postDataJSON().expectedCreditCost);
    return quotes.length === 1
      ? route.fulfill({ status:409, json:{ code:'CREDIT_COST_CHANGED', creditCost:9 } })
      : route.fulfill({ status:402, json:{ code:'INSUFFICIENT_CREDITS' } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const thanks = panel.getByRole('group', { name:/Appreciation Thanks/ });
  await thanks.getByRole('button', { name:'✨ AI' }).click();
  await thanks.getByRole('button', { name:'Generate AI Thanks (7 cr)' }).click();
  const alert = panel.getByRole('alert').filter({ hasText:'No credits were charged' });
  await alert.waitFor({ timeout:5_000 });
  const confirm = thanks.getByRole('button', { name:'Generate AI Thanks (9 cr)' });
  await confirm.waitFor();
  const bounds = await alert.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 800, JSON.stringify(bounds));
  assert.deepEqual(quotes, [7]);
  await confirm.press('Enter');
  await panel.getByText('Insufficient credits (needs 9).', { exact:true }).waitFor();
  assert.deepEqual(quotes, [7, 9]);
  const updated = panel.getByRole('alert').filter({ hasText:'Insufficient credits' });
  const header = await page.locator('header').first().boundingBox();
  const second = await updated.boundingBox();
  assert.ok(second.y >= header.y + header.height && second.y + second.height <= 800, JSON.stringify(second));
});

test('store reveals refund and recovery controls without moving focus away from ongoing edits', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:320, height:800 });
  // WebKit can focus a newly inserted alert without moving the viewport.
  await page.addInitScript(() => {
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      return focus.call(this, this.matches('[role=alert]') ? { ...options, preventScroll:true } : options);
    };
  });
  let posts = 0;
  const delayed = Promise.withResolvers();
  await page.route(`**/api/packs/${id}/assets`, async route => {
    if (route.request().method() === 'GET') return route.fallback();
    if (++posts === 2) await delayed.promise;
    return route.fulfill({ status:504, json:{ code:'UPSTREAM_TIMEOUT', creditsCost:5, refundPending:true } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const thanks = panel.getByRole('group', { name:/Appreciation Thanks/ });
  await thanks.getByRole('button', { name:'✨ AI' }).click();
  const submit = thanks.getByRole('button', { name:/Generate AI Thanks/ });
  await submit.click();
  const alert = panel.getByRole('alert').filter({ hasText:"couldn't confirm your credit refund" });
  await alert.getByRole('button', { name:'Retry' }).waitFor();
  const bounds = await alert.boundingBox();
  const header = await page.locator('header').first().boundingBox();
  assert.ok(bounds.y >= header.y + header.height && bounds.y + bounds.height <= 800, JSON.stringify(bounds));
  assert.equal(await alert.evaluate(node => node === document.activeElement), true);
  await alert.getByRole('button', { name:'Dismiss' }).click();
  const editing = thanks.getByRole('textbox');
  try {
    await submit.click();
    await editing.fill('Still editing this scene');
  } finally {
    delayed.resolve();
  }
  await alert.waitFor();
  assert.equal(await editing.evaluate(node => node === document.activeElement), true);
  assert.equal(await editing.inputValue(), 'Still editing this scene');
  const field = await editing.boundingBox();
  assert.ok(field.y >= header.y + header.height && field.y + field.height <= 800, JSON.stringify(field));
  assert.equal(posts, 2);
});

for (const preview of ['look', 'store']) {
  test(`${preview} generation: unconfirmed refund overrides timeout copy and refreshes the balance without resubmitting`, async suite => {
    const page = await browserFixture(suite);
    const isLook = preview === 'look';
    const summary = Promise.withResolvers();
    let submissions = 0;
    let refreshes = 0;
    await page.route('**/api/credits?summary=1', async route => {
      if (!submissions) return route.fallback();
      refreshes++;
      await summary.promise;
      return route.fulfill({ json:{ balance:77 } });
    });
    await page.route(isLook ? '**/api/characters/explore' : `**/api/packs/${id}/assets`, route => {
      if (route.request().method() !== 'POST') return route.fallback();
      submissions++;
      return route.fulfill({ status:504, json:{
        code:'UPSTREAM_TIMEOUT', error:'Credits refunded.', refundPending:true, remainingBalance:95,
      } });
    });
    await page.goto(new URL(isLook ? '/en/studio' : `/en/packs/view?id=${id}`, origin).href);
    const wallet = balance => page.getByRole('link', { name:`Credits: ${balance} · ${user.name}` });
    await wallet(100).waitFor();
    if (isLook) {
      await page.locator('#studio-prompt').fill('Orange tabby cat');
      await page.getByTestId('step1-next-btn').click();
      await page.getByTestId('generate-look-btn').click();
    } else {
      await page.getByTestId('sticker-card-8').waitFor();
      const panel = page.getByRole('complementary');
      await panel.getByRole('button', { name:'Store Pack' }).click();
      const icon = panel.getByRole('group', { name:/Tray Icon/ });
      await icon.getByRole('button', { name:'✨ AI' }).click();
      await icon.getByRole('button', { name:/Generate AI Icon/ }).click();
    }
    const alert = page.getByRole('alert').filter({ hasText:"couldn't confirm your credit refund" });
    try {
      await alert.waitFor({ timeout:5_000 });
      assert.match(await alert.innerText(), /check your balance and contact support/i);
      await wallet('...').waitFor();
    } finally {
      summary.resolve();
    }
    await wallet(77).waitFor();
    if (isLook) await page.getByTestId('studio-credit-balance').getByText('Credits: 77', { exact:true }).waitFor();
    assert.equal(await alert.isVisible(), true);
    assert.doesNotMatch(await page.locator('body').innerText(), /Credits refunded\.|held credits are auto-refunded/i);
    assert.equal(submissions, 1);
    assert.equal(refreshes, 1);
  });
}

test('store drafts and paid generation stay with the pack across Quick Chat round trips', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  const endpoint = `**/api/packs/${id}/assets`;
  const generation = Promise.withResolvers();
  const methods = [];
  await page.route(endpoint, async route => {
    methods.push(route.request().method());
    if (route.request().method() === 'GET') return route.fulfill({ json:{ assets:{}, creditCost:7 } });
    await generation.promise;
    return route.fulfill({ status:402, json:{ code:'INSUFFICIENT_CREDITS' } });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  const store = panel.getByRole('button', { name:'Store Pack', exact:true });
  const chat = panel.getByRole('button', { name:'Quick Chat', exact:true });
  const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable:true })));
  assert.deepEqual(methods, []);
  await store.click();
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).click();
  const banner = panel.getByRole('group', { name:/Detail Banner/ });
  await banner.getByRole('button', { name:'✨ AI' }).click();
  await banner.getByRole('button', { name:'Cozy & Warm' }).click();
  const note = banner.getByRole('textbox');
  await note.fill('Keep the sunset');
  await chat.click();
  await store.click();
  assert.equal(await note.inputValue(), 'Keep the sunset');
  const [request] = await Promise.all([
    page.waitForRequest(endpoint), banner.getByRole('button', { name:'Generate AI Banner (7 cr)' }).click(),
  ]);
  assert.equal(request.postDataJSON().mood, 'cozy');
  assert.equal(request.postDataJSON().userPrompt, 'Keep the sunset');
  const pending = banner.getByRole('button', { name:'Generating banner...' });
  await pending.waitFor();
  await chat.click();
  assert.equal(await guarded(), true);
  assert.equal(await banner.count(), 0);
  const zip = await JSZip.loadAsync(await download(page, panel.getByRole('button', { name:/Download native PNG ZIP/ })));
  assert.equal(zip.file(/\.png$/).length, 16);
  await store.click();
  assert.equal(await pending.isDisabled({ timeout:5_000 }), true);
  await pending.evaluate(button => button.click());
  assert.equal(await note.inputValue(), 'Keep the sunset');
  await chat.click();
  const reply = page.waitForResponse(endpoint);
  generation.resolve();
  await reply;
  await page.waitForFunction(() => window.dispatchEvent(new Event('beforeunload', { cancelable:true })));
  await store.click();
  await panel.getByText('Insufficient credits (needs 7).', { exact:true }).waitFor();
  assert.equal(await banner.getByRole('button', { name:'Generate AI Banner (7 cr)' }).isEnabled(), true);
  assert.deepEqual(methods, ['GET', 'POST']);
});

test('store completion during Quick Chat defers the AI preview until the workshop is visible', async suite => {
  const page = await browserFixture(suite);
  const endpoint = `**/api/packs/${id}/assets`;
  let iconUrl;
  const generation = Promise.withResolvers();
  const methods = [];
  let previews = 0;
  page.on('request', request => { if (request.url() === iconUrl) previews++; });
  await page.route(endpoint, async route => {
    methods.push(route.request().method());
    if (route.request().method() === 'GET') return route.fulfill({ json:{ assets:{}, creditCost:7 } });
    await generation.promise;
    const result = storePostReceipt(route.request().postDataJSON());
    iconUrl = result.imageUrl;
    return route.fulfill({ status:201, json:result });
  });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  const store = panel.getByRole('button', { name:'Store Pack', exact:true });
  await store.click();
  const icon = panel.getByRole('group', { name:/Tray Icon/ });
  await icon.getByRole('button', { name:'✨ AI' }).click();
  await icon.getByRole('textbox').fill('Smiling face');
  await Promise.all([page.waitForRequest(endpoint), icon.getByRole('button', { name:'Generate AI Icon (7 cr)' }).click()]);
  await panel.getByRole('button', { name:'Quick Chat', exact:true }).click();
  await page.clock.install();
  const refreshed = page.waitForResponse('**/api/credits?summary=1');
  generation.resolve();
  await refreshed;
  await page.clock.fastForward(1_000);
  assert.equal(previews, 0);
  await Promise.all([page.waitForRequest(iconUrl), store.click()]);
  assert.equal(await icon.getByRole('textbox').inputValue(), 'Smiling face');
  assert.equal(await icon.getByRole('button', { name:'Regenerate (7 cr)' }).isEnabled(), true);
  assert.deepEqual(methods, ['GET', 'POST']);
});

test('choosing a sticker returns keyboard focus to the edited banner or appreciation slot', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:390, height:844 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack', exact:true }).press('Enter');
  await panel.getByRole('button', { name:/WeChat Sticker Store/ }).press('Enter');
  for (const name of [/Detail Banner/, /Appreciation Guide/]) {
    const group = panel.getByRole('group', { name });
    const slots = group.getByRole('button', { expanded:false });
    await slots.first().focus();
    for (const [position, sticker] of ['#16', '#15'].entries()) {
      const slot = slots.nth(position);
      assert.equal(await slot.evaluate(button => button === document.activeElement), true);
      await page.keyboard.press('Enter');
      await group.getByRole('button', { name:sticker, exact:true, pressed:false }).press('Space');
      assert.equal(await slot.innerText(), sticker);
      assert.equal(await slot.evaluate(button => button === document.activeElement), true, `${name}: ${sticker}`);
      await page.keyboard.press('Tab');
    }
  }
});

test('WeChat companion controls stay usable with large text on narrow screens', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:320, height:620 });
  const panel = page.getByRole('complementary');
  for (const locale of ['en', 'ar']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    await page.getByTestId('sticker-card-15').waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      document.documentElement.style.fontSize = '150%';
    });
    await panel.getByRole('button', { name:copy('Store Pack'), exact:true }).click();
    await panel.getByRole('button', { name:copy('WeChat Sticker Store') }).click();
    const asset = label => panel.getByRole('group', { name:copy(label), exact:true });
    const thanks = asset('Appreciation Thanks (750×750)');
    await thanks.waitFor();
    const fits = element => element.evaluate(node => node.scrollWidth <= node.clientWidth + 1);
    assert.ok(await fits(panel), locale);

    for (const group of [asset('Store Cover (240×240)'), thanks]) {
      const last = group.getByRole('button', { name:'#16', exact:true });
      await last.click();
      assert.equal(await last.getAttribute('aria-pressed'), 'true');
      assert.ok(await last.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const picker = button.parentElement.getBoundingClientRect();
        return rect.left >= picker.left - 1 && rect.right <= picker.right + 1;
      }));
    }
    for (const group of [asset('Detail Banner (750×400 No Text)'), asset('Appreciation Guide (750×560)')]) {
      const slot = group.getByRole('button', { expanded:false }).last();
      await slot.click();
      await group.getByRole('button', { name:'#16', exact:true, pressed:false }).press('Space');
      assert.equal(await slot.innerText(), '#16');
      assert.ok(await slot.evaluate(button => document.activeElement === button));
      assert.ok(await fits(group));
    }
    await thanks.getByRole('button', { name:copy('Mint Breeze'), exact:true }).click();
    await thanks.getByRole('button', { name:'✨ AI', exact:true }).click();
    await thanks.getByRole('textbox').fill('Warm colors');
    assert.ok(await fits(thanks));
    await panel.getByRole('checkbox', { name:copy('Include in bundle') }).uncheck();
    await thanks.waitFor({ state:'detached' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  }
});

test('store thumbnail pickers scroll to the last sticker without widening the mobile page', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  for (const locale of ['en', 'zh', 'ar']) {
    const copy = createCopy(JSON.parse(await readFile(new URL(`../src/messages/${locale}.json`, import.meta.url), 'utf8')));
    await page.setViewportSize({ width:320, height:800 });
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    await page.getByTestId('sticker-card-15').waitFor();
    await page.getByRole('button', { name:copy('Store Pack'), exact:true }).click();
    const last = page.locator('aside').getByRole('button', { name:'#16', exact:true }).first();
    for (const width of [320, 640]) {
      await page.setViewportSize({ width, height:800 });
      await last.click();
      const layout = await last.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        const picker = button.parentElement.getBoundingClientRect();
        return {
          content:document.documentElement.scrollWidth,
          visible:bounds.left >= picker.left - 1 && bounds.right <= picker.right + 1,
        };
      });
      assert.deepEqual(layout, { content:width, visible:true }, `${locale} at ${width}px`);
    }
  }
});

test('the store icon returns to the centered export after opposite arrow keys', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
  await panel.getByRole('button', { name:/^WhatsApp Stickers/ }).click();
  const center = panel.getByRole('button', { name:'Full Center', exact:true });
  const vertical = panel.getByRole('slider', { name:'Vertical', exact:true });
  async function trayPixels() {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      panel.getByRole('button', { name:/^Export WhatsApp/ }).click(),
    ]);
    const zip = await JSZip.loadAsync(await readFile(await file.path()), { checkCRC32:true });
    const png = await zip.file('tray_icon_96x96.png').async('nodebuffer');
    return sharp(png).ensureAlpha().raw().toBuffer();
  }

  await center.click();
  assert.equal(Number(await vertical.inputValue()), 0);
  const original = await trayPixels();
  await vertical.press('ArrowRight');
  assert.equal(Number(await vertical.inputValue()), 0.01);
  await vertical.press('ArrowLeft');
  assert.equal(Number(await vertical.inputValue()), 0);
  assert.deepEqual(await trayPixels(), original);
  await vertical.press('Home');
  assert.equal(Number(await vertical.inputValue()), -0.25);
  await vertical.press('End');
  assert.equal(Number(await vertical.inputValue()), 0.25);
  await center.click();
  assert.equal(Number(await vertical.inputValue()), 0);
});

test('rendering the store icon keeps the selected thumbnail in place', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:320, height:800 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  await page.getByRole('button', { name:'Store Pack', exact:true }).click();
  const last = page.locator('aside').getByRole('button', { name:'#16', exact:true });
  const icon = page.getByRole('img', { name:'1:1 icon', exact:true });
  const position = () => last.evaluate(button => button.getBoundingClientRect().left);
  await last.click();
  assert.equal(await icon.count(), 0);
  const before = await position();
  await page.clock.fastForward(500);
  await icon.waitFor();
  assert.equal(await position(), before);
});

test('the 1:1 store icon uses the current platform dimensions and keeps a live crop', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:320, height:800 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-8').waitFor();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
  const icon = panel.getByAltText('1:1 icon', { exact:true });
  for (const [name, width, height] of [
    [/^WeChat Sticker Store/, 50, 50],
    [/^LINE Creators Market/, 96, 74],
    [/^WhatsApp Stickers/, 96, 96],
    [/^Telegram Stickers/, 100, 100],
  ]) {
    await panel.getByRole('button', { name }).click();
    assert.equal(await icon.count(), 0, 'hide the previous platform while rendering');
    await page.clock.fastForward(500);
    const size = await icon.evaluate(async image => {
      await image.decode();
      const rect = image.getBoundingClientRect();
      return [image.naturalWidth, image.naturalHeight, rect.width, rect.height];
    });
    assert.deepEqual(size, [width, height, width, height]);
    const src = await icon.getAttribute('src');
    await panel.getByRole('slider', { name:'Vertical', exact:true }).press('ArrowRight');
    assert.equal(await icon.getAttribute('src'), src, 'keep the current crop during the debounce');
  }
});

test('oversized files show the difference even one byte past the limit', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.goto(new URL('/en/packs/view?id=' + id, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  await panel.getByRole('button', { name:/^WeChat Sticker Store/ }).click();
  await page.evaluate(() => {
    // Pad each JPEG to a fixed size across retries, including one exactly at its limit.
    const sizes = { 400:80 * 1024 + 1, 560:500 * 1024 + 51, 750:500 * 1024 };
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      const size = sizes[this.height];
      if (this.width !== 750 || type !== 'image/jpeg' || !size) return encode.call(this, done, type, quality);
      return encode.call(this, blob => done(new Blob([blob, new Uint8Array(size - blob.size)], { type })), type, quality);
    };
  });
  await panel.getByRole('button', { name:/^Export WeChat/ }).click();
  const alert = panel.getByRole('alert').filter({ hasText:'Byte-limit check failed' });
  const draft = alert.getByRole('button', { name:'Download Draft ZIP Anyway' });
  const zip = await JSZip.loadAsync(await download(page, draft, /_wechat_store_draft_/), { checkCRC32:true });
  const files = alert.getByRole('listitem');
  assert.equal(await files.count(), 2);
  for (const [path, limit, extra] of [
    ['05_详情页横幅_750x400.jpg', 80, 1], ['06_赞赏引导图_750x560.jpg', 500, 51],
  ]) {
    const bytes = (await zip.file(path).async('nodebuffer')).length;
    assert.equal(bytes, limit * 1024 + extra);
    const text = await files.filter({ hasText:path }).innerText();
    const match = text.match(/([\d.]+)KB > (\d+)KB/);
    assert.ok(match && Number(match[1]) > limit && Number(match[2]) === limit, text);
    assert.equal(Math.round(Number(match[1]) * 1024), bytes);
  }
  assert.equal((await zip.file('07_赞赏致谢图_750x750.jpg').async('nodebuffer')).length, 500 * 1024);
});

test('store ZIP download failures keep the draft and never claim a successful export', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.setViewportSize({ width:320, height:540 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const bundle = panel.getByRole('button', { name:/^Export .* Bundle/ });
  const draft = panel.getByRole('button', { name:'Download Draft ZIP Anyway' });
  const error = panel.getByRole('alert').filter({ hasText:'Could not start the download. Please try again.' });
  await page.evaluate(() => {
    // Record only ZIPs. Reject one file URL at a time, leaving previews alone.
    const create = URL.createObjectURL;
    window.zipAttempts = [];
    URL.createObjectURL = function (blob) {
      if (blob.type === 'application/zip') {
        window.zipAttempts.push(blob);
        if (window.rejectZip) {
          window.rejectZip = false;
          throw new DOMException('File URL unavailable in fixture', 'InvalidStateError');
        }
      }
      return create.call(URL, blob);
    };
  });
  async function rejectDownload(button) {
    await page.evaluate(() => { window.rejectZip = true; });
    await button.evaluate(node => node.scrollIntoView({ block:'end' }));
    await button.click();
    await error.waitFor();
    assert.ok(await error.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }));
    assert.equal(await panel.getByText(/Exported \d+ files|Verified compliant/).count(), 0);
  }

  await panel.getByRole('button', { name:/^Discord/ }).click();
  await rejectDownload(bundle);
  const zip = await JSZip.loadAsync(await download(page, bundle, /_discord_emoji_store_/), { checkCRC32:true });
  assert.equal(zip.file(/\.png$/).length, 16);
  await error.waitFor({ state:'detached' });
  await panel.getByText(/Exported 16 files/).waitFor();

  await panel.getByRole('button', { name:/^WeChat Sticker Store/ }).click();
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (this.width === 750 && type === 'image/jpeg') {
        return encode.call(this, blob => done(new Blob([blob, new Uint8Array(512 * 1024)], { type })), type, quality);
      }
      return encode.call(this, done, type, quality);
    };
  });
  await bundle.click();
  await draft.waitFor();
  assert.equal(await page.evaluate(() => window.zipAttempts.length), 2);
  await rejectDownload(draft);
  await panel.getByText(/Byte-limit check failed/).waitFor();
  const retry = await JSZip.loadAsync(await download(page, draft, /_wechat_store_/), { checkCRC32:true });
  assert.ok(retry.file('07_赞赏致谢图_750x750.jpg'));
  assert.ok(await page.evaluate(() => window.zipAttempts.length === 4 && window.zipAttempts[2] === window.zipAttempts[3]));
  await error.waitFor({ state:'detached' });
  await draft.waitFor();

  // A failed Quick Chat download leaves the same submission draft available.
  const chat = panel.getByRole('button', { name:'Quick Chat', exact:true });
  const store = panel.getByRole('button', { name:'Store Pack', exact:true });
  await chat.click();
  await page.evaluate(() => { window.rejectZip = true; });
  await panel.getByRole('button', { name:/^Download native PNG ZIP/ }).click();
  const failed = panel.getByRole('alert').filter({ hasText:'ZIP export failed' });
  await failed.waitFor();
  await store.click();
  assert.equal(await failed.isVisible(), false);
  await panel.getByText(/Byte-limit check failed/).waitFor();
  await download(page, draft, /_wechat_store_draft_/);
  assert.ok(await page.evaluate(() => window.zipAttempts.at(-1) === window.zipAttempts[3]));

  await chat.click();
  await page.getByTestId('sticker-card-15').getByRole('button', { name:'Move sticker earlier' }).click();
  await store.click();
  assert.equal(await draft.count(), 0);
  assert.equal(await panel.getByText(/Byte-limit check failed/).count(), 0);
});

test('late ZIP results stay with the platform and options that were actually encoded', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-15').waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:'Store Pack' }).click();
  const wechat = panel.getByRole('button', { name:/WeChat Sticker Store/ });
  const bundle = panel.getByRole('button', { name:/^Export .* Bundle/ });
  const draft = panel.getByRole('button', { name:'Download Draft ZIP Anyway' });
  const failed = page.getByText('ZIP export failed. Please try again.');
  await wechat.click();
  await panel.getByText('5 credits / AI', { exact:true }).waitFor();
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      // Pause only the first WeChat sticker. Simulate an encoder failure or
      // a JPEG over the byte budget when testing the other completion paths.
      if (window.pauseNextSticker && this.width === 240 && type === 'image/png') {
        window.pauseNextSticker = false;
        window.resumeSticker = () => {
          delete window.resumeSticker;
          if (window.encodeFailure) done(null);
          else encode.call(this, done, type, quality);
        };
        return;
      }
      if (window.padJpegs && this.width === 750 && type === 'image/jpeg') {
        return encode.call(this, blob => done(new Blob([blob, new Uint8Array(512 * 1024)], { type })), type, quality);
      }
      return encode.call(this, done, type, quality);
    };
  });
  async function pauseZip(outcome) {
    await page.evaluate(result => {
      window.pauseNextSticker = true;
      window.encodeFailure = result === 'error';
      window.padJpegs = result === 'oversized';
    }, outcome);
    await bundle.click();
    await page.waitForFunction(() => Boolean(window.resumeSticker));
  }
  async function resumeZip() {
    await page.evaluate(() => window.resumeSticker());
    await bundle.waitFor();
  }

  await pauseZip('ok');
  await panel.getByRole('button', { name:/^Discord/ }).click();
  const [original] = await Promise.all([page.waitForEvent('download'), resumeZip()]);
  assert.match(original.suggestedFilename(), /_wechat_store_/);
  const zip = await JSZip.loadAsync(await readFile(await original.path()));
  assert.ok(zip.file('07_赞赏致谢图_750x750.jpg'));
  assert.equal(await panel.getByText(/All within platform byte limits|Verified compliant/).count(), 0);
  await panel.getByText(/Target spec: 128×128/).waitFor();
  await download(page, bundle, /_discord_emoji_store_/);
  await panel.getByText(/Verified compliant: all files meet 128×128/).waitFor();
  await panel.getByText(/Exported 16 files/).waitFor();
  await panel.getByRole('button', { name:'Quick Chat', exact:true }).click();
  await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
  await panel.getByText(/Exported 16 files/).waitFor();
  await panel.getByRole('button', { name:'Quick Chat', exact:true }).click();
  const native = panel.getByRole('button', { name:/^Download native PNG ZIP/ });
  const chatZip = await JSZip.loadAsync(await download(page, native, /_png_/), { checkCRC32:true });
  assert.equal(chatZip.file(/\.png$/).length, 16);
  await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
  await panel.getByText(/Verified compliant: all files meet 128×128/).waitFor();
  await panel.getByText(/Exported 16 files/).waitFor();

  await wechat.click();
  await pauseZip('oversized');
  await page.getByLabel('Include in bundle').uncheck();
  await resumeZip();
  assert.equal(await draft.count(), 0);
  assert.equal(await panel.getByText(/Over byte limit|Byte-limit check failed/).count(), 0);
  await page.getByLabel('Include in bundle').check();
  await bundle.click();
  await draft.waitFor();
  await panel.getByText(/Byte-limit check failed/).waitFor();
  await pauseZip('error');
  await panel.getByRole('button', { name:/^Discord/ }).click();
  await resumeZip();
  assert.equal(await failed.count(), 0);
  assert.equal(await draft.count(), 0);
  await wechat.click();
  await pauseZip('error');
  await resumeZip();
  await failed.waitFor();
  await panel.getByRole('button', { name:'Quick Chat', exact:true }).click();
  assert.equal(await failed.isVisible(), false);
  await panel.getByRole('button', { name:'Store Pack', exact:true }).click();
  await panel.getByRole('button', { name:/^Discord/ }).click();
  assert.equal(await failed.count(), 0);
});

test('Arabic export dimensions show width before height in labels, downloads and previews', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value:() => { throw new Error('Unexpected share'); } });
  });
  const copy = createCopy(JSON.parse(await readFile(new URL('../src/messages/ar.json', import.meta.url), 'utf8')));
  await page.goto(new URL(`/ar/packs/view?id=${id}`, origin).href);
  const card = page.getByTestId('sticker-card-0');
  await card.waitFor();
  const panel = page.getByRole('complementary');
  await panel.getByRole('button', { name:copy('Store Pack'), exact:true }).click();
  const platforms = panel.getByRole('group', { name:copy('1. Target Platform') });

  // The DOM string is identical when the browser displays the two numbers in reverse.
  async function checkSizes(scope, expected) {
    const sizes = await scope.locator('bdi').evaluateAll(labels => labels.flatMap(label => {
      const match = label.textContent.match(/^(\d+)×(\d+)/);
      if (!match || match[1] === match[2]) return [];
      const digits = [];
      const walk = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walk.nextNode()) {
        const node = walk.currentNode;
        for (const digit of node.data.matchAll(/\d/g)) {
          range.setStart(node, digit.index);
          range.setEnd(node, digit.index + 1);
          digits.push(range.getBoundingClientRect());
        }
      }
      const first = digits[0], last = digits.at(-1);
      return [first.x < last.x && Math.abs(first.y - last.y) < 2 ? match[0] : 'incorrect visual order for ' + match[0]];
    }));
    assert.deepEqual(sizes.sort(), expected.sort());
  }

  await platforms.getByRole('button', { name:copy('WeChat Sticker Store') }).click();
  await panel.getByRole('group', { name:copy('Detail Banner (750×400 No Text)'), exact:true }).waitFor();
  await checkSizes(panel, ['750×400', '750×400', '750×560']);
  await platforms.getByRole('button', { name:copy('LINE Creators Market') }).click();
  const label = '370×320 PNG';
  const save = card.getByRole('button', { name:label, exact:true });
  await save.waitFor();
  await checkSizes(panel, ['370×320', '370×320', '96×74', '96×74', '96×74']);
  await checkSizes(save, ['370×320']);
  assert.equal(await save.getAttribute('title'), `${copy('Save sticker')} · \u2066${label}\u2069`);
  assert.equal(await save.evaluate(node => getComputedStyle(node).direction), 'rtl');

  await card.getByTitle(copy('Click to polish')).press('Enter');
  const modal = page.getByRole('dialog');
  await modal.getByLabel(copy('Inspect encoded file (1:1)'), { exact:true }).check();
  await modal.getByText(/370×320 px/).waitFor();
  await checkSizes(modal, ['370×320', '370×320']);
  await page.setViewportSize({ width:320, height:800 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await modal.getByRole('button', { name:copy('Share'), exact:true }).waitFor();
  await checkSizes(modal, ['370×320', '370×320']);
  const file = await download(page, modal.getByRole('button', { name:label, exact:true }), /_01_line\.png$/);
  assert.deepEqual([file.readUInt32BE(16), file.readUInt32BE(20)], [370, 320]);
});

test('store cards identify the small file and offer native detail without changing cutout or store mode', async suite => {
  const page=await browserFixture(suite,undefined,{dims:4,cellSize:512});
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  await page.getByText(/Each cell ≈ 512×512 px/).waitFor();
  await page.getByRole('button',{name:'Store Pack',exact:true}).click();
  await page.getByRole('button',{name:'512×512 WEBP',exact:true}).first().waitFor();
  await page.getByRole('button',{name:/WeChat Sticker Store/}).click();
  const wechatDownloadBtn = page.getByRole('button',{name:'240×240 PNG',exact:true}).first();
  const wechatBtnBox = await wechatDownloadBtn.boundingBox();
  assert.ok(wechatBtnBox && wechatBtnBox.height <= 36 && wechatBtnBox.width >= 90,
    `240×240 PNG button should stay compact on a single line, got ${JSON.stringify(wechatBtnBox)}`);
  const platform=await download(page,wechatDownloadBtn,/_wechat\.png$/);
  assert.deepEqual([platform.readUInt32BE(16),platform.readUInt32BE(20)],[240,240]);
  const native=await download(page,page.getByRole('button',{name:'Save native PNG instead'}).first(),/_original\.png$/);
  const softEdgeCount=await page.evaluate(async bytes => {
    const image=await createImageBitmap(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
    const surface=document.createElement('canvas'); surface.width=image.width; surface.height=image.height;
    const ctx=surface.getContext('2d'); ctx.drawImage(image,0,0); image.close();
    const rgba=ctx.getImageData(0,0,surface.width,surface.height).data;
    let soft=0;
    for (let off=0;off<rgba.length;off+=4) if (Math.abs(rgba[off]-35)<=8 && Math.abs(rgba[off+3]-128)<=12) soft++;
    return soft;
  },[...native]);
  assert.equal(softEdgeCount,472,'Store mode cutout must default to soft matte without gray halos');
  await page.getByTitle('Click to polish').first().click();
  const modal=page.getByRole('dialog');
  await modal.getByLabel(/Inspect encoded file/).check();
  await modal.getByText(/240×240 px/).waitFor();
  assert.deepEqual(await download(page,modal.getByRole('button',{name:/native PNG/i}),/_original\.png$/),native);
  await modal.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Quick Chat',exact:true}).click();
  assert.deepEqual(await download(page,page.getByTitle('Save sticker · Native PNG',{exact:true}).first(),/_original\.png$/),native);
  const scan=await page.evaluate(async bytes => {
    const image=await createImageBitmap(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
    const canvas=document.createElement('canvas'); canvas.width=image.width; canvas.height=image.height;
    const ctx=canvas.getContext('2d'); ctx.drawImage(image,0,0); image.close();
    return {width:canvas.width,corner:ctx.getImageData(0,0,1,1).data[3],stripe:[...ctx.getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),4,1).data].filter((_,index)=>index%4===0)};
  },[...native]);
  assert.ok(scan.width>384); assert.equal(scan.corner,0);
  assert.deepEqual(scan.stripe.sort((left,right)=>left-right),[35,35,239,239]);
});

test('clay downloads protect a cream surface adjoining white paper and can restore the old matte', async suite => {
  const page=await browserFixture(suite,undefined,{styleId:'3d-blindbox'});
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  await page.getByRole('button',{name:'Store Pack'}).click();
  const settings=page.getByRole('button',{name:'Cutout settings'});
  await settings.click();
  const protection=page.getByLabel(/Protect pale materials/);
  assert.ok(await protection.isChecked()); await settings.click();
  const native=page.getByRole('button',{name:/^(Save native PNG instead|Saved native PNG)$/}).first();
  async function checkCream(expected) {
    const bytes=await download(page,native,/_original\.png$/);
    const result=await page.evaluate(async bytes => {
      const bitmap=await createImageBitmap(new Blob([Uint8Array.from(bytes)],{type:'image/png'}));
      const surface=document.createElement('canvas'); surface.width=bitmap.width; surface.height=bitmap.height;
      const ctx=surface.getContext('2d'); ctx.drawImage(bitmap,0,0); bitmap.close();
      const rgba=ctx.getImageData(0,0,surface.width,surface.height).data;
      let cream=0;
      for (let offset=0;offset<rgba.length;offset+=4) if (rgba[offset]===249 && rgba[offset+1]===230 && rgba[offset+2]===219 && rgba[offset+3]===255) cream++;
      return {cream,corner:rgba[3]};
    },[...bytes]);
    assert.deepEqual(result,{cream:expected,corner:0});
  }
  await checkCream(15*20);
  await settings.click(); await page.getByLabel(/Soft matte/).uncheck(); await protection.uncheck(); await settings.click();
  await checkCream(0);
});

test('studio: the generation message stays accurate while stickers load', async suite => {
  const page = await browserFixture(suite, (route, pack) =>
    route.fulfill({ status:201, json:packReceipt(pack, 90) })
  );
  await page.setViewportSize({ width:320, height:720 });
  const release = Promise.withResolvers();
  await page.route('**/media/fixture.png', async route => {
    await release.promise;
    return route.fallback();
  });
  try {
    await page.goto(new URL('/en/studio', origin).href);
    await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
    await page.locator('#studio-prompt').fill('A round cat');
    await page.getByTestId('step1-skip-to-pack-btn').click();
    await page.getByTestId('generate-pack-btn').click();
    const message = page.getByTestId('generation-complete');
    const download = page.getByRole('button', { name:/Download native PNG ZIP/ });
    await page.getByText('Slicing stickers...', { exact:true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.getByTitle('Click to polish').count(), 0);
    assert.equal(await download.isDisabled(), true);
    const copy = 'Sticker sheet generated. Once the stickers appear, you can copy, edit, or export them.';
    assert.ok(await message.getByText(copy, { exact:true }).isVisible());
    const height = (await message.boundingBox()).height;

    release.resolve();
    await page.getByTestId('sticker-card-8').waitFor();
    assert.equal(await download.isEnabled(), true);
    assert.ok(await message.getByText(copy, { exact:true }).isVisible());
    assert.equal((await message.boundingBox()).height, height);
  } finally {
    release.resolve();
  }
});

test('studio: an immediate sheet failure can retry the same pack without another generation', async suite => {
  const submissions = [], reads = [];
  const page = await browserFixture(suite, (route, pack) => {
    submissions.push(pack);
    return route.fulfill({ status:201, json:packReceipt(pack, 90) });
  });
  await page.route('**/api/packs/*', route => {
    reads.push([route.request().method(), new URL(route.request().url()).pathname]);
    return route.fulfill({ json:{ pack:submissions[0] } });
  });
  // Resolve before the initial pack effect runs. A network round trip can hide this race.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.sheetReads = 0;
    window.fetch = (input, init) => {
      if (String(input.url ?? input).endsWith('/media/fixture.png') && ++window.sheetReads === 1) {
        return Promise.resolve(new Response(null, { status:404 }));
      }
      return send(input, init);
    };
  });

  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A round cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByText('Sticker sheet unavailable.', { exact:true }).waitFor({ timeout:5000 });
  assert.equal(await page.getByTestId('generation-complete').count(), 0);
  assert.deepEqual(reads, []);

  await page.getByRole('button', { name:'Retry', exact:true }).click();
  await page.getByTestId('sticker-card-8').waitFor();
  assert.equal(submissions.length, 1);
  assert.deepEqual(reads, [['GET', `/api/packs/${submissions[0].id}`]]);
  assert.equal(await page.evaluate(() => window.sheetReads), 2);
  assert.ok(await page.getByRole('button', { name:/Download native PNG ZIP/ }).isEnabled());
});

test('studio: static generation submits one grid pack and opens exporter immediately', async suite => {
  const requests=[];
  const page=await browserFixture(suite,(route,pack)=>{
    const body=route.request().postDataJSON(); requests.push(body);
    return route.fulfill({status:201,json:packReceipt({...pack, gridSize:body.gridSize,themeId:body.themeId},90)});
  });
  await page.goto(new URL('/en/studio',origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact: true }).waitFor();
  await page.locator('#studio-prompt').fill('A round cat (local E2E)');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByRole('button',{name:/Generate HD Pack/}).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length,1);
  assert.match(requests[0].clientRequestId, UUID_RE);
  assert.equal(requests[0].gridSize,'3x3');
  assert.equal(requests[0].slots.length,9);
  const zip=await JSZip.loadAsync(await download(page,page.getByRole('button',{name:/Download native PNG ZIP/})));
  assert.equal(zip.file(/\.png$/).length,9);
});

for (const phase of ['sign-out during encoding', 'account switch during upload', 'upload timeout']) {
  test(`studio cancels thumbnail work on ${phase}`, { timeout:30000 }, async suite => {
    let author = user, packId;
    const page = await browserFixture(suite, (route, pack) => {
      packId = pack.id;
      return route.fulfill({ status:201, json:packReceipt(pack, 90) });
    });
    await installDeadlineClock(page);
    await page.addInitScript(() => {
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (callback, type, ...args) {
        if (type !== 'image/webp' || this.width !== 480 || this.height !== 480) {
          return encode.call(this, callback, type, ...args);
        }
        return encode.call(this, blob => {
          window.thumbType = blob?.type;
          window.releaseThumb = () => callback(blob);
        }, type, ...args);
      };
      const send = window.fetch;
      window.thumbSignals = [];
      window.fetch = (input, init) => {
        if (String(input.url ?? input).endsWith('/thumb')) window.thumbSignals.push(init.signal);
        return send(input, init);
      };
    });
    await page.route('**/api/auth/get-session*', route => route.fulfill({
      json:author && { user:author, session:{ userId:author.id } },
    }));
    await page.route('**/api/auth/sign-out', route => {
      author = null;
      return route.fulfill({ json:{ success:true } });
    });
    const release = Promise.withResolvers();
    await page.route('**/api/packs/*/thumb', async route => {
      await release.promise;
      return route.fulfill({ json:{ ok:true } });
    });
    const completed = page.getByTestId('generation-complete');
    const refresh = async next => {
      await page.clock.fastForward(6100);
      author = next;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.locator(`header a[aria-label*="${author.name}"]`).waitFor();
    };
    try {
      await page.goto(new URL('/en/studio', origin).href);
      await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
      await page.locator('#studio-prompt').fill('A round cat');
      await page.getByTestId('step1-skip-to-pack-btn').click();
      await page.getByTestId('generate-pack-btn').click();
      await completed.waitFor();
      await page.waitForFunction(() => !!window.releaseThumb);
      assert.equal(await page.evaluate(() => window.thumbType), 'image/webp');
      if (phase === 'sign-out during encoding') {
        await page.getByRole('button', { name:'Sign Out', exact:true }).click();
        await completed.waitFor({ state:'hidden' });
        await page.evaluate(() => window.releaseThumb());
        assert.equal(await page.evaluate(() => window.thumbSignals.length), 0);
        return;
      }
      const [request] = await Promise.all([
        page.waitForRequest(`**/api/packs/${packId}/thumb`),
        page.evaluate(() => window.releaseThumb()),
      ]);
      assert.equal(request.method(), 'POST');
      assert.equal(request.headers()['content-type'], 'image/webp');
      await page.getByTitle('Click to polish').nth(8).waitFor();
      await refresh({ ...user, name:'Same author' });
      const aborted = () => page.evaluate(() => window.thumbSignals.map(signal => signal?.aborted));
      assert.deepEqual(await aborted(), [false]);
      if (phase === 'account switch during upload') {
        await refresh({ ...user, id:'next-author', name:'Next author' });
        await completed.waitFor({ state:'hidden' });
      } else {
        await page.clock.fastForward(15000);
        assert.ok(await completed.isVisible());
        assert.equal(await page.getByTitle('Click to polish').count(), 9);
      }
      assert.deepEqual(await aborted(), [true]);
    } finally {
      release.resolve();
    }
  });
}

for (const kind of ['look', 'pack']) {
  test(`studio keeps the original draft after a ${kind} author change without starting recovery`, async suite => {
    const page = await browserFixture(suite);
    const requests = [];
    const look = kind === 'look';
    await page.route(look ? '**/api/characters/explore' : '**/api/packs', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ status:409, json:{ code:'ACCOUNT_CHANGED', error:'Account changed' } });
    });
    await page.goto(new URL('/en/studio', origin).href);
    await page.getByRole('link', { name:'Credits: 100 · ' + user.name }).waitFor();
    await page.locator('#studio-prompt').fill('Original cat');
    await page.getByTestId(look ? 'step1-next-btn' : 'step1-skip-to-pack-btn').click();
    const submit = page.getByTestId(look ? 'generate-look-btn' : 'generate-pack-btn');
    await submit.click();
    await page.getByRole('alert').filter({ hasText:/Your account has changed/ }).first().waitFor({ timeout:5000 });
    assert.equal(requests[0].expectedUserId, user.id);
    assert.ok(await submit.isEnabled());
    assert.equal(await pendingPack(page), null);
    assert.equal(await page.locator('header a[aria-label*="100"]').count(), 0);

    await page.reload();
    await submit.waitFor({ timeout:5000 });
    const draft = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), studioDraftKey(user.id));
    assert.equal(draft.ownerUserId, user.id);
    assert.equal(draft.userPrompt, 'Original cat');
    assert.equal(draft.lookHistory, undefined);
    assert.equal(draft.activeLookId, undefined);
    assert.equal(await pendingPack(page), null);
    assert.equal(requests.length, 1);
  });
}

test('studio uses runtime prices and asks again before charging a changed look or pack price', async suite => {
  const looks = [], packs = [];
  const page = await browserFixture(suite, (route, pack) => {
    packs.push(route.request().postDataJSON());
    if (packs.length === 1) return route.fulfill({ status:409, json:{
      code:'CREDIT_COST_CHANGED', creditCost:11, baseCreditCost:11, rebateAmount:0,
    } });
    return route.fulfill({ status:201, json:packReceipt(pack, 89) });
  });
  await page.route('**/api/credits?summary=1', route => route.fulfill({ json:{
    balance:100, lookExploreCost:7, gridCosts:{ '3x3':13, '4x4':21 },
  } }));
  await page.route('**/api/characters/explore', route => {
    looks.push(route.request().postDataJSON().expectedCreditCost);
    return route.fulfill({ status:409, json:{ code:'CREDIT_COST_CHANGED', creditCost:9 } });
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A cat in a scarf');
  await page.getByTestId('step1-next-btn').click();
  const preview = page.getByTestId('generate-look-btn');
  const alert = page.getByRole('alert').filter({ hasText:'No credits were charged' });
  assert.match(await preview.innerText(), /7 Credits/);
  await preview.click();
  await alert.waitFor({ timeout:5000 });
  assert.match(await preview.innerText(), /9 Credits/);
  assert.deepEqual(looks, [7]);
  await page.getByTestId('stepper-step-3').click();
  const generate = page.getByTestId('generate-pack-btn');
  assert.match(await generate.innerText(), /13 Credits/);
  await page.getByRole('button', { name:/4 × 4/ }).click();
  assert.match(await generate.innerText(), /21 Credits/);
  await page.getByRole('button', { name:/3 × 3/ }).click();
  await generate.click();
  await alert.waitFor({ timeout:5000 });
  assert.match(await generate.innerText(), /11 Credits/);
  assert.deepEqual(packs.map(request => request.expectedCreditCost), [13]);
  assert.equal(await pendingPack(page), null);
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.deepEqual(packs.map(request => request.expectedCreditCost), [13, 11]);
  assert.notEqual(packs[0].clientRequestId, packs[1].clientRequestId);
  assert.equal(packs[1].userPrompt, 'A cat in a scarf');
});

test('studio re-quotes a restored draft, keeping an eligible rebate and dropping one spent elsewhere', async suite => {
  const requests = [];
  const rebateLookId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeee1';
  const page = await browserFixture(suite, (route, pack) => {
    requests.push(route.request().postDataJSON());
    const rebateAmount = requests.length === 1 ? 2 : 0;
    if (requests.length <= 2) return route.fulfill({ status:409, json:{
      code:'CREDIT_COST_CHANGED', baseCreditCost:14, rebateAmount, creditCost:14 - rebateAmount,
    } });
    return route.fulfill({ status:201, json:packReceipt(pack, 86) });
  });
  await page.setViewportSize({ width:320, height:640 });
  await page.addInitScript(draft => sessionStorage.setItem('stickerjam_studio_draft_v1', JSON.stringify(draft)), {
    ownerUserId:user.id, userPrompt:'Restored cat', workflowStep:3, rebateLookId:rebateLookId.toUpperCase(), rebateAmount:2,
  });
  await page.goto(new URL('/en/studio',origin).href);
  const generate = page.getByTestId('generate-pack-btn');
  assert.match(await generate.innerText(), /8 Credits/);
  for (const [postCount, cost] of [[1, 12], [2, 14]]) {
    await generate.click();
    await generate.filter({ hasText:`(${cost} Credits)` }).waitFor({ timeout:5000 });
    const grid = page.getByRole('button', { name:`3 × 3 (9 pcs) ${cost} credits`, exact:true });
    assert.equal(await grid.getAttribute('aria-description'), postCount === 1 ? '-2 cr rebate' : null);
    const alert = page.getByRole('alert').filter({ hasText:'No credits were charged' });
    await alert.waitFor({ timeout:5000 });
    assert.equal(await alert.evaluate(element => element === document.activeElement), true);
    assert.equal(requests.length, postCount);
    assert.equal(await pendingPack(page), null);
  }
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.deepEqual(requests.map(body => [body.expectedCreditCost, body.rebateLookId]), [
    [8, rebateLookId], [12, rebateLookId], [14, undefined],
  ]);
});

test('studio checks malformed pack receipts by the original ID before updating credits or reporting a refund', async suite => {
  const variants = [
    () => ({ contentType:'text/html', body:'Gateway unavailable' }),
    () => ({ json:{ remainingBalance:95 } }),
    receipt => ({ json:{ ...receipt, packId:id } }),
    receipt => ({ status:409, json:{ ...receipt, pack:{ ...receipt.pack, id } } }),
    receipt => ({ json:{ ...receipt, pack:{ ...receipt.pack, gridSize:'4x4' } } }),
    receipt => ({ json:{ ...receipt, status:'COMPLETED' } }),
    receipt => ({ json:{ ...receipt, status:'UNKNOWN', pack:{ ...receipt.pack, status:'UNKNOWN' } } }),
    receipt => ({ json:{ ...receipt, remainingBalance:-10 } }),
    receipt => ({ json:{ ...receipt, remainingBalance:2.5 } }),
  ];
  const requests = [], lookups = [];
  const page = await browserFixture(suite, (route, pack) => {
    const variant = variants[requests.length];
    requests.push(route.request().postDataJSON().clientRequestId);
    const receipt = packReceipt({ ...pack, status:'FAILED', masterImageUrl:null }, 90);
    return route.fulfill(variant ? variant(receipt) : { status:422, json:receipt });
  });
  await page.route('**/api/packs/*', route => {
    lookups.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status:404, json:{} });
  });
  await page.goto(new URL('/en/studio', origin).href);
  const balance = page.getByTestId('studio-credit-balance');
  await balance.getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A curious orange cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const generate = page.getByTestId('generate-pack-btn');
  const refunded = page.getByText('Generation Failed (Credits Auto-Refunded)');
  for (const [index] of variants.entries()) {
    await Promise.all([page.waitForResponse('**/api/packs/*', { timeout:5000 }), generate.click()]);
    await generate.waitFor();
    assert.equal(await refunded.count(), 0, `invalid receipt ${index}`);
    assert.equal(await balance.innerText(), 'Credits: 100');
    assert.equal((await pendingPack(page))?.clientRequestId, requests[0]);
  }
  const original = await derivePackIdFromRequest(user.id, requests[0]);
  assert.deepEqual([...new Set(lookups)], [`/api/packs/${original}`]);
  await generate.click();
  await refunded.waitFor();
  await balance.getByText('Credits: 90', { exact:true }).waitFor();
  assert.equal(await pendingPack(page), null);
  assert.deepEqual(requests, Array(variants.length + 1).fill(requests[0]));
});

test('studio ignores mismatched grids and unknown statuses during both recovery and polling', async suite => {
  let original, posts = 0, reads = 0;
  const page = await browserFixture(suite, (route, pack) => {
    posts++;
    original = pack.id;
    return route.abort('connectionreset');
  });
  await page.route('**/api/packs/*', route => {
    assert.equal(new URL(route.request().url()).pathname, `/api/packs/${original}`);
    reads++;
    const pack = { id:original, gridSize:'3x3', status:'FAILED', masterImageUrl:null, errorMessage:null };
    if (reads === 1 || reads === 3) pack.gridSize = '4x4';
    if (reads === 2 || reads === 4) pack.status = 'UNKNOWN';
    return route.fulfill({ json:{ pack } });
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('Sleeping cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByText(/Connection lost/).waitFor({ timeout:6000 });
  assert.equal(reads, 2);
  assert.equal((await pendingPack(page))?.packId, original);
  await page.reload();
  await page.getByText('Checking your request. No need to submit again.').waitFor();
  await page.getByText('Generation Failed (Credits Auto-Refunded)').waitFor();
  assert.equal(reads, 5);
  assert.equal(posts, 1);
  assert.equal(await pendingPack(page), null);
});

test('studio releases stalled pack submissions and lookups without losing the original request', async suite => {
  const release = Promise.withResolvers();
  const requests = [], lookups = [];
  const page = await browserFixture(suite, async (route, pack) => {
    requests.push(pack.id);
    await release.promise;
    return route.fulfill({ status:503, json:{} });
  });
  await page.route('**/api/packs/*', async route => {
    lookups.push(new URL(route.request().url()).pathname);
    if (lookups.length < 4) {
      await release.promise;
      return route.fulfill({ status:503, json:{} });
    }
    return route.fulfill({ json:{ pack:{ id:requests[0], status:'FAILED', gridSize:'3x3' } } });
  });
  await installDeadlineClock(page);
  const nextLookup = () => page.waitForRequest('**/api/packs/*', { timeout:5000 });
  try {
    await page.goto(new URL('/en/studio', origin).href);
    await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
    await page.locator('#studio-prompt').fill('Fox with glasses');
    await page.getByTestId('step1-skip-to-pack-btn').click();
    const generate = page.getByTestId('generate-pack-btn');
    await Promise.all([page.waitForRequest('**/api/packs'), generate.click()]);
    await page.clock.fastForward(300_000);
    assert.equal(lookups.length, 0, 'let the server finish its five-minute generation window');
    await Promise.all([nextLookup(), page.clock.fastForward(61_000)]);
    await Promise.all([nextLookup(), page.clock.fastForward(21_000)]);
    await page.clock.fastForward(21_000);
    await page.getByRole('alert').filter({ hasText:'Connection lost' }).waitFor({ timeout:5000 });
    assert.equal(await generate.isEnabled(), true);
    assert.equal((await pendingPack(page))?.packId, requests[0]);
    const refunded = page.getByText('Generation Failed (Credits Auto-Refunded)');
    assert.equal(await refunded.count(), 0);
    await Promise.all([nextLookup(), page.reload()]);
    await page.getByText('Checking your request. No need to submit again.').waitFor();
    await page.clock.fastForward(21_000);
    await refunded.waitFor({ timeout:5000 });
    assert.equal(await pendingPack(page), null);
    assert.equal(requests.length, 1);
    assert.deepEqual(lookups, Array(4).fill(`/api/packs/${requests[0]}`));
  } finally {
    release.resolve();
  }
});

test('studio keeps one polling deadline as a queued pack starts processing', async suite => {
  let original, posts = 0, settled = false;
  const page = await browserFixture(suite, (route, pack) => {
    posts++;
    original = pack.id;
    return route.fulfill({ status:202, json:packReceipt({ ...pack, masterImageUrl:null, status:'PENDING' }, 90) });
  });
  await page.route('**/api/packs/*', route => {
    assert.equal(new URL(route.request().url()).pathname, `/api/packs/${original}`);
    return route.fulfill({ json:{ pack:{ id:original, gridSize:'3x3', status:settled ? 'FAILED' : 'PROCESSING' } } });
  });
  await page.clock.install();
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('Singing cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByText('Queued, preparing prompt...', { exact:true }).waitFor();
  await page.clock.fastForward(320_000);
  await page.getByText('Generating your HD 1:1 sticker sheet...', { exact:true }).waitFor();
  await page.clock.fastForward(75_000);
  await page.getByText('Generation and credit status are unconfirmed. Check again without resubmitting.').waitFor({ timeout:5000 });
  assert.equal((await pendingPack(page))?.packId, original);
  settled = true;
  await page.getByRole('button', { name:'Retry', exact:true }).click();
  await page.getByText('Generation Failed (Credits Auto-Refunded)').waitFor();
  assert.equal(posts, 1);
  assert.equal(await pendingPack(page), null);
});

test('studio checks an unconfirmed refund across reload and poll timeout without resubmitting', async suite => {
  let posts=0, packId, settled=false;
  const page=await browserFixture(suite,async route=>{
    posts++;
    packId=await derivePackIdFromRequest(user.id,route.request().postDataJSON().clientRequestId);
    return route.fulfill({status:422,json:{packId,status:'FAILED',code:'UPSTREAM_CONTENT_POLICY',refundPending:true}});
  });
  await page.route('**/api/packs/*',route=>{
    assert.equal(new URL(route.request().url()).pathname,`/api/packs/${packId}`);
    if (!settled) return route.fulfill({status:503,json:{error:'fixture outage'}});
    return route.fulfill({json:{pack:{id:packId,status:'FAILED',gridSize:'3x3',masterImageUrl:null,errorMessage:null}}});
  });
  const pending = () => pendingPack(page);
  await page.clock.install();
  await page.goto(new URL('/en/studio',origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100',{exact:true}).waitFor();
  await page.locator('#studio-prompt').fill('cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByRole('button',{name:/Generate HD Pack/}).click();
  const checking=page.getByText('Checking your request. No need to submit again.');
  const refunded=page.getByText('Generation Failed (Credits Auto-Refunded)');
  await checking.waitFor();
  assert.equal((await pending()).packId,packId);
  await page.reload();
  await checking.waitFor();
  await page.clock.fastForward(400_000);
  await page.getByText('Generation and credit status are unconfirmed. Check again without resubmitting.').waitFor();
  assert.equal(await refunded.count(),0);
  assert.equal(await page.getByRole('button',{name:/Generate HD Pack/}).count(),0);
  assert.equal((await pending()).packId,packId);
  settled=true;
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await refunded.waitFor();
  assert.equal(await pending(),null);
  assert.equal(posts,1);
});

async function inspectStory(page, bytes, reds, cornerAlpha) {
  assert.equal(bytes.toString('ascii', 0, 6), 'GIF89a');
  assert.equal(bytes.readUInt16LE(6), 240);
  assert.equal(bytes.readUInt16LE(8), 240);
  const { plays, frames } = await inspectFile(page, bytes, 'image/gif');
  assert.equal(plays, 0);
  const held = frames.filter(frame => frame.ms >= 500);
  assert.equal(held.length, reds.length);
  for (const [index, expected] of reds.entries()) {
    assert.ok(Math.abs(held[index].red - expected) <= 3, `Scene ${index}: expected red ${expected}, got ${held[index].red}`);
  }
  assert.ok(frames.every(frame => frame.cornerAlpha === cornerAlpha), 'the background must stay consistent throughout the transition');
  assert.ok(frames.some(frame => frame.ink > 0), 'ink transition missing');
  assert.equal(frames.some(frame => frame.gold > 0), reds.length === 2, 'only the peel has a gold curl');
  assert.ok(held.at(-1).ms > held[0].ms, 'hold the punchline longer');
}

async function confirmComposition(input) {
  await input.focus();
  // Safari can end composition just before dispatching the confirmation key.
  for (const ime of [{ isComposing:true }, { isComposing:false, keyCode:229 }]) {
    const accepted = await input.evaluate((field, ime) => field.dispatchEvent(new KeyboardEvent('keydown', {
      key:'Enter', code:'Enter', bubbles:true, cancelable:true, ...ime,
    })), ime);
    assert.equal(accepted, true, 'The input method must receive Enter to confirm its candidate');
  }
}

test('studio discards stale or incomplete theme plans without overwriting manual edits', async suite => {
  const page = await browserFixture(suite);
  const delayed = Promise.withResolvers();
  let attempts = 0;
  await page.route('**/api/themes/plan', async route => {
    const attempt = ++attempts;
    const { gridSize } = route.request().postDataJSON();
    const slots = Array.from({ length: gridSize === '4x4' ? 16 : 9 }, (_, index) => ({
      index, pose:'wave', customPose:`Wave ${index}`, caption:`Plan ${attempt}`,
    }));
    if (attempt === 1) await delayed.promise;
    return route.fulfill({ json:{ slots:attempt === 2 ? slots.slice(0, 1) : slots } });
  });
  await page.goto(new URL('/en/studio?theme=custom', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('An orange cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const idea = page.locator('#custom-theme-idea');
  await idea.fill('Curious cat');
  await confirmComposition(idea);
  assert.equal(attempts, 0);
  const plan = page.getByRole('button', { name:'AI Plan 9 Slots', exact:true });
  const caption = page.getByLabel('Caption for #1', { exact:true });
  await Promise.all([page.waitForRequest('**/api/themes/plan'), idea.press('Enter')]);
  await caption.fill('MY EDIT');
  delayed.resolve();
  await plan.waitFor();
  assert.equal(await caption.inputValue(), 'MY EDIT');
  await plan.click();
  await page.getByText('Failed to generate theme plan.', { exact:true }).waitFor();
  assert.equal(await caption.inputValue(), 'MY EDIT');
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key))?.slots[0]?.caption === 'MY EDIT', studioDraftKey(user.id));
  await plan.click();
  await page.getByText(/Planned \d+ custom poses/).waitFor();
  assert.equal(await caption.inputValue(), 'Plan 3');
  assert.equal(attempts, 3);
});

test('studio restores unfinished custom plans without submitting or applying pasted text', async suite => {
  const page = await browserFixture(suite);
  const plans = [];
  await page.route('**/api/themes/plan', route => {
    plans.push(route.request().postDataJSON());
    return route.fulfill({ status:503, json:{} });
  });
  await page.goto(new URL('/en/studio?theme=custom', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('Ada');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const button = name => page.getByRole('button', { name, exact:true });
  const idea = page.locator('#custom-theme-idea');
  const caption = page.getByLabel('Caption for #1', { exact:true });
  const bulk = page.getByRole('textbox', { name:/One slot per line/ });
  const text = 'Waving | Hi\n\nBaking | Ready 🥐';
  await caption.fill('Keep this');
  await idea.fill('Kittens in a kitchen');
  await button('Witty').click();
  await button('Bulk Paste Lines').click();
  await bulk.fill(text);
  await page.reload();
  await idea.waitFor();
  assert.equal(await idea.inputValue(), 'Kittens in a kitchen');
  assert.equal(await button('Witty').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Bulk Paste Lines').getAttribute('aria-expanded'), 'true');
  assert.equal(await bulk.inputValue(), text);
  assert.equal(await caption.inputValue(), 'Keep this');
  await button('Apply to Slots').click();
  await page.reload();
  await idea.waitFor();
  assert.equal(await button('Bulk Paste Lines').getAttribute('aria-expanded'), 'false');
  assert.equal(await bulk.count(), 0);
  assert.equal(await caption.inputValue(), 'Hi');
  assert.equal(plans.length, 0);
  await Promise.all([page.waitForResponse('**/api/themes/plan'), button('AI Plan 9 Slots').click()]);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].idea, 'Kittens in a kitchen');
  assert.equal(plans[0].tone, 'sarcastic');
});

test('studio fits custom planning and bulk actions on narrow screens with enlarged text', async suite => {
  const page = await browserFixture(suite);
  const copy = createCopy(JSON.parse(await readFile(new URL('../src/messages/fr.json', import.meta.url), 'utf8')));
  await page.goto(new URL('/fr/studio?theme=custom', origin).href);
  await page.getByTestId('studio-credit-balance').waitFor();
  await page.locator('#studio-prompt').fill('Un chat en vacances');
  await page.getByTestId('stepper-step-3').press('Enter');
  const stage = page.getByTestId('studio-stage-3');
  await stage.getByRole('button', { name:/4 × 4/ }).press('Enter');
  await stage.locator('select').selectOption('none');
  const idea = stage.locator('#custom-theme-idea');
  const bulk = stage.getByRole('button', { name:copy('Bulk Paste Lines') });
  const lines = stage.locator('#bulk-paste-lines');
  await idea.fill('Une journée à la plage');
  await bulk.press('Enter');
  await lines.fill('Nager\nSauter');
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  for (const width of [640, 320]) {
    await page.setViewportSize({ width, height:680 });
    assert.ok(await idea.evaluate(input => {
      const panel = input.parentElement.parentElement.parentElement;
      const fits = el => el.scrollWidth <= el.clientWidth + 1;
      const usable = field => {
        const style = getComputedStyle(field);
        return field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) >= 100;
      };
      return fits(document.documentElement) && fits(panel) &&
        usable(input) && usable(panel.querySelector('textarea')) &&
        [...panel.querySelectorAll('button')].every(fits) &&
        [...panel.querySelectorAll('svg')].every(icon => icon.getBoundingClientRect().width >= 10);
    }), `planner at ${width}px`);
  }
  await stage.getByRole('button', { name:copy('Cancel'), exact:true }).click();
  await bulk.press('Enter');
  assert.equal(await lines.inputValue(), 'Nager\nSauter');
  await stage.getByRole('button', { name:copy('Apply to Slots'), exact:true }).click();
  assert.equal(await bulk.getAttribute('aria-expanded'), 'false');
  assert.equal(await idea.inputValue(), 'Une journée à la plage');
  assert.equal(await stage.getByLabel(copy('Slot {value0} action pose', { value0:2 }), { exact:true }).inputValue(), 'Sauter');
});

test('studio batch tools only replace the visible grid and preserve hidden draft slots', async suite => {
  const page = await browserFixture(suite);
  const grids = [];
  await page.route('**/api/themes/plan', route => {
    const { gridSize } = route.request().postDataJSON();
    grids.push(gridSize);
    const slots = Array.from({ length:gridSize === '3x3' ? 9 : 16 }, (_, index) => ({
      index, pose:'wave', customPose:`Wave ${index}`, caption:`Plan ${index + 1}`,
    }));
    return route.fulfill({ json:{ slots } });
  });
  await page.goto(new URL('/en/studio?theme=custom', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('An orange cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const button = name => page.getByRole('button', { name, exact:true });
  const caption = number => page.getByLabel(`Caption for #${number}`, { exact:true });
  await button(/4 × 4/).click();
  await caption(16).fill('KEEP ME');
  await button(/3 × 3/).click();
  await page.locator('#custom-theme-idea').fill('Cat at work');
  await button('AI Plan 9 Slots').click();
  await page.getByText(/Planned \d+ custom poses/).waitFor();
  assert.deepEqual(grids, ['3x3']);
  assert.equal(await caption(9).inputValue(), 'Plan 9');
  await button('Bulk Paste Lines').click();
  await page.locator('textarea[rows="5"]').fill('Smile | Hello');
  await button('Apply to Slots').click();
  assert.equal(await caption(1).inputValue(), 'Hello');
  await button(/Auto-Fill Blanks/).click();
  assert.ok(await caption(9).inputValue());
  await button(/4 × 4/).click();
  assert.equal(await caption(10).inputValue(), '');
  assert.equal(await caption(16).inputValue(), 'KEEP ME');
  await button(/3 × 3/).click();
  await button('Mix & Match').click();
  await button('Reset Defaults').click();
  await button('Clear All').click();
  assert.equal(await caption(1).inputValue(), '');
  await button(/4 × 4/).click();
  assert.equal(await caption(16).inputValue(), 'KEEP ME');
  await button('AI Plan 16 Slots').click();
  await page.getByText(/Planned 16 custom poses/).waitFor();
  assert.deepEqual(grids, ['3x3', '4x4']);
  assert.equal(await caption(16).inputValue(), 'Plan 16');
});

test('studio fits the theme controls and full wordless previews at 320px with enlarged text', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL('/de/studio?theme=daily-essentials', origin).href);
  await page.getByTestId('studio-credit-balance').waitFor();
  await page.locator('#studio-prompt').fill('A sleepy tabby');
  await page.getByTestId('stepper-step-3').press('Enter');
  const stage = page.getByTestId('studio-stage-3');
  await stage.locator('select').selectOption('none');
  await stage.getByRole('button', { name:/4 × 4/ }).press('Space');
  const toggle = stage.getByTestId('toggle-slot-editor-btn');
  await toggle.press('Enter');
  const action = 'Tap a bongo drum with both paws';
  await stage.locator('textarea').first().fill(action);
  await toggle.press('Enter');
  await page.setViewportSize({ width:320, height:640 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await stage.getByText(action, { exact:true }).waitFor();
  assert.ok(await toggle.evaluate(button => {
    const card = button.closest('section');
    const previews = button.parentElement.nextElementSibling.children;
    const fits = el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
    return document.documentElement.scrollWidth === document.documentElement.clientWidth &&
      fits(card) && fits(button.parentElement) && fits(button) &&
      [...card.querySelectorAll('button svg')].every(icon => icon.getBoundingClientRect().width >= 10) &&
      previews.length === 16 && [...previews].every(item => fits(item) && fits(item.lastElementChild));
  }));
  await toggle.press('Space');
  assert.equal(await stage.locator('textarea').first().inputValue(), action);
});

test('studio keeps slot actions, captions and preview backgrounds usable with enlarged text', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL('/en/studio?theme=daily-essentials', origin).href);
  await page.getByTestId('studio-credit-balance').waitFor();
  await page.locator('#studio-prompt').fill('A playful kitten');
  await page.getByTestId('stepper-step-3').press('Enter');
  const stage = page.getByTestId('studio-stage-3');
  const large = stage.getByRole('button', { name:/4 × 4/ });
  await large.press('Space');
  await stage.getByTestId('toggle-slot-editor-btn').press('Enter');
  await page.setViewportSize({ width:320, height:640 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const light = stage.getByRole('button', { name:'Light', exact:true });
  const dark = stage.getByRole('button', { name:'Dark', exact:true });
  assert.equal(await light.getAttribute('aria-pressed'), 'true');
  await dark.press('Space');
  assert.equal(await dark.getAttribute('aria-pressed'), 'true');
  assert.equal(await light.getAttribute('aria-pressed'), 'false');

  const first = stage.getByLabel('Slot 1 action pose', { exact:true });
  const last = stage.getByLabel('Caption for #16', { exact:true });
  const original = await first.inputValue();
  const long = '👩‍🎨'.repeat(24);
  await first.fill('Catch the moon');
  await last.fill(long);
  await stage.getByRole('button', { name:/3 × 3/ }).press('Enter');
  assert.equal(await last.count(), 0);
  await large.press('Enter');
  assert.equal(await last.inputValue(), long);
  const caption = stage.getByTestId('slot-preview-caption-15').locator('span');
  assert.equal(await caption.textContent(), long);
  assert.ok(await caption.evaluate(el => {
    const preview = el.closest('[data-testid="slot-preview-15"]');
    const rect = el.getBoundingClientRect();
    const box = preview.getBoundingClientRect();
    return box.width >= 120 && rect.left >= box.left && rect.right <= box.right &&
      rect.bottom <= box.bottom && rect.top >= preview.querySelector('img').getBoundingClientRect().bottom &&
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1;
  }));
  const reset = stage.getByRole('button', { name:'Reset slot 1', exact:true });
  const center = await reset.evaluate(button => {
    button.scrollIntoView({ block:'center', behavior:'instant' });
    const box = button.getBoundingClientRect();
    return { x:box.x + box.width / 2, y:box.y + box.height / 2 };
  });
  await page.mouse.click(center.x, center.y);
  await reset.waitFor({ state:'hidden' });
  assert.equal(await first.inputValue(), original);
  assert.equal(await last.inputValue(), long);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth), true);
});

test('studio keeps edits when collapsing the editor or reselecting a theme and allows an explicit reset', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:390, height:844 });
  await page.goto(new URL('/en/studio?theme=daily-essentials', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A sleepy tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const toggle = page.getByTestId('toggle-slot-editor-btn');
  await toggle.click();
  const caption = page.getByLabel('Caption for #1', { exact:true });
  const preset = page.getByRole('button', { name:'Daily Essentials', exact:true });
  const original = await caption.inputValue();
  await caption.fill('Keep me');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await caption.count(), 0);
  await page.getByText(/^#1\s*Keep me$/).waitFor();
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await caption.inputValue(), 'Keep me');
  await preset.click();
  assert.equal(await caption.inputValue(), 'Keep me');
  await page.getByRole('button', { name:'Reset Defaults', exact:true }).click();
  assert.equal(await caption.inputValue(), original);
  const custom = page.getByRole('button', { name:/Custom$/ });
  await custom.click();
  const pose = page.getByLabel('Slot 1 action pose', { exact:true });
  await pose.fill('Balancing a cup of coffee');
  await caption.fill('Stay awake');
  await custom.click();
  assert.equal(await pose.inputValue(), 'Balancing a cup of coffee');
  assert.equal(await caption.inputValue(), 'Stay awake');
  await preset.click();
  assert.equal(await caption.inputValue(), original);
});

for (const remix of [false, true]) {
  test(`studio resumes edits on reload but reapplies a fresh ${remix ? 'Remix' : 'preset'} link`, async suite => {
    const page = await browserFixture(suite);
    const link = new URL('/en/studio?style=pixel-retro&theme=daily-essentials', origin);
    if (remix) link.searchParams.set('remix', '1');
    const selectedStyle = name => page.getByRole('button', { name }).getByText('Selected', { exact:true });
    const custom = page.getByRole('button', { name:/Custom$/ });
    const daily = page.getByRole('button', { name:'Daily Essentials', exact:true });
    const firstStep = page.getByTestId('stepper-step-1');
    const skip = page.getByTestId('step1-skip-to-pack-btn');
    const action = page.getByLabel('Slot 1 action pose', { exact:true });
    const caption = page.getByLabel('Caption for #1', { exact:true });
    await page.goto(link.href);
    if (remix) {
      await page.getByTestId('studio-stage-3').waitFor();
      await firstStep.click();
    }
    await selectedStyle(/Retro Pixel Art/).waitFor();
    await page.locator('#studio-prompt').fill('An adventurous cat');
    await page.getByRole('button', { name:/Flat Vector Sticker/ }).click();
    await skip.click();
    assert.equal(await daily.getAttribute('aria-pressed'), 'true');
    await custom.click();
    await action.fill('Fly a kite');
    await caption.fill('Higher!');
    await page.waitForFunction(key => {
      const draft = JSON.parse(sessionStorage.getItem(key));
      return draft?.themeId === 'custom' && draft.styleId === 'flat-vector' && draft.slots[0].caption === 'Higher!';
    }, studioDraftKey(user.id));
    await page.reload();
    await page.getByTestId('studio-stage-3').waitFor();
    assert.equal(await custom.getAttribute('aria-pressed'), 'true');
    assert.equal(await action.inputValue(), 'Fly a kite');
    assert.equal(await caption.inputValue(), 'Higher!');
    await firstStep.click();
    await selectedStyle(/Flat Vector Sticker/).waitFor({ timeout:5000 });
    await page.reload();
    await selectedStyle(/Flat Vector Sticker/).waitFor({ timeout:5000 });
    await page.goto(new URL('/en/privacy', origin).href);
    // Finish the signed-in visit before navigating away. WebKit can report a session fetch started during unload as a page error.
    await page.getByRole('heading', { name:'Privacy Policy', level:1 }).waitFor();
    await page.getByRole('link', { name:`Credits: 100 · ${user.name}`, exact:true }).waitFor();
    await page.goto(link.href);
    if (remix) {
      await page.getByTestId('studio-stage-3').waitFor();
      await firstStep.click();
    }
    await selectedStyle(/Retro Pixel Art/).waitFor({ timeout:5000 });
    await skip.click();
    assert.equal(await daily.getAttribute('aria-pressed'), 'true');
    if (!await caption.count()) await page.getByTestId('toggle-slot-editor-btn').click();
    assert.equal(await caption.inputValue(), 'Morning!');
  });
}

for (const remix of [false, true]) {
  test(`a used ${remix ? 'Remix' : 'preset'} link cannot overwrite another author's draft on sign-out`, async suite => {
    const page = await browserFixture(suite);
    let signedIn = true;
    await page.route('**/api/auth/get-session*', route => route.fulfill({
      json:signedIn ? { user, session:{ userId:user.id } } : null,
    }));
    await page.route('**/api/auth/sign-out', route => {
      signedIn = false;
      return route.fulfill({ json:{ success:true } });
    });
    const link = new URL('/studio?style=pixel-retro&theme=daily-essentials', origin);
    if (remix) link.searchParams.set('remix', '1');
    await page.goto(link.href);
    await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
    await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key))?.entryId, studioDraftKey(user.id));
    await page.evaluate(key => sessionStorage.setItem(key, JSON.stringify({
      userPrompt:'Guest owl', styleId:'flat-vector', themeId:'family-check-in', gridSize:'3x3',
      workflowStep:3, captionMode:'en', editedIndices:[0], slots:[{ index:0, pose:'wave', caption:'Stay up late' }],
    })), studioDraftKey(null));
    await page.getByRole('button', { name:'Sign Out', exact:true }).click();
    await page.locator('header a[href$="/auth"]').waitFor();

    for (const step of ['sign-out', 'reload']) {
      if (step === 'reload') await page.reload();
      await page.getByTestId('studio-stage-3').waitFor();
      const family = page.getByRole('button', { name:'Family Check-ins', exact:true });
      assert.equal(await family.getAttribute('aria-pressed'), 'true', step);
      assert.equal(await page.getByLabel('Caption for #1', { exact:true }).inputValue(), 'Stay up late');
      assert.equal(await page.getByText(/Kept your character/).count(), 0);
    }
    await page.getByTestId('stepper-step-1').click();
    assert.equal(await page.locator('#studio-prompt').inputValue(), 'Guest owl');
    await page.getByRole('button', { name:/Flat Vector Sticker/ }).getByText('Selected', { exact:true }).waitFor();
  });
}

test('Studio repairs partial draft slots without moving edits or filling deliberate blanks', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({status:201, json:packReceipt({...pack, slotsConfig:body.slots}, 90)});
  });
  const key = studioDraftKey(user.id);
  const slots = [
    {index:4, pose:'wave', caption:'First'},
    {pose:'jump', caption:'Custom second caption'},
    {index:2, pose:'wave'},
    {index:3, pose:23, customPose:30, caption:''},
    {index:4, caption:'Fifth', customPose:'Dance'},
    null,
  ];
  slots[15] = {caption:'Last', customPose:'Catch a star'};
  const draft = {
    ownerUserId:user.id, userPrompt:'Kitten', themeId:'daily-essentials', styleId:'flat-vector',
    slots, gridSize:'3x3', captionMode:'en', editedIndices:[0,1,3,3,15,-1,16,'2',2.5], workflowStep:3,
  };
  await page.addInitScript(({key,draft}) => {
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(draft));
  }, {key,draft});
  await page.goto(new URL('/en/studio',origin).href);
  const caption = number => page.getByLabel(`Caption for #${number}`, {exact:true});
  await page.getByTestId('studio-stage-3').waitFor({timeout:5000});
  assert.equal(await caption(1).inputValue(), 'First');
  assert.equal(await caption(2).inputValue(), 'Custom second caption');
  assert.equal(await caption(3).inputValue(), 'Thanks!');
  assert.equal(await caption(4).inputValue(), '');
  await caption(1).fill('Edited first');
  assert.equal(await caption(5).inputValue(), 'Fifth');
  const restored = await page.evaluate(key => {
    window.dispatchEvent(new Event('pagehide'));
    return JSON.parse(sessionStorage.getItem(key));
  }, key);
  assert.deepEqual(restored.editedIndices, [0,1,3,15]);
  assert.deepEqual(restored.slots.map(slot => slot.index), Array.from({length:16}, (_, i) => i));
  assert.equal(restored.slots[15].caption, 'Last');
  await page.reload();
  assert.equal(await caption(1).inputValue(), 'Edited first');
  await page.getByLabel('Sticker Captions', {exact:true}).selectOption('ja');
  assert.equal(await caption(4).inputValue(), '');
  assert.equal(await caption(5).inputValue(), 'Fifth');
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].slots.map(slot => slot.index), [0,1,2,3,4,5,6,7,8]);
  assert.equal(requests[0].slots[4].customPose, 'Dance');
  assert.ok(requests[0].slots.every(slot => typeof slot.pose === 'string' && typeof slot.caption === 'string'));
});

test('studio restores authored captions and language after No Text without submitting hidden text', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({ status:201, json:packReceipt({ ...pack, slotsConfig:body.slots }, 90) });
  });
  await page.setViewportSize({ width:390, height:844 });
  await page.goto(new URL('/en/studio?theme=daily-essentials', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('toggle-slot-editor-btn').click();
  const language = page.getByLabel('Sticker Captions', { exact:true });
  const noText = page.getByRole('button', { name:'No Text', exact:true });
  const caption = page.getByLabel('Caption for #1', { exact:true });
  const other = page.getByLabel('Caption for #2', { exact:true });
  const original = await other.inputValue();
  await language.selectOption('ja');
  const translated = await other.inputValue();
  assert.notEqual(translated, original);
  await caption.fill('手書きテスト 🍊');
  const blank = page.getByLabel('Caption for #3', { exact:true });
  assert.ok(await blank.inputValue());
  await blank.fill('');
  await noText.click();
  assert.equal(await caption.count(), 0);
  await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key))?.captionMode === 'none', studioDraftKey(user.id));
  await page.reload();
  await noText.waitFor();
  assert.equal(await language.inputValue(), 'none');
  await noText.click();
  assert.equal(await language.inputValue(), 'ja');
  assert.equal(await caption.inputValue(), '手書きテスト 🍊');
  assert.equal(await other.inputValue(), translated);
  assert.equal(await blank.inputValue(), '');
  await language.selectOption('none');
  await language.selectOption('en');
  assert.equal(await caption.inputValue(), '手書きテスト 🍊');
  assert.equal(await other.inputValue(), original);
  assert.equal(await blank.inputValue(), '');
  await language.selectOption('none');
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].captionMode, 'none');
  assert.ok(requests[0].slots.every(slot => slot.caption === ''));
  assert.doesNotMatch(JSON.stringify(requests[0]), /手書きテスト/);
});

test('studio refreshes the number of empty custom slots without interrupting edits', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({status:201, json:packReceipt({...pack, themeId:'custom'}, 90)});
  });
  await page.goto(new URL('/en/studio?theme=custom', origin).href);
  await page.locator('#studio-prompt').fill('A tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const generate = page.getByTestId('generate-pack-btn');
  const warning = page.getByRole('alert').filter({hasText:'Your custom theme still has'});
  const pose = page.getByLabel('Slot 1 action pose', {exact:true});
  await generate.click();
  await warning.waitFor();
  assert.match(await warning.innerText(), /9 empty slot/);
  assert.ok(await warning.evaluate(el => el === document.activeElement));
  await pose.fill('Waving');
  assert.match(await warning.innerText(), /8 empty slot/);
  assert.ok(await pose.evaluate(el => el === document.activeElement));
  await page.getByTestId('stepper-step-1').press('Enter');
  await page.locator('#studio-prompt').waitFor();
  assert.equal(await warning.count(), 0);
  await page.getByTestId('stepper-step-3').press('Enter');
  await generate.press('Enter');
  await warning.waitFor();
  assert.match(await warning.innerText(), /8 empty slot/);
  assert.ok(await warning.evaluate(el => el === document.activeElement));
  await page.getByRole('button', {name:'Auto-Fill Blanks (8)', exact:true}).click();
  assert.equal(await warning.count(), 0);
  assert.equal(await pose.inputValue(), 'Waving');
  assert.equal(requests.length, 0);
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].themeId, 'custom');
  assert.equal(requests[0].slots.length, 9);
});

test('studio preserves custom text through wordless action edits but respects explicit clearing', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByRole('button', { name:/Custom$/ }).click();
  const language = page.getByLabel('Sticker Captions', { exact:true });
  const caption = page.getByLabel('Caption for #1', { exact:true });
  const pose = page.getByLabel('Slot 1 action pose', { exact:true });
  await pose.fill('A jumping cat');
  await caption.fill('Keep this');
  const captionOnly = page.getByLabel('Caption for #2', { exact:true });
  await captionOnly.fill('Keep this too');
  await language.selectOption('none');
  await pose.fill('A sleeping cat');
  await page.getByRole('button', { name:'Auto-Fill Blanks (8)', exact:true }).click();
  await language.selectOption('fr');
  assert.equal(await pose.inputValue(), 'A sleeping cat');
  assert.equal(await caption.inputValue(), 'Keep this');
  assert.equal(await captionOnly.inputValue(), 'Keep this too');
  assert.ok(await page.getByLabel('Slot 2 action pose', { exact:true }).inputValue());
  await language.selectOption('none');
  await page.getByRole('button', { name:'Clear All', exact:true }).click();
  await language.selectOption('fr');
  assert.equal(await caption.inputValue(), '');
  assert.equal(await pose.inputValue(), '');
});

test('studio action library can scroll to a search result with enlarged text', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').waitFor();
  await page.locator('#studio-prompt').fill('A sleepy cat');
  await page.getByTestId('stepper-step-3').press('Enter');
  await page.getByTestId('toggle-slot-editor-btn').press('Enter');
  await page.setViewportSize({ width:320, height:640 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const opener = page.getByRole('button', { name:'Pick library action for slot 1', exact:true });
  await opener.click();
  const library = page.getByRole('dialog');
  const search = library.getByRole('searchbox');
  assert.ok(await search.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el === document.activeElement && el.contains(document.elementFromPoint(
      box.x + box.width / 2, box.y + box.height / 2
    ));
  }));
  const all = library.getByRole('button', { name:/^All \(\d+\)$/ });
  assert.equal(await all.getAttribute('aria-pressed'), 'true');
  await page.keyboard.insertText('记得带伞');
  const result = library.getByRole('button', { name:/Umbrella!/ });
  await result.waitFor({ state:'attached' });

  // A locator click would scroll even an overflow-hidden panel on the user's behalf.
  const card = await library.locator('.sticker-card').boundingBox();
  await page.mouse.move(card.x + card.width / 2, card.y + 64);
  await page.mouse.wheel(0, Math.ceil(card.height * 2));
  await page.waitForFunction(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }, await result.elementHandle(), { timeout:5000 });
  const box = await result.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await library.waitFor({ state:'detached' });
  assert.match(await page.getByTestId('slot-preview-0').innerText(), /☔/);
  assert.ok(await opener.evaluate(el => el === document.activeElement));
});

test('studio keeps the action library search when the credit balance arrives late', async suite => {
  const page = await browserFixture(suite);
  const balance = Promise.withResolvers();
  await page.route('**/api/credits*', async route => {
    await balance.promise;
    return route.fulfill({ json:{ balance:88 } });
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.locator('#studio-prompt').fill('An expressive tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('toggle-slot-editor-btn').click();
  const open = page.getByRole('button', { name:'Pick library action for slot 1', exact:true });
  const library = page.getByRole('dialog');
  const search = library.getByRole('searchbox');
  const umbrella = library.getByRole('button', { name:/Umbrella!/ });
  const caption = page.getByLabel('Caption for #1', { exact:true });
  await caption.fill('Custom caption');
  await open.click();
  await library.getByRole('checkbox', { name:'Also update caption' }).uncheck();
  await search.fill('记得带伞');
  await umbrella.waitFor();
  await umbrella.focus();
  balance.resolve();
  await page.getByTestId('studio-credit-balance').getByText('Credits: 88', { exact:true }).waitFor();
  assert.equal(await search.inputValue(), '记得带伞');
  assert.ok(await umbrella.evaluate(node => node === document.activeElement));
  await umbrella.click();
  assert.match(await page.getByTestId('slot-preview-0').innerText(), /☔/);
  assert.equal(await caption.inputValue(), 'Custom caption');
  await open.click();
  assert.equal(await search.inputValue(), '');
  assert.equal(await library.getByRole('checkbox', { name:'Also update caption' }).isChecked(), true);
});

test('studio: open a family theme, filter care packs and mix a wordless reaction with a library pose', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({ status: 201, json: packReceipt({ ...pack, themeId: body.themeId, slotsConfig: body.slots }, 90) });
  });
  await page.goto(new URL('/en/studio?theme=family-check-in', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact: true }).waitFor();
  await page.locator('#studio-prompt').fill('An expressive tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Care & Support').click();
  assert.equal(await button('Care & Support').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Family Check-ins').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Reaction Faces').count(), 0);
  await page.getByTestId('toggle-slot-editor-btn').click();
  assert.equal(await page.getByTestId('slot-preview-caption-3').innerText(), 'Home safe!');
  await page.getByLabel('Sticker Captions').selectOption('zh');
  assert.equal(await page.getByTestId('slot-preview-caption-3').innerText(), '平安到家');
  await button('Comfort & Cheer').click();
  assert.equal(await page.getByTestId('slot-preview-caption-3').innerText(), '你说我听');
  await button('Daily & Meme').click();
  await button('Reaction Faces').click();
  await page.getByLabel('Sticker Captions').selectOption('none');
  assert.equal(await page.getByTestId('slot-preview-caption-3').count(), 0);
  assert.match(await page.getByTestId('slot-preview-3').innerText(), /😤/);
  await button('Pick library action for slot 1').click();
  const library = page.getByRole('dialog');
  await library.getByRole('searchbox').fill('记得带伞');
  await library.getByRole('button', { name: /Umbrella!/ }).click();
  assert.match(await page.getByTestId('slot-preview-0').innerText(), /☔/);
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].themeId, 'reaction-faces');
  assert.equal(requests[0].slots[0].sourceThemeId, 'family-check-in');
  assert.equal(requests[0].slots[0].sourceSlotIndex, 11);
  assert.ok(requests[0].slots.every(slot => slot.caption === ''));
});

test('studio: switch storyboard sizes, edit a comic, generate once and download all three GIFs', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({ status:201, json:packReceipt({ ...pack, gridSize:body.gridSize, themeId:body.themeId, slotsConfig:body.slots }, 90) });
  }, { distinctCells:true });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A sleepy tabby');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('story-flip').click();
  const board = page.getByTestId('storyboard');
  assert.match(await board.innerText(), /9 stickers \+ 4 GIFs/);
  assert.match(await board.innerText(), /#9 is static only/);
  await page.getByRole('button', { name:/4 × 4/ }).click();
  assert.match(await board.innerText(), /16 stickers \+ 8 GIFs/);
  assert.doesNotMatch(await board.innerText(), /static only/);
  await page.getByTestId('story-comic').click();
  assert.match(await board.innerText(), /16 stickers \+ 5 GIFs/);
  assert.match(await board.innerText(), /#16 is static only/);
  await page.getByRole('button', { name:/3 × 3/ }).click();
  await page.getByLabel('Sticker Captions').selectOption('zh');
  assert.match(await board.innerText(), /再开个会/);
  await page.getByTestId('toggle-slot-editor-btn').click();
  await page.getByLabel('Caption for #2').fill('再改一版');
  await page.getByTestId('story-comic').click();
  assert.match(await board.innerText(), /再改一版/);
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  await page.getByTestId('story-preview').waitFor();
  assert.equal(await page.getByTestId('export-story-comic').getAttribute('aria-pressed'), 'true');
  const zip = await JSZip.loadAsync(await download(page, page.getByTestId('download-stories'), /_comic\.zip$/));
  assert.equal(zip.file(/\.gif$/).length, 3);
  for (const index of [1, 2, 3]) {
    const lastRed = index * 60;
    await inspectStory(page, await zip.file(`comic_0${index}.gif`).async('nodebuffer'), [lastRed - 40, lastRed - 20, lastRed], 255);
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].themeId, 'story-comic');
  assert.equal(requests[0].slots.length, 9);
  assert.equal(requests[0].slots[1].caption, '再改一版');
});

test('story export keeps the selected GIF when starting a download fails', async suite => {
  const page = await browserFixture(suite, undefined, { distinctCells:true });
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await page.setViewportSize({ width:320, height:560 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('export-story-flip').click();
  const selected = page.getByTestId('story-group-3');
  await selected.click();
  const workshop = page.getByTestId('story-workshop');
  const preview = page.getByTestId('story-preview');
  await preview.waitFor();
  const source = await preview.getAttribute('src');
  const bytes = await preview.evaluate(async img => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
  const single = page.getByTestId('download-story');
  const all = page.getByTestId('download-stories');
  const alert = workshop.getByRole('alert').filter({ hasText:'Could not start the download. Please try again.' });

  async function rejectNextDownload(button) {
    // The preview is ready. Fail only the next file URL in this test page.
    await page.evaluate(() => {
      const create = URL.createObjectURL;
      URL.createObjectURL = () => {
        URL.createObjectURL = create;
        throw new DOMException('File URL unavailable in fixture', 'InvalidStateError');
      };
    });
    await button.evaluate(node => node.scrollIntoView({ block:'end' }));
    await button.click();
    await alert.waitFor();
    assert.equal(await workshop.getByRole('alert').count(), 1);
    assert.ok(await alert.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }));
    assert.equal(await selected.getAttribute('aria-pressed'), 'true');
    assert.equal(await preview.getAttribute('src'), source);
    assert.ok(await single.isEnabled() && await all.isEnabled());
  }
  await rejectNextDownload(single);
  await rejectNextDownload(single);
  const gif = await download(page, single, /_flip_04\.gif$/);
  assert.deepEqual(gif, Buffer.from(bytes));
  await alert.waitFor({ state:'detached' });
  await rejectNextDownload(all);
  const zip = await JSZip.loadAsync(await download(page, all, /_flip\.zip$/), { checkCRC32:true });
  assert.equal(zip.file(/\.gif$/).length, 4);
  assert.deepEqual(await zip.file('flip_04.gif').async('nodebuffer'), gif);
  await alert.waitFor({ state:'detached' });
});

test('existing pack: preview matches downloaded GIF and responds to cutouts, order and group changes', async suite => {
  const page = await browserFixture(suite, undefined, { distinctCells:true });
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  const workshop = page.getByTestId('story-workshop');
  await workshop.waitFor();
  assert.equal(await page.getByTestId('story-preview').count(), 0);
  await page.getByTestId('export-story-flip').click();
  assert.match(await workshop.innerText(), /#9 is static only/);
  const preview = page.getByTestId('story-preview');
  const viewed = await preview.evaluate(async img => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
  const first = await download(page, page.getByTestId('download-story'), /_flip_01\.gif$/);
  assert.deepEqual(first, Buffer.from(viewed));
  await inspectStory(page, first, [20, 40], 255);

  const settings = page.getByRole('button', { name:'Cutout settings' });
  await settings.click();
  await page.getByLabel(/Transparent Cutout/).check();
  await settings.click();
  await page.getByTestId('sticker-card-1').getByRole('button', { name:'Move sticker earlier' }).click();
  const reordered = await download(page, page.getByTestId('download-story'));
  await inspectStory(page, reordered, [40, 20], 0);
  await page.getByTestId('story-group-3').click();
  const fourth = await download(page, page.getByTestId('download-story'), /_flip_04\.gif$/);
  await inspectStory(page, fourth, [140, 160], 0);
  const zip = await JSZip.loadAsync(await download(page, page.getByTestId('download-stories'), /_flip\.zip$/));
  assert.equal(zip.file(/\.gif$/).length, 4);
  assert.deepEqual(await zip.file('flip_01.gif').async('nodebuffer'), reordered);
  assert.deepEqual(await zip.file('flip_04.gif').async('nodebuffer'), fourth);
  const pngZip = await JSZip.loadAsync(await download(page, page.getByRole('button', { name:/Download native PNG ZIP/ })));
  assert.equal(pngZip.file(/\.png$/).length, 9);
});

test('stopped story uses the downloaded first frame through grid format changes', async suite => {
  const page = await browserFixture(suite, undefined, { distinctCells:true });
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('export-story-flip').click();
  const preview = page.getByTestId('story-preview');
  const readPreview = () => preview.evaluate(async img => {
    await img.decode();
    return [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())];
  });
  const original = await download(page, page.getByTestId('download-story'));
  const poster = Buffer.from(await readPreview());
  assert.equal((await sharp(poster).metadata()).pages, 1);
  const pixels = bytes => sharp(bytes, { page:0, pages:1 }).ensureAlpha().raw().toBuffer();
  assert.deepEqual(await pixels(poster), await pixels(original));

  await page.getByRole('button', { name:'Play preview' }).click();
  assert.deepEqual(Buffer.from(await readPreview()), original);
  await page.getByRole('button', { name:'Stop preview' }).click();
  assert.deepEqual(Buffer.from(await readPreview()), poster);

  await page.getByRole('button', { name:'Store Pack', exact:true }).click();
  const platform = name => page.locator('aside').getByRole('button', { name });
  await platform(/^LINE Creators Market/).click();
  const waitForGrid = width => page.waitForFunction(w =>
    document.querySelector('[data-sticker-position="0"][draggable="true"] img')?.naturalWidth === w, width);
  await waitForGrid(370);
  const current = await preview.getAttribute('src');
  await platform(/^WeChat Sticker Store/).click();
  await waitForGrid(240);
  assert.equal(await preview.getAttribute('src'), current, 'Grid size changes must not restart the story');
  const wechat = await download(page, page.getByTestId('download-story'));
  assert.deepEqual(await pixels(Buffer.from(await readPreview())), await pixels(wechat));
});

test('story groups and GIF controls fit narrow screens with enlarged text in both directions', async suite => {
  const page = await browserFixture(suite, undefined, { distinctCells:true });
  await page.setViewportSize({ width:320, height:560 });
  const workshop = page.getByTestId('story-workshop');
  for (const locale of ['en', 'ar']) {
    await page.goto(new URL(`/${locale}/packs/view?id=${id}`, origin).href);
    await page.getByTestId('sticker-card-8').waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      document.documentElement.style.fontSize = '150%';
    });
    for (const [mode, last, colors] of [['flip', 3, [140, 160]], ['comic', 2, [140, 160, 180]]]) {
      await page.getByTestId(`export-story-${mode}`).click();
      const group = page.getByTestId(`story-group-${last}`);
      if (mode === 'flip') await group.press('Enter');
      else await group.click();
      assert.equal(await group.getAttribute('aria-pressed'), 'true');
      const preview = page.getByTestId('story-preview');
      await preview.waitFor();
      const { width, height } = await preview.boundingBox();
      assert.ok(width >= 120 && Math.abs(width - height) < 1);
      assert.ok(await workshop.evaluate(root => {
        const box = root.getBoundingClientRect();
        const controls = root.querySelectorAll('button, img');
        return root.scrollWidth <= root.clientWidth + 1 && [...controls].every(node => {
          const r = node.getBoundingClientRect();
          return r.left >= box.left - 1 && r.right <= box.right + 1 && r.width >= 24 && r.height >= 24;
        });
      }), `${locale} ${mode} should fit the card with recognizable frames`);
      const gif = await download(page, page.getByTestId('download-story'));
      await inspectStory(page, gif, colors, 255);
    }
  }
});

test('saved flip pack opens all eight groups on mobile and respects reduced motion', async suite => {
  const page = await browserFixture(suite, undefined, { dims:4, themeId:'story-flip', distinctCells:true });
  await page.setViewportSize({ width:375, height:812 });
  await page.emulateMedia({ reducedMotion:'reduce' });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByRole('button', { name:'Play preview' }).click();
  await page.getByTestId('story-group-7').click();
  await page.getByRole('button', { name:'Stop preview' }).click();
  await page.getByTestId('export-story-comic').click();
  await page.getByTestId('story-preview').waitFor();
  const workshop = page.getByTestId('story-workshop');
  assert.match(await workshop.innerText(), /#16 is static only/);
  assert.equal(await workshop.getByRole('button', { name:/Preview story/ }).count(), 5);
  assert.equal(await workshop.evaluate(node => node.scrollWidth <= node.clientWidth), true);
});

test('studio: dropped POST response recovers completed pack by derived ID without a second POST', async suite => {
  const requests = [];
  let recoveredPack = null;
  const page = await browserFixture(suite, async (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    const derivedId = await derivePackIdFromRequest(user.id, body.clientRequestId);
    recoveredPack = { ...pack, id: derivedId, gridSize: body.gridSize, themeId: body.themeId };
    // Simulate server completing the pack while the HTTP response is lost in transit.
    return route.abort('connectionreset');
  });
  await page.route('**/api/packs/*', async (route) => {
    const url = new URL(route.request().url());
    if (recoveredPack && url.pathname === `/api/packs/${recoveredPack.id}`) {
      return route.fulfill({ json: { pack: recoveredPack } });
    }
    if (recoveredPack && url.pathname === `/api/packs/${recoveredPack.id}/assets`) {
      return route.fulfill({ json: { assets: {}, creditCost: 5 } });
    }
    return route.fallback();
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact: true }).waitFor();
  await page.locator('#studio-prompt').fill('Dropped response cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByRole('button', { name: /Generate HD Pack/ }).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length, 1);
  assert.match(requests[0].clientRequestId, UUID_RE);
});

for (const via of ['submission', 'probe', 'reload']) {
  test('studio requires a matching deletion receipt before replacing a pack request via ' + via, async suite => {
    const ids = [];
    let packId, reloaded = false;
    const removed = () => ({ code:'PACK_DELETED', packId });
    const page = await browserFixture(suite, async (route, pack) => {
      ids.push(route.request().postDataJSON().clientRequestId);
      if (ids.length > 1) return route.fulfill({ status:201, json:packReceipt(pack, 80) });
      packId = pack.id;
      if (via === 'probe') return route.abort('connectionreset');
      const json = via === 'reload' ? { ...removed(), packId:id } : removed();
      return route.fulfill({ status:410, json });
    });
    const lookups = [];
    await page.route('**/api/packs/*', route => {
      lookups.push(new URL(route.request().url()).pathname);
      const json = via === 'reload' && !reloaded ? { ...removed(), refundPending:true } : removed();
      return route.fulfill({ status:410, json });
    });
    await page.goto(new URL('/en/studio', origin).href);
    await page.locator('#studio-prompt').fill('A sticker pack deleted in another tab');
    await page.getByTestId('step1-skip-to-pack-btn').click();
    const generate = page.getByTestId('generate-pack-btn');
    await generate.click();
    if (via === 'reload') {
      await page.getByRole('alert').filter({ hasText:'Sticker pack not found' }).waitFor({ timeout:5000 });
      assert.equal((await pendingPack(page))?.clientRequestId, ids[0]);
      reloaded = true;
      await page.reload();
    }
    await page.getByRole('alert').filter({ hasText:'This sticker pack was deleted. Generating it again will cost credits.' }).waitFor({ timeout:5000 });
    assert.equal(ids.length, 1);
    assert.equal(await pendingPack(page), null);
    assert.deepEqual(lookups, Array(via === 'submission' ? 0 : via === 'probe' ? 1 : 2).fill('/api/packs/' + packId));
    await generate.click();
    await page.getByTestId('generation-complete').waitFor();
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.equal(await pendingPack(page), null);
  });
}

test('studio keeps the pack request through early 404s, a reload and gateway timeouts until a matching retry completes', async suite => {
  const requests = [], lookups = [];
  let packId;
  const page = await browserFixture(suite, async (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    packId = await derivePackIdFromRequest(user.id, body.clientRequestId);
    if (requests.length === 1) return route.abort('connectionreset');
    if (requests.length === 2) return route.fulfill({ status:524, contentType:'text/html', body:'Gateway timeout' });
    if (requests.length === 3) return route.fulfill({ status:408, json:{} });
    if (requests.length === 4) return route.fulfill({ status:429, json:{} });
    return route.fulfill({ json:{ ...packReceipt({ ...pack, id:packId }, 90), deduplicated:true } });
  });
  await page.route('**/api/packs/*', route => {
    lookups.push(new URL(route.request().url()).pathname);
    if (requests.length === 2) return route.fulfill({ json:{ pack:{ id, status:'FAILED', gridSize:'3x3' } } });
    return route.fulfill({ status:404, json:{ error:'Pack not found' } });
  });
  const pending = () => pendingPack(page);
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A slow reference upload');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const generate = page.getByTestId('generate-pack-btn');
  const alert = page.getByRole('alert');
  await generate.click();
  await alert.filter({ hasText:'Connection lost' }).waitFor({ timeout:5000 });
  const original = requests[0].clientRequestId;
  assert.equal((await pending())?.clientRequestId, original);
  await page.reload();
  await alert.filter({ hasText:'Sticker pack not found' }).waitFor({ timeout:5000 });
  assert.equal((await pending())?.clientRequestId, original);
  assert.equal(requests.length, 1);
  for (const [attempt, message] of [[2, 'Generation timed out'], [3, 'Generation timed out'], [4, 'service is busy']]) {
    const before = lookups.length;
    await generate.click();
    await alert.filter({ hasText:message }).waitFor({ timeout:5000 });
    if (attempt <= 3) assert.ok(lookups.length > before);
    assert.equal(requests.length, attempt);
    assert.equal((await pending())?.clientRequestId, original);
  }
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.deepEqual(requests.map(body => body.clientRequestId), Array(5).fill(original));
  assert.deepEqual([...new Set(lookups)], [`/api/packs/${packId}`]);
  assert.equal(await pending(), null);
});

for (const action of ['photo', 'refinement', 'pack']) {
  test('studio drops unfinished ' + action + ' preparation when the author changes', { timeout:45000 }, async suite => {
    const page = action === 'refinement' ? (await openLookbook(suite)).page : await browserFixture(suite);
    let author = user;
    await page.route('**/api/auth/get-session*', route => route.fulfill({
      json:{ user:author, session:{ userId:author.id } },
    }));
    if (action === 'refinement') {
      await page.getByTestId('generate-look-btn').click();
      await page.getByTestId('look-candidate-2').click();
      await page.getByTestId('toggle-refine-look-btn').click();
      await page.getByTestId('look-refine-panel').locator('input').fill('Add glasses');
    } else {
      await page.goto(new URL('/en/studio', origin).href);
      await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
      await page.locator('#studio-prompt').fill('My cat');
      if (action === 'pack') await page.getByTestId('step1-skip-to-pack-btn').click();
    }

    await page.clock.install();
    const photo = await page.evaluate(action => {
      // Delay the delivery of a real result until the new author's workspace has mounted.
      const pause = () => new Promise(resolve => { window.resumePreparation = resolve; });
      window.lateSubmissions = [];
      const request = window.fetch;
      window.fetch = async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (init?.method === 'POST' && window.resumePreparation) window.lateSubmissions.push(path);
        const response = await request(input, init);
        if (action === 'refinement' && path === '/media/fixture-anchor-put') await pause();
        return response;
      };
      if (action !== 'refinement') {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        crypto.subtle.digest = async (...args) => {
          crypto.subtle.digest = digest;
          const result = await digest(...args);
          await pause();
          return result;
        };
      }
      if (action === 'photo') return document.createElement('canvas').toDataURL().split(',')[1];
    }, action);
    if (action === 'photo') {
      await page.locator('input[type="file"]').first().setInputFiles({
        name:'example.png', mimeType:'image/png', buffer:Buffer.from(photo, 'base64'),
      });
    } else {
      await page.getByTestId(action === 'pack' ? 'generate-pack-btn' : 'submit-refine-look-btn').click();
    }
    await page.waitForFunction(() => Boolean(window.resumePreparation));
    await page.clock.fastForward(6100);
    author = { ...user, id:'next-author' };
    await Promise.all([
      page.waitForResponse('**/api/credits?summary=1'),
      page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    ]);
    await page.getByTestId('studio-stage-1').waitFor();
    assert.equal(await page.locator('#studio-prompt').inputValue(), '');
    const posts = await page.evaluate(async () => {
      window.resumePreparation();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return window.lateSubmissions;
    });
    assert.deepEqual(posts, []);
    assert.equal(await pendingPack(page), null);
  });
}

for (const delayed of ['summary', 'submission', 'recovery']) {
  test(`studio keeps the new account's credits and prices when the old ${delayed} finishes`, { timeout:45000 }, async suite => {
    const other = { ...user, id:'next-author', name:'New author' };
    let author = user, packId;
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const hold = async route => {
      started.resolve(route.request());
      await release.promise;
    };
    const readers = [];
    const page = await browserFixture(suite, async (route, pack) => {
      packId = pack.id;
      if (delayed === 'recovery') return route.abort('connectionreset');
      await hold(route);
      return route.fulfill({ status:201, json:packReceipt(pack, 32) });
    });
    await page.route('**/api/auth/get-session*', route => route.fulfill({
      json:{ user:author, session:{ userId:author.id } },
    }));
    await page.route('**/api/credits?summary=1', async route => {
      readers.push(author.id);
      const old = author === user;
      if (old && delayed === 'summary') await hold(route);
      return route.fulfill({ json:{
        balance:old ? 42 : 82, isAdmin:old, gridCosts:{ '3x3':old ? 10 : 14, '4x4':20 }, lookExploreCost:2,
      } });
    });
    await page.route('**/api/packs/*', async route => {
      await hold(route);
      return route.fulfill({ json:{ pack:{ id:packId, status:'FAILED', gridSize:'3x3' } } });
    });
    const balance = page.getByTestId('studio-credit-balance');
    const generate = page.getByTestId('generate-pack-btn');
    const enter = async name => {
      await page.locator('#studio-prompt').fill(name);
      await page.getByTestId('step1-skip-to-pack-btn').click();
    };
    try {
      await page.goto(new URL('/en/studio', origin).href);
      if (delayed !== 'summary') {
        await balance.getByText('Credits: 42', { exact:true }).waitFor();
        await enter('First draft');
        await generate.click();
      }
      const pending = await started.promise;
      author = other;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await balance.getByText('Credits: 82', { exact:true }).waitFor();
      await enter('Second draft');
      await generate.getByText(/14 Credits/).waitFor();
      const response = pending.response();
      release.resolve();
      await (await response).finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await balance.innerText(), 'Credits: 82');
      assert.match(await generate.innerText(), /14 Credits/);
      assert.equal(await page.locator('header a[href$="/admin"]').count(), 0);
      assert.equal(await page.locator('header a[aria-label*="82"][aria-label*="New author"]').count(), 1);
      assert.deepEqual(readers, [user.id, other.id]);
    } finally {
      release.resolve();
    }
  });
}

test('studio and navigation ignore an invalid wallet summary including its prices', { timeout:30000 }, async suite => {
  const page = await browserFixture(suite);
  await page.route('**/api/credits?summary=1', route => route.fulfill({
    json:{ balance:-1, gridCosts:{ '3x3':99, '4x4':101 }, lookExploreCost:25, isAdmin:true },
  }));
  const response = page.waitForResponse('**/api/credits?summary=1');
  await page.goto(new URL('/en/studio', origin).href);
  await (await response).finished();
  await page.locator('#studio-prompt').fill('Dancing fox');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const generate = page.getByTestId('generate-pack-btn');
  assert.equal(await page.getByTestId('studio-credit-balance').innerText(), 'Credits: ...');
  assert.equal(await page.locator('header a[aria-label*="Credits: ..."]').count(), 1);
  assert.equal(await page.locator('header a[href$="/admin"]').count(), 0);
  assert.match(await generate.innerText(), /10 Credits/);
  assert.ok(await generate.isEnabled());
});

test('studio rechecks a late receipt after returning to the original wallet', { timeout:45000 }, async suite => {
  let author = user, submitted, currentBalance = 42;
  const other = { ...user, id:'another-author' };
  const release = Promise.withResolvers(), started = Promise.withResolvers();
  const page = await browserFixture(suite, async (route, pack) => {
    submitted = pack;
    started.resolve(route.request());
    await release.promise;
    return route.fulfill({ status:201, json:packReceipt(pack, 32) });
  });
  await page.clock.install();
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:{ user:author, session:{ userId:author.id } },
  }));
  await page.route('**/api/credits?summary=1', route => route.fulfill({
    json:{ balance:author === other ? 82 : currentBalance },
  }));
  await page.route('**/api/packs/*', route => route.fulfill({ json:{ pack:submitted } }));
  const switchTo = async account => {
    // Better Auth throttles repeated focus refetches.
    await page.clock.fastForward(6100);
    author = account;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  };
  const balance = page.getByTestId('studio-credit-balance');
  const header = page.locator('header a[aria-label*="Credits"]');
  try {
    await page.goto(new URL('/en/studio', origin).href);
    await balance.getByText('Credits: 42', { exact:true }).waitFor();
    await page.locator('#studio-prompt').fill('Dancing fox');
    await page.getByTestId('step1-skip-to-pack-btn').click();
    await page.getByTestId('generate-pack-btn').click();
    const pending = await started.promise;
    await switchTo(other);
    await balance.getByText('Credits: 82', { exact:true }).waitFor();
    currentBalance = 72;
    await switchTo(user);
    await page.getByTestId('generation-complete').waitFor();
    await header.filter({ hasText:'72' }).waitFor();
    currentBalance = 75;
    const refreshed = page.waitForResponse('**/api/credits?summary=1', { timeout:5000 });
    release.resolve();
    await (await pending.response()).finished();
    await refreshed;
    await header.filter({ hasText:'75' }).waitFor();
    assert.equal(await pendingPack(page), null);
  } finally {
    release.resolve();
  }
});

test('studio restores each author’s interrupted pack after submissions in another account', async suite => {
  let author = user;
  const requests = [], probes = [];
  const page = await browserFixture(suite, route => {
    requests.push(route.request().postDataJSON());
    return route.abort('connectionreset');
  });
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:{ user:author, session:{ userId:author.id } },
  }));
  await page.route('**/api/packs/*', route => {
    probes.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status:404, json:{} });
  });
  const other = { ...user, id:'second-author' };
  const generate = page.getByTestId('generate-pack-btn');
  const disconnect = async () => {
    await generate.click();
    await page.getByRole('alert').filter({ hasText:'Connection lost' }).waitFor({ timeout:5000 });
  };
  for (const account of [user, other]) {
    author = account;
    await page.goto(new URL('/en/studio', origin).href);
    await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
    await page.locator('#studio-prompt').fill('A cat');
    await page.getByTestId('step1-skip-to-pack-btn').click();
    await disconnect();
  }
  assert.notEqual(requests[0].clientRequestId, requests[1].clientRequestId);
  for (const [index, account] of [user, other].entries()) {
    author = account;
    probes.length = 0;
    await page.reload();
    await page.getByRole('alert').filter({ hasText:'Sticker pack not found' }).waitFor({ timeout:5000 });
    await generate.waitFor();
    const original = requests[index].clientRequestId;
    assert.equal((await pendingPack(page, author.id))?.clientRequestId, original);
    assert.deepEqual(probes, [`/api/packs/${await derivePackIdFromRequest(author.id, original)}`]);
    await disconnect();
    assert.equal(requests.at(-1).clientRequestId, original);
  }
  assert.equal(requests.length, 4);
});

test('studio retries a disconnected pack in memory when browser storage is unavailable', async suite => {
  const posts = [], probes = [];
  const page = await browserFixture(suite, async route => {
    const body = route.request().postDataJSON();
    posts.push(body.clientRequestId);
    if (posts.length === 1) return route.abort('connectionreset');
    if (posts.length === 2) return route.fulfill({ status:524, contentType:'text/html', body:'Timeout' });
    const packId = await derivePackIdFromRequest(user.id, body.clientRequestId);
    return route.fulfill({ json:packReceipt({ id:packId, status:'FAILED', gridSize:body.gridSize }, 100) });
  });
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  });
  await page.route('**/api/packs/*', route => {
    probes.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status:503, json:{} });
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('A cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const generate = page.getByTestId('generate-pack-btn');
  const failed = page.getByText('Generation Failed (Credits Auto-Refunded)');
  for (let i = 1; i <= 2; i++) {
    await generate.click();
    await page.getByRole('alert').filter({ hasText:'Retry on this page' }).waitFor({ timeout:5000 });
    assert.equal(posts.length, i);
    assert.equal(await pendingPack(page), null);
    assert.equal(await failed.count(), 0);
  }
  await generate.click();
  await failed.waitFor({ timeout:5000 });
  assert.deepEqual(posts, Array(3).fill(posts[0]));
  assert.deepEqual([...new Set(probes)], [`/api/packs/${await derivePackIdFromRequest(user.id, posts[0])}`]);
  await generate.click();
  await failed.waitFor({ timeout:5000 });
  assert.equal(posts.length, 4);
  assert.notEqual(posts[3], posts[0], 'a settled request can be followed by a new generation');
});

test('studio can submit a changed pack after an early 404 without replaying the old draft', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) return route.abort('connectionreset');
    return route.fulfill({ status:201, json:packReceipt(pack, 90) });
  });
  await page.route('**/api/packs/*', route => route.fulfill({ status:404, json:{} }));
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-credit-balance').getByText('Credits: 100', { exact:true }).waitFor();
  await page.locator('#studio-prompt').fill('First cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByRole('alert').filter({ hasText:'Connection lost' }).waitFor({ timeout:5000 });
  await page.getByTestId('stepper-step-1').click();
  await page.locator('#studio-prompt').fill('Second cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  assert.deepEqual(requests.map(body => body.userPrompt), ['First cat', 'Second cat']);
  assert.notEqual(requests[0].clientRequestId, requests[1].clientRequestId);
});

test('exporter: dragging stickers after scrolling moves the originally pressed sticker', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:1280, height:1200 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.locator('[data-sticker-position="0"][draggable="true"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const card = i => page.getByTestId('sticker-card-' + i);
  const first = await card(0).boundingBox();
  const below = await card(3).boundingBox();
  const point = { x:first.x + first.width / 2, y:first.y + first.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  try {
    // Chromium can target dragstart at the card that scrolled under the pointer.
    await page.mouse.wheel(0, Math.round(below.y - first.y));
    await page.waitForFunction(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('[data-sticker-position]')?.dataset.stickerPosition === '3',
      point
    );
    const target = await card(2).boundingBox();
    const x = target.x + target.width / 2;
    const y = target.y + target.height / 2;
    await page.mouse.move(x, y, { steps:14 });
    await page.mouse.move(x + 2, y);
  } finally {
    await page.mouse.up();
  }
  const order = await page.locator('[data-sticker-position]').evaluateAll(nodes =>
    nodes.map(node => Number(node.dataset.stickerCell))
  );
  assert.deepEqual(order, [1, 2, 0, 3, 4, 5, 6, 7, 8]);
});

test('exporter: dragging stickers ignores external text and finished drags', async suite => {
  const page = await browserFixture(suite);
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.locator('[data-sticker-position="0"][draggable="true"]').waitFor();
  const card = i => page.getByTestId('sticker-card-' + i);
  const order = () => page.locator('[data-sticker-position]').evaluateAll(nodes =>
    nodes.map(node => Number(node.dataset.stickerCell))
  );
  const initial = await order();
  for (const text of ['0', '1', '1 apple', '3.14', '8', '12', 'hello']) {
    const transfer = await page.evaluateHandle(text => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      return data;
    }, text);
    await card(2).dispatchEvent('dragover', { dataTransfer:transfer });
    await card(2).dispatchEvent('drop', { dataTransfer:transfer });
    await transfer.dispose();
    assert.deepEqual(await order(), initial, text);
  }
  assert.equal(await page.getByRole('button', { name:'Reset order' }).count(), 0);

  const data = await page.evaluateHandle(() => new DataTransfer());
  await card(0).getByTitle('Drag to reorder').dispatchEvent('dragstart', { dataTransfer:data });
  await card(2).dispatchEvent('drop', { dataTransfer:data });
  assert.deepEqual(await order(), initial);

  await card(0).dispatchEvent('dragstart', { dataTransfer:data });
  await card(0).dispatchEvent('dragend', { dataTransfer:data });
  await card(2).dispatchEvent('drop', { dataTransfer:data });
  assert.deepEqual(await order(), initial);

  await card(0).dispatchEvent('dragstart', { dataTransfer:data });
  await card(2).dispatchEvent('drop', { dataTransfer:data });
  const reordered = [1, 2, 0, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(await order(), reordered);
  await card(3).dispatchEvent('drop', { dataTransfer:data });
  await data.dispose();
  assert.deepEqual(await order(), reordered);
});

test('exporter: dragging stickers by touch leaves scrolling, taps and keyboard editing available', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({ width:390, height:844 });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.locator('[data-sticker-position="0"][draggable="true"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const card = i => page.getByTestId('sticker-card-' + i);
  const image = i => card(i).getByTitle('Click to polish');
  const handle = card(0).getByTitle('Drag to reorder');
  const dialog = page.getByRole('dialog');
  const order = () => page.locator('[data-sticker-position]').evaluateAll(nodes =>
    nodes.slice(0, 3).map(node => Number(node.dataset.stickerCell))
  );
  const center = async locator => {
    const box = await locator.boundingBox();
    return { clientX:box.x + box.width / 2, clientY:box.y + box.height / 2 };
  };
  // Synthetic pointer events do not trigger the browser's default scrolling gesture.
  assert.equal(await handle.evaluate(el => getComputedStyle(el).touchAction), 'none');
  assert.equal(await image(0).evaluate(el => getComputedStyle(el).touchAction), 'auto');
  const cancelsSwipe = source => source.evaluate(el =>
    !el.dispatchEvent(new Event('touchmove', { bubbles:true, cancelable:true }))
  );
  const drag = async (source, end = 'pointerup') => {
    await image(0).evaluate(el => el.scrollIntoView({ block:'center', behavior:'instant' }));
    const touch = { pointerType:'touch', pointerId:12, isPrimary:true };
    const to = await center(image(2));
    await source.dispatchEvent('pointerdown', { ...touch, ...await center(source) });
    assert.equal(await cancelsSwipe(source), false);
    await source.dispatchEvent('pointermove', { ...touch, ...to });
    assert.equal(await cancelsSwipe(source), source === handle);
    await source.dispatchEvent(end, { ...touch, ...to });
    assert.equal(await cancelsSwipe(source), false);
  };
  await drag(image(0));
  assert.deepEqual(await order(), [0, 1, 2]);
  await drag(handle, 'pointercancel');
  assert.deepEqual(await order(), [0, 1, 2]);
  await handle.click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state:'detached' });

  // A browser may or may not send a compatibility click immediately after the drag.
  for (const action of ['mouse', 'keyboard', 'compatibility click']) {
    await drag(handle);
    assert.deepEqual(await order(), [1, 2, 0]);
    assert.equal(await dialog.count(), 0);
    if (action === 'compatibility click') {
      await image(2).dispatchEvent('click', { detail:1 });
      assert.equal(await dialog.count(), 0);
    }
    if (action === 'keyboard') await image(1).press('Enter');
    else await image(1).click();
    await page.getByRole('dialog', { name:'Polish sticker #2' }).waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state:'detached' });
    await page.getByRole('button', { name:'Reset order' }).click();
    assert.deepEqual(await order(), [0, 1, 2]);
  }
});

test('exporter: dragging stickers reorders cards, chat ZIP, WeChat bundle, and resets cleanly', async suite => {
  const page = await browserFixture(suite, undefined, { dims: 3, cellSize: 100, distinctCells: true });
  await page.goto(new URL(`/en/packs/view?id=${id}`, origin).href);
  await page.getByTestId('sticker-card-0').waitFor();

  // Initially position 0 holds cell 0, position 2 holds cell 2
  assert.equal(await page.getByTestId('sticker-card-0').getAttribute('data-sticker-cell'), '0');
  assert.equal(await page.getByTestId('sticker-card-2').getAttribute('data-sticker-cell'), '2');

  // Drag sticker from position 2 onto position 0
  await page.getByTestId('sticker-card-2').dragTo(page.getByTestId('sticker-card-0'));

  // Position 0 is now cell 2, position 1 is cell 0, position 2 is cell 1
  assert.equal(await page.getByTestId('sticker-card-0').getAttribute('data-sticker-cell'), '2');
  assert.equal(await page.getByTestId('sticker-card-1').getAttribute('data-sticker-cell'), '0');
  assert.equal(await page.getByTestId('sticker-card-2').getAttribute('data-sticker-cell'), '1');

  // Keyboard / button reorder: move position 1 (cell 0) back to position 0
  await page.getByTestId('sticker-card-1').getByRole('button', { name: 'Move sticker earlier' }).click();
  assert.equal(await page.getByTestId('sticker-card-0').getAttribute('data-sticker-cell'), '0');
  assert.equal(await page.getByTestId('sticker-card-1').getAttribute('data-sticker-cell'), '2');

  // Expand viewport so row 1 and row 3 are both visible during dragTo, then drag position 8 (cell 8) to position 0 (red=180)
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.getByTestId('sticker-card-8').dragTo(page.getByTestId('sticker-card-0'));
  assert.equal(await page.getByTestId('sticker-card-0').getAttribute('data-sticker-cell'), '8');

  const chatZip = await JSZip.loadAsync(
    await download(page, page.getByRole('button', { name: /Download native PNG ZIP/ }))
  );
  const firstPng = await chatZip.file('sticker_01.png').async('nodebuffer');
  const firstRed = (await inspectFile(page, firstPng, 'image/png')).frames[0].red;
  assert.equal(firstRed, 180, 'sticker_01.png in chat ZIP must contain dragged cell 8 (red=180)');

  // Verify Store Pack WeChat bundle exports cell 8 as 01.png (both main and thumbnail)
  await page.getByRole('button', { name: 'Store Pack', exact: true }).click();
  await page.getByRole('button', { name: /WeChat Sticker Store/ }).click();
  const wechatZip = await JSZip.loadAsync(
    await download(page, page.getByRole('button', { name: /Export WeChat Sticker Store Bundle/ }))
  );
  const wechatMain01 = await wechatZip.file('01_表情主图_240x240/01.png').async('nodebuffer');
  const wechatThumb01 = await wechatZip.file('02_表情缩略图_120x120/01.png').async('nodebuffer');
  assert.equal((await inspectFile(page, wechatMain01, 'image/png')).frames[0].red, 180);
  assert.equal((await inspectFile(page, wechatThumb01, 'image/png')).frames[0].red, 180);

  // Verify WeChat appreciation images are included by default with exact dimensions & <=500KB JPEG
  const guideFile = wechatZip.file('06_赞赏引导图_750x560.jpg');
  const thanksFile = wechatZip.file('07_赞赏致谢图_750x750.jpg');
  assert.ok(guideFile, 'WeChat ZIP must include 06_赞赏引导图_750x560.jpg');
  assert.ok(thanksFile, 'WeChat ZIP must include 07_赞赏致谢图_750x750.jpg');
  const guideBytes = await guideFile.async('nodebuffer');
  const thanksBytes = await thanksFile.async('nodebuffer');
  assert.ok(guideBytes.length > 0 && guideBytes.length <= 500 * 1024, `Guide JPEG size ${guideBytes.length} must be <=500KB`);
  assert.ok(thanksBytes.length > 0 && thanksBytes.length <= 500 * 1024, `Thanks JPEG size ${thanksBytes.length} must be <=500KB`);
  assert.deepEqual([guideBytes[0], guideBytes[1]], [0xff, 0xd8], 'Guide file must be valid JPEG');
  assert.deepEqual([thanksBytes[0], thanksBytes[1]], [0xff, 0xd8], 'Thanks file must be valid JPEG');
  const readImageDims = (bytes, type) =>
    page.evaluate(async ({ bytes, type }) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type }));
      const dims = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return dims;
    }, { bytes: [...bytes], type });
  assert.deepEqual(await readImageDims(guideBytes, 'image/jpeg'), { width: 750, height: 560 });
  assert.deepEqual(await readImageDims(thanksBytes, 'image/jpeg'), { width: 750, height: 750 });
  const wechatReadme = await wechatZip.file('投稿指南_README.txt').async('string');
  assert.match(wechatReadme, /06_赞赏引导图_750x560\.jpg/);
  assert.match(wechatReadme, /07_赞赏致谢图_750x750\.jpg/);

  // Toggling appreciation images off omits both files from the WeChat bundle
  await page.getByLabel('Include in bundle').uncheck();
  const wechatZipNoAppreciation = await JSZip.loadAsync(
    await download(page, page.getByRole('button', { name: /Export WeChat Sticker Store Bundle/ }))
  );
  assert.equal(wechatZipNoAppreciation.file('06_赞赏引导图_750x560.jpg'), null);
  assert.equal(wechatZipNoAppreciation.file('07_赞赏致谢图_750x750.jpg'), null);

  // Reset order restores natural 0..8 order
  await page.getByRole('button', { name: 'Reset order' }).click();
  assert.equal(await page.getByTestId('sticker-card-0').getAttribute('data-sticker-cell'), '0');
  assert.equal(await page.getByTestId('sticker-card-8').getAttribute('data-sticker-cell'), '8');
});

test('studio keeps grid prices, caption language and font choices readable with enlarged text', async suite => {
  const page = await browserFixture(suite);
  await page.route('**/api/credits?summary=1', route => route.fulfill({ json:{
    balance:2147483647, gridCosts:{ '3x3':1073741823, '4x4':2147483647 }, lookExploreCost:2,
  } }));
  await page.goto(new URL('/en/studio', origin).href);
  await page.locator('#studio-prompt').fill('A cat with a scarf');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const small = page.getByRole('button', { name:'3 × 3 (9 pcs) 1073741823 credits', exact:true });
  const large = page.getByRole('button', { name:'4 × 4 (16 pcs) 2147483647 credits', exact:true });
  const language = page.getByLabel('Sticker Captions', { exact:true });
  await language.selectOption('id');
  await page.setViewportSize({ width:320, height:640 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.mouse.move(0, 0);
  assert.equal(await small.getAttribute('aria-pressed'), 'true');
  await large.press('Space');
  assert.equal(await large.getAttribute('aria-pressed'), 'true');
  assert.equal(await small.getAttribute('aria-pressed'), 'false');
  assert.match(await page.getByTestId('generate-pack-btn').textContent(), /2147483647 Credits/);
  for (const [grid, amount] of [[small, '1073741823'], [large, '2147483647']]) {
    assert.ok(await grid.getByText(amount, { exact:true }).evaluate(price => {
      const button = price.closest('button');
      const range = document.createRange();
      range.selectNodeContents(price);
      return range.getClientRects().length === 1 && button.scrollWidth <= button.clientWidth + 1 &&
        button.querySelector('svg').getBoundingClientRect().width >= 12;
    }));
  }

  await language.focus();
  assert.ok(await language.evaluate(select => {
    const control = select.parentElement;
    const label = control.querySelector('bdi');
    return label.innerText === 'Bahasa Indonesia' && label.clientWidth > 0 &&
      label.scrollWidth <= label.clientWidth + 1 && control.scrollWidth <= control.clientWidth + 1 &&
      getComputedStyle(control).outlineStyle !== 'none';
  }));
  const fonts = page.getByRole('group', { name:'Caption Font', exact:true }).getByRole('button');
  assert.equal(await fonts.count(), 6);
  assert.ok(await fonts.evaluateAll(buttons => buttons.every(button =>
    button.querySelector('span').getBoundingClientRect().width >= 10 &&
    [button, ...button.querySelectorAll('div, span')].every(el =>
      el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
    )
  )));
  await fonts.last().press('Enter');
  await language.selectOption('none');
  assert.equal(await fonts.count(), 0);
  await language.selectOption('ar');
  assert.equal(await fonts.last().getAttribute('aria-pressed'), 'true');
  assert.equal(await large.getAttribute('aria-pressed'), 'true');
});

test('studio: caption font picker and per-slot rough style previews update live and submit chosen font', async suite => {
  const requests = [];
  const page = await browserFixture(suite, (route, pack) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return route.fulfill({
      status: 201,
      json: packReceipt({ ...pack, gridSize: body.gridSize, themeId: body.themeId }, 90),
    });
  });

  await page.goto(new URL('/en/studio', origin).href);
  await page.locator('#studio-prompt').fill('Arcade cat');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByTestId('caption-font-pixel-arcade').waitFor();
  await page.getByTestId('toggle-slot-editor-btn').click();
  await page.getByTestId('slot-preview-0').waitFor();
  await page.getByTestId('slot-preview-8').waitFor();
  await page.getByTestId('slot-preview-caption-0').waitFor();

  // Switching to No Text hides font picker & slot caption text, keeping rough sticker style preview
  await page.getByLabel('Sticker Captions').selectOption('none');
  assert.equal(await page.getByTestId('caption-font-pixel-arcade').count(), 0);
  assert.equal(await page.getByTestId('slot-preview-caption-0').count(), 0);
  assert.equal(await page.getByTestId('slot-preview-0').isVisible(), true);

  // Switching back to English captions reveals font picker and live caption preview
  await page.getByLabel('Sticker Captions').selectOption('en');
  await page.getByTestId('caption-font-pixel-arcade').click();
  assert.equal(await page.getByTestId('caption-font-pixel-arcade').getAttribute('aria-pressed'), 'true');
  const captionFont = await page.getByTestId('slot-preview-caption-0').locator('span').evaluate(
    (el) => getComputedStyle(el).fontFamily
  );
  assert.match(captionFont, /Courier|Consolas|monospace/i);

  // Editing slot 1 caption updates its rough preview text immediately
  await page.getByLabel('Caption for #1').fill('SHIP IT!');
  assert.equal(await page.getByTestId('slot-preview-caption-0').innerText(), 'SHIP IT!');

  // Submitting forwards the selected captionFontId
  await page.getByRole('button', { name: /Generate HD Pack/ }).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].captionFontId, 'pixel-arcade');
});

test('gallery waits for intent before fetching editors and opens the selected sheet by keyboard', async suite => {
  const page = await browserFixture(suite);
  const pack = {
    id, status:'COMPLETED', gridSize:'3x3', styleId:'flat-vector', themeId:'daily-essentials',
    userPrompt:'Kitten', masterImageUrl:'/media/fixture.png', createdAt:'2026-12-01T00:00:00Z',
  };
  await page.route('**/api/packs?*', route => route.fulfill({ json:{ packs:[pack], totalCount:1 } }));
  const editors = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/studio' || pathname === '/packs/view') editors.push(pathname);
  });
  await page.goto(new URL('/en/packs', origin).href);
  const slice = page.getByRole('link', { name:'Slice', exact:true });
  await slice.waitFor();
  await page.waitForLoadState('networkidle');
  assert.deepEqual(editors, []);
  await slice.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name:'Cutout settings' }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'), id);
});

test('gallery retries a failed page in place and cancels that cursor when the search changes', async suite => {
  const page=await browserFixture(suite);
  const first={id,status:'COMPLETED',gridSize:'3x3',styleId:'flat-vector',themeId:'daily-essentials',
    userPrompt:'First result',masterImageUrl:'/media/fixture.png',createdAt:'2026-12-01T00:00:00Z'};
  const second={...first,id:'22222222-2222-4333-8444-555555555555',userPrompt:'Stale result'};
  const delayed=Promise.withResolvers();
  const requests=[];
  await page.route('**/api/packs?*',async route=>{
    const params=new URL(route.request().url()).searchParams;
    requests.push([params.get('q'),params.get('cursor')]);
    if (params.has('q')) return route.fulfill({json:{packs:[],totalCount:2,filteredCount:0}});
    if (!params.has('cursor')) return route.fulfill({json:{packs:[first],totalCount:2,filteredCount:2,nextCursor:'page2'}});
    if (requests.length===2) return route.fulfill({status:503,json:{}});
    await delayed.promise;
    await route.fulfill({json:{packs:[second]}});
  });
  await page.goto(new URL('/en/packs',origin).href);
  const more=page.getByRole('button',{name:'Load more (1 of 2)'});
  await more.click();
  await page.getByText('Failed to load more packs. Please retry.').waitFor();
  assert.equal(await page.getByText(first.userPrompt).isVisible(),true);
  await Promise.all([page.waitForRequest('**/api/packs?*cursor=page2'),more.click()]);
  const search=page.getByRole('searchbox');
  const aborted=page.waitForEvent('requestfailed',{predicate:request=>request.url().includes('cursor=page2')});
  await search.fill('nothing');
  await page.getByText('No matching sticker packs found.').waitFor();
  delayed.resolve();
  await aborted;
  assert.equal(await search.evaluate(input=>input===document.activeElement),true);
  assert.equal(await page.getByText(second.userPrompt).count(),0);
  assert.equal(await more.count(),0);
  assert.deepEqual(requests,[[null,null],[null,'page2'],[null,'page2'],['nothing',null]]);
});

const packToDelete = {
  id, status:'COMPLETED', gridSize:'3x3', styleId:'flat-vector', themeId:'daily-essentials',
  userPrompt:'Kitten', masterImageUrl:'/media/fixture.png', createdAt:'2026-12-01T00:00:00Z',
};
const otherPack = { ...packToDelete, id:'22222222-2222-4333-8444-555555555555', userPrompt:'Puppy' };

test('gallery rejects malformed cards and repeated cursors without losing the last good page', async suite => {
  const page = await browserFixture(suite);
  const invalidPages = [
    { packs:[null] },
    { packs:[{ ...packToDelete, userPrompt:{ value:'unexpected' } }] },
    { packs:[{ ...packToDelete, id:undefined }] },
    { packs:[packToDelete, packToDelete] },
    { packs:[packToDelete], totalCount:-1 },
    { packs:[packToDelete], totalCount:0 },
    { packs:[packToDelete], totalCount:2, filteredCount:1, nextCursor:'page2' },
    { packs:[packToDelete], totalCount:1, filteredCount:2 },
  ];
  const cursors = [];
  await page.route('**/api/packs?*', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    if (!cursor) return route.fulfill({ json:invalidPages.shift() ?? {
      packs:[packToDelete], totalCount:2, filteredCount:2, nextCursor:'page2',
    } });
    cursors.push(cursor);
    if (cursors.length === 1) return route.fulfill({ json:{ packs:[otherPack], nextCursor:cursor } });
    if (cursors.length === 2) return route.fulfill({ json:{ packs:[{ ...otherPack, gridSize:'unknown' }] } });
    return route.fulfill({ json:{ packs:[packToDelete, otherPack], nextCursor:null } });
  });
  const failures = invalidPages.length;
  await page.goto(new URL('/en/packs', origin).href);
  for (let i = 0; i < failures; i++) {
    await page.getByRole('alert').filter({ hasText:'Could not load your packs' }).waitFor({ timeout:5000 });
    assert.equal(await page.locator('main a[href*="/packs/view"]').count(), 0);
    await Promise.all([
      page.waitForResponse('**/api/packs?*'),
      page.getByRole('button', { name:'Retry', exact:true }).click(),
    ]);
  }
  const first = page.getByText(packToDelete.userPrompt, { exact:true });
  const second = page.getByText(otherPack.userPrompt, { exact:true });
  const more = page.getByRole('button', { name:'Load more (1 of 2)' });
  for (let i = 0; i < 2; i++) {
    await more.click();
    await page.getByText('Failed to load more packs. Please retry.').waitFor({ timeout:5000 });
    assert.equal(await first.isVisible(), true);
    assert.equal(await second.count(), 0);
  }
  await more.click();
  await second.waitFor();
  assert.equal(await first.count(), 1);
  assert.equal(await more.count(), 0);
  assert.deepEqual(cursors, ['page2', 'page2', 'page2']);
});

test('gallery retries a stalled first page and cursor without dropping loaded results', { timeout:45000 }, async suite => {
  const page = await browserFixture(suite);
  await installDeadlineClock(page);
  const cursors = [];
  const release = Promise.withResolvers();
  await page.route('**/api/packs?*', async route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    cursors.push(cursor);
    if (cursors.length === 1 || cursors.length === 3) {
      await release.promise;
      return route.fulfill({ json:{ packs:[], totalCount:0 } });
    }
    return route.fulfill({ json:cursor ? { packs:[otherPack] } : {
      packs:[packToDelete], totalCount:2, filteredCount:2, nextCursor:'page2',
    } });
  });
  const first = page.getByText(packToDelete.userPrompt, { exact:true });
  const more = page.getByRole('button', { name:'Load more (1 of 2)' });
  try {
    await Promise.all([page.waitForRequest('**/api/packs?*'), page.goto(new URL('/en/packs', origin).href)]);
    await page.clock.fastForward(21_000);
    await page.getByRole('alert').filter({ hasText:'Could not load your packs' }).waitFor({ timeout:5000 });
    assert.equal(await page.getByText(/No sticker packs yet/).count(), 0);
    await page.getByRole('button', { name:'Retry', exact:true }).click();
    await first.waitFor();
    await Promise.all([page.waitForRequest('**/api/packs?*cursor=page2'), more.click()]);
    await page.clock.fastForward(21_000);
    await page.getByText('Failed to load more packs. Please retry.').waitFor({ timeout:5000 });
    assert.equal(await first.isVisible(), true);
    await more.click();
    await page.getByText(otherPack.userPrompt, { exact:true }).waitFor();
    assert.equal(await first.isVisible(), true);
    assert.equal(await more.count(), 0);
    assert.deepEqual(cursors, [null, null, 'page2', 'page2']);
  } finally {
    release.resolve();
  }
});

test('gallery keeps search editable when a filtered page fails', async suite => {
  const page = await browserFixture(suite);
  const queries = [];
  await page.route('**/api/packs?*', route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push([params.get('q'), params.get('status')]);
    if (params.has('q')) return route.fulfill({ status:503, json:{} });
    return route.fulfill({ json:{ packs:[packToDelete], totalCount:1 } });
  });
  await page.goto(new URL('/en/packs', origin).href);
  const search = page.getByRole('searchbox');
  const first = page.getByText(packToDelete.userPrompt, { exact:true });
  const completed = page.getByRole('button', { name:'Completed', exact:true });
  await Promise.all([page.waitForResponse('**/api/packs?*status=COMPLETED*'), completed.click()]);
  await search.fill('unavailable');
  await page.getByRole('alert').filter({ hasText:'Could not load your packs' }).waitFor();
  assert.equal(await first.count(), 0);
  assert.equal(await search.isVisible(), true);
  assert.equal(await search.evaluate(input => input === document.activeElement), true);
  assert.equal(await completed.getAttribute('aria-pressed'), 'true');
  await search.clear();
  await first.waitFor();
  assert.deepEqual(queries, [[null, null], [null, 'COMPLETED'], ['unavailable', 'COMPLETED'], [null, 'COMPLETED']]);
});

test('gallery drops thumbnail repairs on account change and can retry on return', { timeout:45000 }, async suite => {
  const page = await browserFixture(suite);
  let author = user;
  const uploads = [];
  const packs = [packToDelete, otherPack, { ...otherPack, id:'33333333-3333-4333-8444-555555555555' }]
    .map(pack => ({ ...pack, thumbImageUrl:'/media/expired.png' }));
  await page.clock.install();
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.pendingThumbs = [];
    HTMLCanvasElement.prototype.toBlob = function (callback, type, ...args) {
      if (type !== 'image/webp') return encode.call(this, callback, type, ...args);
      return encode.call(this, blob => window.pendingThumbs.push(() => callback(blob)), type, ...args);
    };
    window.resumeThumbs = () => {
      HTMLCanvasElement.prototype.toBlob = encode;
      window.pendingThumbs.splice(0).forEach(finish => finish());
    };
  });
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:{ user:author, session:{ userId:author.id } },
  }));
  await page.route('**/api/packs?*', route => route.fulfill({
    json:author === user ? { packs, totalCount:packs.length } : { packs:[], totalCount:0 },
  }));
  await page.route('**/media/expired.png', route => route.fulfill({ status:404 }));
  await page.route('**/api/packs/*/thumb', route => {
    const request = route.request();
    uploads.push([author.id, new URL(request.url()).pathname, request.headers()['content-type']]);
    return route.fulfill({ json:{ ok:true } });
  });
  const switchTo = async account => {
    await page.clock.fastForward(6100);
    author = account;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  };
  await page.goto(new URL('/en/packs', origin).href);
  await page.locator('main img[src="/media/fixture.png"]').nth(2).waitFor();
  await page.waitForFunction(() => window.pendingThumbs.length === 2);
  await switchTo({ ...user, id:'next-author' });
  await page.getByText(/No sticker packs yet/).waitFor();
  await page.evaluate(async () => {
    window.resumeThumbs();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.deepEqual(uploads, []);
  await Promise.all([
    ...packs.map(pack => page.waitForResponse(`**/api/packs/${pack.id}/thumb`)),
    switchTo(user),
  ]);
  await page.locator('main img[src="/media/fixture.png"]').nth(2).waitFor();
  assert.deepEqual(uploads.sort(), packs.map(pack => [user.id, `/api/packs/${pack.id}/thumb`, 'image/webp']).sort());
});

test('gallery resets search and filters only when the account changes', { timeout:45000 }, async suite => {
  const page = await browserFixture(suite);
  const queries = [];
  let author = user;
  await page.clock.install();
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:{ user:author, session:{ userId:author.id } },
  }));
  await page.route('**/api/packs?*', route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push([author.id, params.get('q'), params.get('status'), params.get('cursor')]);
    const pack = author.id === user.id ? packToDelete : otherPack;
    const packs = !params.has('q') || params.get('q') === pack.userPrompt ? [pack] : [];
    return route.fulfill({ json:{ packs, totalCount:1, filteredCount:packs.length } });
  });
  const refresh = async account => {
    // Allow another focus refresh after Better Auth's throttle window.
    await page.clock.fastForward(6100);
    author = account;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator(`header a[aria-label*="${author.name}"]`).waitFor();
  };
  await page.goto(new URL('/en/packs', origin).href);
  const search = page.getByRole('searchbox');
  const completed = page.getByRole('button', { name:'Completed', exact:true });
  await Promise.all([page.waitForResponse('**/api/packs?*status=COMPLETED*'), completed.click()]);
  await Promise.all([page.waitForResponse('**/api/packs?*q=Kitten*'), search.fill(packToDelete.userPrompt)]);
  await page.getByText(packToDelete.userPrompt, { exact:true }).waitFor();
  const count = queries.length;
  await refresh({ ...user, name:'Same author' });
  assert.equal(await search.inputValue(), packToDelete.userPrompt);
  assert.equal(await completed.getAttribute('aria-pressed'), 'true');
  assert.equal(queries.length, count);
  await refresh({ ...user, id:'second-author', name:'Second author' });
  await search.waitFor();
  assert.deepEqual(queries.slice(count), [['second-author', null, null, null]]);
  assert.equal(await search.inputValue(), '');
  assert.equal(await page.getByRole('button', { name:'All (1)' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByText(otherPack.userPrompt, { exact:true }).isVisible(), true);
  assert.equal(await page.getByText(packToDelete.userPrompt, { exact:true }).count(), 0);
});

test('gallery keeps keyboard focus on the safe action when opening and canceling deletion', async suite => {
  const page = await browserFixture(suite);
  let deletes = 0;
  page.on('request', request => {
    if (request.method() === 'DELETE') deletes++;
  });
  await page.route('**/api/packs?*', route => route.fulfill({ json:{ packs:[packToDelete, otherPack], totalCount:2 } }));
  await page.goto(new URL('/en/packs', origin).href);
  const card = page.locator('.sticker-card').filter({ hasText:otherPack.userPrompt });
  const button = name => card.getByRole('button', { name, exact:true });
  async function assertFocused(name) {
    assert.equal(await button(name).evaluate(element => element === document.activeElement), true, name);
  }
  await button('Delete pack').focus();
  await page.keyboard.press('Enter');
  await assertFocused('Cancel');
  await page.keyboard.press('Enter');
  await assertFocused('Delete pack');
  await page.keyboard.press('Space');
  await assertFocused('Cancel');
  await page.keyboard.press('Shift+Tab');
  await assertFocused('Confirm');
  await page.keyboard.press('Escape');
  await assertFocused('Delete pack');
  assert.equal(await button('Confirm').count(), 0);
  assert.equal(deletes, 0);
});

for (const outcome of ['invalid', 'timeout', 'lost', 'missing']) {
  test(`gallery checks the list once when deletion is unconfirmed (${outcome})`, { timeout:45000 }, async suite => {
    const page = await browserFixture(suite);
    await installDeadlineClock(page);
    const release = Promise.withResolvers();
    const requests = [];
    const checked = Promise.withResolvers();
    let exists = true;
    await page.route('**/api/packs?*', route => {
      requests.push('GET');
      if (requests.length > 1) checked.resolve();
      return route.fulfill({ json:exists ? { packs:[packToDelete], totalCount:1 } : { packs:[], totalCount:0 } });
    });
    await page.route(new URL(`/api/packs/${id}`, origin).href, async route => {
      requests.push(route.request().method());
      if (outcome === 'invalid') return route.fulfill({ json:{ ok:false } });
      if (outcome === 'timeout') {
        await release.promise;
        return route.fulfill({ json:{ ok:true } });
      }
      exists = false;
      if (outcome === 'missing') return route.fulfill({ status:404, json:{ error:'Pack not found' } });
      return route.abort('connectionreset');
    });
    try {
      await page.goto(new URL('/en/packs', origin).href);
      const button = name => page.getByRole('button', { name, exact:true });
      await button('Delete pack').click();
      await Promise.all([
        page.waitForRequest(request => request.method() === 'DELETE'),
        button('Confirm').click(),
      ]);
      if (outcome === 'timeout') await page.clock.fastForward(21_000);
      const alert = page.getByRole('alert').filter({ hasText:'Deletion wasn’t confirmed' });
      await alert.waitFor({ timeout:5000 });
      await checked.promise;
      if (exists) {
        await button('Delete pack').waitFor();
        assert.equal(await button('Delete pack').isEnabled(), true);
        assert.equal(await page.getByText(packToDelete.userPrompt, { exact:true }).isVisible(), true);
      } else {
        await page.getByText(/No sticker packs yet/).waitFor();
      }
      assert.equal(await button('Confirm').count(), 0);
      await button('Dismiss').click();
      await page.clock.fastForward(60_000);
      assert.deepEqual(requests, ['GET', 'DELETE', 'GET']);
    } finally {
      release.resolve();
    }
  });
}

test('gallery retains loaded pages on deletion errors and updates the same list only after success', async suite => {
  const page = await browserFixture(suite);
  const cursors = [];
  await page.route('**/api/packs?*', route => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    cursors.push(cursor);
    return route.fulfill({ json:cursor ? { packs:[otherPack] } : {
      packs:[packToDelete], totalCount:2, filteredCount:2, nextCursor:'more',
    } });
  });
  let attempts = 0;
  await page.route(new URL(`/api/packs/${id}`, origin).href, route => {
    attempts++;
    if (attempts === 1) return route.fulfill({ status:409, json:{} });
    if (attempts === 2) return route.fulfill({ status:502, json:{ retryable:true } });
    return route.fulfill({ json:{ ok:true } });
  });
  await page.goto(new URL('/en/packs', origin).href);
  const button = name => page.getByRole('button', { name, exact:true });
  await button('Load more (1 of 2)').click();
  await page.getByText(otherPack.userPrompt, { exact:true }).waitFor();
  await button('Delete pack').first().click();
  for (const message of [/still generating/, /Cloud storage cleanup failed/]) {
    await button('Confirm').click();
    await page.getByRole('alert').filter({ hasText:message }).waitFor();
    assert.equal(await button('All (2)').isVisible(), true);
  }
  await button('Confirm').click();
  await button('All (1)').waitFor();
  assert.equal(await page.getByText(packToDelete.userPrompt, { exact:true }).count(), 0);
  assert.equal(await page.getByText(otherPack.userPrompt, { exact:true }).isVisible(), true);
  assert.deepEqual(cursors, [null, 'more']);
  assert.equal(attempts, 3);
});

test('gallery fills an emptied page before showing the genuinely empty library', async suite => {
  const page = await browserFixture(suite);
  const packs = [packToDelete, otherPack];
  const deleted = [];
  const cursors = [];
  await page.route('**/api/packs?*', route => {
    cursors.push(new URL(route.request().url()).searchParams.get('cursor'));
    const remaining = packs.filter(pack => !deleted.includes(pack.id));
    return route.fulfill({ json:{
      packs:remaining.slice(0, 1), totalCount:remaining.length, filteredCount:remaining.length,
      nextCursor:remaining.length > 1 ? 'more' : null,
    } });
  });
  for (const pack of packs) {
    await page.route(new URL(`/api/packs/${pack.id}`, origin).href, route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      deleted.push(pack.id);
      return route.fulfill({ json:{ ok:true } });
    });
  }
  await page.goto(new URL('/en/packs', origin).href);
  const button = name => page.getByRole('button', { name, exact:true });
  await button('Load more (1 of 2)').waitFor();
  await button('Delete pack').click();
  await button('Confirm').click();
  await page.getByText(otherPack.userPrompt, { exact:true }).waitFor({ timeout:5000 });
  assert.equal(await button('All (1)').isVisible(), true);
  assert.equal(await page.getByText('No matching sticker packs found.').count(), 0);
  assert.equal(await page.getByRole('button', { name:/Load more/ }).count(), 0);
  await button('Delete pack').click();
  await button('Confirm').click();
  await page.getByText('No sticker packs yet. Create your first one!').waitFor();
  assert.deepEqual(deleted, [packToDelete.id, otherPack.id]);
  assert.deepEqual(cursors, [null, null]);
});

for (const searchState of ['loaded', 'pending']) {
  test(`gallery reconciles a ${searchState} search when deletion finishes in the previous results`, { timeout:30_000 }, async suite => {
    const page = await browserFixture(suite);
    const deletion = Promise.withResolvers();
    const searchStarted = Promise.withResolvers();
    const staleSearch = Promise.withResolvers();
    const deleteUrl = new URL(`/api/packs/${id}`, origin).href;
    const searches = [];
    let deletes = 0;
    let deleted = false;
    await page.route(deleteUrl, async route => {
      assert.equal(route.request().method(), 'DELETE');
      deletes++;
      await deletion.promise;
      deleted = true;
      await route.fulfill({ json:{ ok:true } });
    });
    await page.route('**/api/packs?*', async route => {
      const query = new URL(route.request().url()).searchParams.get('q');
      if (!query) return route.fulfill({ json:{ packs:[packToDelete, otherPack], totalCount:26, filteredCount:26, nextCursor:'all' } });
      searches.push(query);
      const totalCount = deleted ? 25 : 26;
      searchStarted.resolve();
      if (!deleted && searchState === 'pending') await staleSearch.promise;
      await route.fulfill({ json:{ packs:[otherPack], totalCount, filteredCount:2, nextCursor:'more' } });
    });
    await page.goto(new URL('/en/packs', origin).href);
    const button = name => page.getByRole('button', { name, exact:true });
    await button('Delete pack').first().click();
    await Promise.all([page.waitForRequest(deleteUrl), button('Confirm').click()]);
    const search = page.getByRole('searchbox');
    await search.fill('Puppy');
    await searchStarted.promise;
    const more = button('Load more (1 of 2)');
    if (searchState === 'loaded') await more.waitFor();
    deletion.resolve();
    try {
      await button('All (25)').waitFor({ timeout:5000 });
      await more.waitFor({ timeout:5000 });
    } finally {
      staleSearch.resolve();
    }
    assert.deepEqual(searches, ['Puppy', 'Puppy']);
    assert.equal(deletes, 1);
    assert.equal(await search.evaluate(input => input === document.activeElement), true);
    assert.equal(await page.getByText(packToDelete.userPrompt, { exact:true }).count(), 0);
  });
}

test('gallery Remix keeps the paid look and discount without reusing an unrelated locked character', async suite => {
  const { page, exploreRequests, packRequests, lookIds } = await openLookbook(suite);
  const reviews = [];
  await page.route('**/api/uploads/preview', route => {
    const { urls } = route.request().postDataJSON();
    reviews.push(urls);
    return route.fulfill({ json:{ items:urls.map(url => ({ url, previewUrl:url })) } });
  });
  const pack = {
    id, status:'COMPLETED', gridSize:'3x3', styleId:'flat-vector', themeId:'daily-essentials',
    userPrompt:'Cloud puppy', masterImageUrl:'/media/fixture.png', createdAt:'2026-12-01T00:00:00Z',
    captionMode:'en', referenceImages:[],
    slotsConfig:Array.from({ length:9 }, (_, index) => ({ index, pose:'wave', caption:`Hello ${index}` })),
  };
  await page.route('**/api/packs?*', route => route.fulfill({ json:{ packs:[pack], totalCount:1 } }));
  await page.route(new URL(`/api/packs/${id}`, origin).href, route => route.fulfill({ json:{ pack } }));

  const candidate = page.getByTestId('look-candidate-2');
  const generate = page.getByTestId('generate-pack-btn');
  await page.getByTestId('generate-look-btn').click();
  await candidate.click();
  await page.getByTestId('lock-look-btn').click();
  assert.match(await generate.innerText(), /8 Credits/);
  await page.goto(new URL('/packs', origin).href);
  await page.getByRole('button', { name:'Remix', exact:true }).click();
  await page.getByTestId('studio-stage-3').waitFor();
  assert.match(await generate.innerText(), /8 Credits/);
  assert.equal(await page.getByLabel('Caption for #1', { exact:true }).inputValue(), 'Hello 0');
  assert.deepEqual(reviews, [], 'the previous lock should not be restored onto this pack');

  await page.getByTestId('stepper-step-2').click();
  await candidate.waitFor({ timeout:5000 });
  assert.equal(await candidate.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(reviews, [[new URL(`/media/looks/${user.id}/${lookIds[0]}/sheet.png`, origin).href]]);
  await page.getByTestId('skip-lookbook-btn').click();
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(exploreRequests.length, 1);
  assert.equal(packRequests.length, 1);
  assert.equal(packRequests[0].userPrompt, pack.userPrompt);
  assert.equal(packRequests[0].styleId, pack.styleId);
  assert.deepEqual(packRequests[0].references, []);
  assert.equal(packRequests[0].rebateLookId, lookIds[0]);
  assert.equal(packRequests[0].expectedCreditCost, 8);
});

test('gallery keeps the previous draft until Remix loads and saves the requested pack', async suite => {
  const page = await browserFixture(suite);
  const key = studioDraftKey(user.id);
  const prior = JSON.stringify({ownerUserId:user.id, userPrompt:'previous draft'});
  const pack = {
    id, status:'COMPLETED', gridSize:'3x3', styleId:'flat-vector', themeId:'daily-essentials',
    userPrompt:'Kitten', masterImageUrl:'/media/fixture.png', createdAt:'2026-12-01T00:00:00Z',
    captionMode:'en', referenceImages:[],
    slotsConfig:Array.from({length:9}, (_,index) => ({index,pose:'wave',caption:`Kitten ${index}`})),
  };
  await page.route('**/api/packs?*', route => route.fulfill({json:{packs:[pack],totalCount:1}}));
  const detailUrl = new URL(`/api/packs/${id}`,origin).href;
  let attempt = 0;
  await page.route(detailUrl, route => {
    attempt++;
    if (attempt === 1) return route.fulfill({status:503, json:{}});
    if (attempt === 2) return route.fulfill({json:{pack:{...pack,id:'different'}}});
    return route.fulfill({json:{pack}});
  });
  await page.goto(new URL('/packs',origin).href);
  const remix = page.getByRole('button',{name:'Remix',exact:true});
  await remix.waitFor();
  await page.evaluate(({key,prior}) => sessionStorage.setItem(key,prior),{key,prior});
  for (let failure = 1; failure <= 3; failure++) {
    if (failure === 3) await page.evaluate(() => {
      window.originalSave = Storage.prototype.setItem;
      Storage.prototype.setItem = () => { throw new DOMException('No space', 'QuotaExceededError'); };
    });
    await Promise.all([page.waitForResponse(detailUrl),remix.click()]);
    await page.getByRole('main').getByRole('alert').waitFor({timeout:5000});
    assert.equal(new URL(page.url()).pathname, '/packs');
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), key), prior);
    assert.equal(await remix.isEnabled(), true);
  }
  // Keep the exact draft the gallery saved before Studio can rewrite it on mount.
  await page.evaluate(key => {
    Storage.prototype.setItem = function (name, value) {
      window.originalSave.call(this, name, value);
      if (this === sessionStorage && name === key) {
        Storage.prototype.setItem = window.originalSave;
        sessionStorage.setItem('gallery-remix', value);
      }
    };
  }, key);
  await remix.click();
  await page.getByTestId('studio-stage-3').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('remix'), '1');
  const saved = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), key);
  assert.equal(saved.userPrompt, pack.userPrompt);
  assert.equal(saved.slots[0].caption, pack.slotsConfig[0].caption);

  // Reopen Studio as if navigation had been interrupted immediately after saving.
  await page.addInitScript(key => sessionStorage.setItem(key, sessionStorage.getItem('gallery-remix')), key);
  await page.goto(new URL('/studio', origin).href);
  await page.getByTestId('studio-stage-3').waitFor({ timeout:5000 });
  assert.equal(await page.getByLabel('Caption for #1', { exact:true }).inputValue(), pack.slotsConfig[0].caption);
});

test('a first Remix leaves the separate guest project available after sign-out', async suite => {
  const page = await browserFixture(suite);
  let signedIn = false;
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:signedIn ? { user, session:{ userId:user.id } } : null,
  }));
  await page.route('**/api/auth/sign-out', route => {
    signedIn = false;
    return route.fulfill({ json:{ success:true } });
  });
  const pack = {
    ...otherPack, captionMode:'en', referenceImages:[],
    slotsConfig:Array.from({ length:9 }, (_, index) => ({ index, pose:'wave', caption:`Puppy ${index}` })),
  };
  await page.route('**/api/packs?*', route => route.fulfill({ json:{ packs:[pack], totalCount:1 } }));
  await page.route(new URL(`/api/packs/${pack.id}`, origin).href, route => route.fulfill({ json:{ pack } }));

  await page.goto(new URL('/studio?theme=family-check-in', origin).href);
  await page.locator('#studio-prompt').fill('Guest owl');
  await page.getByTestId('step1-skip-to-pack-btn').click();
  await page.getByTestId('toggle-slot-editor-btn').click();
  const caption = page.getByLabel('Caption for #1', { exact:true });
  await caption.fill('Stay up late');
  signedIn = true;
  await page.goto(new URL('/packs', origin).href);
  const guest = () => page.evaluate(key => sessionStorage.getItem(key), studioDraftKey(null));
  const before = await guest();
  assert.equal(JSON.parse(before).slots[0].caption, 'Stay up late');
  await page.getByRole('button', { name:'Remix', exact:true }).click();
  assert.equal(await caption.inputValue(), 'Puppy 0');
  await page.goto(new URL('/packs', origin).href);
  assert.ok((await guest()) === before, 'Remix must not replace or remove the guest draft');
  await page.getByRole('button', { name:'Sign Out', exact:true }).click();
  await page.locator('header a[href$="/auth"]').waitFor();
  await page.goto(new URL('/studio', origin).href);
  assert.equal(await caption.inputValue(), 'Stay up late');
  await page.getByTestId('stepper-step-1').click();
  assert.equal(await page.locator('#studio-prompt').inputValue(), 'Guest owl');
});

test('studio keeps separate drafts through sign-out, guest editing and switching accounts', async suite => {
  const page = await browserFixture(suite);
  let activeUser = user;
  await page.route('**/api/auth/get-session*', route => route.fulfill({
    json:activeUser ? { user:activeUser, session:{ userId:activeUser.id } } : null,
  }));
  await page.route('**/api/auth/sign-out', route => {
    activeUser = null;
    return route.fulfill({json:{ success:true }});
  });
  const prompt = page.locator('#studio-prompt');
  const other = { ...user, id:'second-author', name:'Second Author' };
  const openAs = async (author, expected) => {
    activeUser = author;
    await page.reload();
    await prompt.waitFor();
    assert.equal(await prompt.inputValue(), expected);
  };
  await page.goto(new URL('/en/studio', origin).href);
  await prompt.fill('First author cat');
  await page.getByRole('button', {name:'Sign Out', exact:true}).click();
  await page.locator('header a[href$="/auth"]').waitFor();
  await prompt.waitFor();
  assert.equal(await prompt.inputValue(), '', 'Signing out must start a guest workspace');
  await openAs(user, 'First author cat');
  await openAs(other, '');
  await prompt.fill('Second author dog');
  await openAs(user, 'First author cat');
  await openAs(other, 'Second author dog');
  await openAs(null, '');
  await prompt.fill('Guest owl');
  await openAs({ ...user, id:'third-author' }, 'Guest owl');
  await openAs(user, 'First author cat');
  await openAs(other, 'Second author dog');
});

for (const asGuest of [false, true]) {
  test(`unread Studio draft is protected during ${asGuest ? 'temporary guest editing' : 'author retry'}`, async suite => {
    const page = await browserFixture(suite);
    if (asGuest) await page.route('**/api/auth/get-session*', route => route.fulfill({json:null}));
    const owner = asGuest ? null : user.id;
    const key = studioDraftKey(owner);
    const original = JSON.stringify({ownerUserId:owner, userPrompt:'Saved owl', workflowStep:1});
    await page.addInitScript(({key, original}) => {
      const getItem = Storage.prototype.getItem;
      sessionStorage.setItem(key, original);
      window.blockDraftRead = true;
      Storage.prototype.getItem = function(name) {
        if (this === sessionStorage && name === key && window.blockDraftRead) {
          throw new DOMException('Unavailable', 'SecurityError');
        }
        return getItem.call(this, name);
      };
    }, {key, original});
    await page.goto(new URL('/en/studio', origin).href);
    await page.getByRole('alert').filter({hasText:'Could not read'}).waitFor({timeout:5000});
    const retry = page.getByRole('button', {name:'Retry', exact:true});
    await retry.click();
    const temporary = page.getByRole('button', {name:'Use a temporary draft'});
    await temporary.waitFor();
    const prompt = page.locator('#studio-prompt');
    assert.equal(await prompt.count(), 0);
    const flush = () => page.evaluate(key => {
      window.dispatchEvent(new Event('pagehide'));
      return sessionStorage.getItem(key);
    }, key);
    await page.evaluate(() => { window.blockDraftRead = false; });
    assert.equal(await flush(), original);
    if (!asGuest) {
      await retry.click();
      assert.equal(await prompt.inputValue(), 'Saved owl');
      await prompt.fill('Edited owl');
      await page.waitForFunction(key => JSON.parse(sessionStorage.getItem(key)).userPrompt === 'Edited owl', key);
      assert.equal(JSON.parse(await flush()).userPrompt, 'Edited owl');
      return;
    }
    await temporary.click();
    await page.getByRole('status').filter({hasText:'Temporary draft'}).waitFor();
    await prompt.fill('Temporary fox');
    await page.locator('input[type="file"]').first().setInputFiles({
      name:'sample.png', mimeType:'image/png', buffer:Buffer.from('guest'),
    });
    await page.getByText('Please sign in before uploading photos').waitFor();
    assert.equal(await page.getByText(/draft (is )?saved/i).count(), 0);
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', {cancelable:true}))), false);
    assert.equal(await flush(), original);
  });
}

for (const asGuest of [false, true]) {
  test(`failed Studio draft writes protect the latest ${asGuest ? 'guest' : 'author'} edits until saved`, async suite => {
    const page = await browserFixture(suite);
    if (asGuest) await page.route('**/api/auth/get-session*', route => route.fulfill({json:null}));
    const key = studioDraftKey(asGuest ? null : user.id);
    await page.addInitScript(key => {
      const save = Storage.prototype.setItem;
      window.rejectDraft = false;
      window.rejectedWrites = 0;
      Storage.prototype.setItem = function(name, value) {
        if (this === sessionStorage && name === key && window.rejectDraft) {
          window.rejectedWrites++;
          throw new DOMException('Full', 'QuotaExceededError');
        }
        save.call(this, name, value);
      };
    }, key);
    await page.goto(new URL('/en/studio', origin).href);
    const prompt = page.locator('#studio-prompt');
    const warning = page.getByRole('alert').filter({hasText:'Could not save your changes'});
    const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable:true})));
    const saved = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).userPrompt, key);
    await prompt.fill('Original owl');
    assert.equal(await guarded(), false);
    assert.equal(await saved(), 'Original owl');
    await page.evaluate(() => { window.rejectDraft = true; });
    await prompt.fill('Edited owl');
    if (asGuest) {
      await page.locator('input[type="file"]').first().setInputFiles({
        name:'sample.png', mimeType:'image/png', buffer:Buffer.from('guest'),
      });
      await page.getByText('Please sign in before uploading photos').waitFor({timeout:5000});
      assert.equal(await page.getByText(/draft (is )?saved/i).count(), 0);
    } else {
      // The first failure may occur on exit before the autosave timer fires.
      assert.equal(await guarded(), true);
    }
    await warning.waitFor({timeout:5000});
    assert.equal(await guarded(), true);
    assert.equal(await saved(), 'Original owl');
    const retry = warning.getByRole('button', {name:'Retry', exact:true});
    const rejected = await page.evaluate(() => window.rejectedWrites);
    await retry.click();
    assert.ok(await page.evaluate(() => window.rejectedWrites) > rejected);
    assert.equal(await prompt.inputValue(), 'Edited owl');
    if (!asGuest) {
      const previous = await page.evaluate(() => window.rejectedWrites);
      await prompt.fill('Latest owl');
      await page.waitForFunction(previous => window.rejectedWrites > previous, previous);
    }
    await page.evaluate(() => { window.rejectDraft = false; });
    if (asGuest) await prompt.fill('Latest owl');
    else await retry.click();
    await warning.waitFor({state:'hidden', timeout:5000});
    assert.equal(await saved(), 'Latest owl');
    assert.equal(await guarded(), false);
    await page.reload();
    assert.equal(await prompt.inputValue(), 'Latest owl');
  });
}

test('studio preserves draft photos and the locked look until previews can be restored', async suite => {
  const page = await browserFixture(suite);
  const key = 'stickerjam_studio_draft_v1';
  const photo = new URL(`/media/refs/${user.id}/11111111-2222-4333-8444-555555555555.jpg`, origin).href;
  const anchor = new URL(`/media/refs/${user.id}/11111111-2222-4333-8444-666666666666.webp`, origin).href;
  const draft = {
    ownerUserId: user.id, userPrompt: 'cat', styleId: 'flat-vector', themeId: 'daily-essentials',
    references: [{ url: photo, mimeType: 'image/jpeg', role: 'pet' }],
    lockedAnchor: { url: anchor, mimeType: 'image/webp', styleId: 'flat-vector' },
  };
  await page.addInitScript(({key, draft}) => sessionStorage.setItem(key, JSON.stringify(draft)), {key, draft});
  const requests = [];
  await page.route('**/api/uploads/preview', route => {
    const {urls} = route.request().postDataJSON();
    requests.push(urls);
    if (requests.length === 1) return route.fulfill({status:503, json:{}});
    if (requests.length === 2) return route.fulfill({json:{items:null}});
    return route.fulfill({json:{items:urls.map(url => ({url, previewUrl:new URL('/media/fixture.png',origin).href}))}});
  });
  await page.goto(new URL('/studio', origin).href);
  const retry = page.getByRole('button', {name:'Retry', exact:true});
  for (let attempt = 0; attempt < 2; attempt++) {
    await retry.waitFor({timeout:5000});
    const saved = await page.evaluate(key => {
      window.dispatchEvent(new Event('pagehide'));
      return JSON.parse(sessionStorage.getItem(key));
    }, key);
    assert.deepEqual(saved.references, draft.references);
    assert.deepEqual(saved.lockedAnchor, draft.lockedAnchor);
    assert.equal(await page.getByTestId('studio-stage-1').count(), 0);
    await Promise.all([page.waitForResponse('**/api/uploads/preview'), retry.click()]);
  }
  await page.getByTestId('studio-stage-1').waitFor();
  assert.equal(await page.locator('select:has(option[value="pet"])').inputValue(), 'pet');
  assert.deepEqual(requests, Array.from({length:3}, () => [photo, anchor]));
});

async function openLookbook(suite, { locale = 'en', refineCost = 2, lookMetadata } = {}) {
  const exploreRequests = [];
  const packRequests = [];
  const lookIds = [];
  const anchorUrl = new URL(`/media/refs/${user.id}/anchor-fixture.webp`, origin).href;

  const page = await browserFixture(suite, (route, pack) => {
    const body = route.request().postDataJSON();
    packRequests.push(body);
    const creditsCost = packRequests.length === 1 ? 8 : 10;
    return route.fulfill({
      status: 201,
      json: {
        ...packReceipt({ ...pack, gridSize: body.gridSize, themeId: body.themeId, creditsCost }, packRequests.length === 1 ? 88 : 78),
        creditsCost,
        rebateApplied: 10 - creditsCost,
      },
    });
  });

  // Build a crisp 2x2 PNG sheet and 1x1 refined PNG on a canvas
  const lookSheetPng = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const ctx = c.getContext('2d');
    const colors = ['#FFB703', '#FF8FAB', '#8ECAE6', '#2EC4B6'];
    colors.forEach((color, idx) => {
      const col = idx % 2, row = Math.floor(idx / 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(col * 128, row * 128, 128, 128);
      ctx.fillStyle = color;
      ctx.fillRect(col * 128 + 24, row * 128 + 24, 80, 80);
    });
    return c.toDataURL('image/png').split(',')[1];
  });

  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'POST' && url.pathname === '/api/characters/explore') {
      const body = req.postDataJSON();
      exploreRequests.push(body);
      const isRefine = body.mode === 'single_refine';
      const id = await derivePackIdFromRequest(user.id, body.clientRequestId);
      lookIds.push(id);
      const cost = isRefine ? refineCost : 2;
      return route.fulfill({
        status: 201,
        json: {
          lookId: id,
          mode: body.mode,
          styleId: body.styleId,
          candidateStyleIds: body.candidateStyleIds ?? [body.styleId],
          sheetImageUrl: new URL(`/media/looks/${user.id}/${id}/sheet.png?signature=initial`, origin).href,
          canonicalSheetUrl: new URL(`/media/looks/${user.id}/${id}/sheet.png`, origin).href,
          mimeType: 'image/png',
          creditsCost: cost,
          rebateEligible: true,
          rebateAmount: cost,
          remainingBalance: (isRefine ? 98 : 100) - cost,
          ...lookMetadata?.(body),
        },
      });
    }
    if (req.method() === 'GET' && url.pathname.startsWith(`/media/looks/${user.id}/`)) {
      return route.fulfill({ contentType: 'image/png', body: Buffer.from(lookSheetPng, 'base64') });
    }
    if (req.method() === 'POST' && url.pathname === '/api/uploads/presign') {
      return route.fulfill({
        json: {
          mode: 'r2',
          uploadUrl: new URL('/media/fixture-anchor-put', origin).href,
          url: anchorUrl,
          objectUrl: anchorUrl,
          previewUrl: `${anchorUrl}?signature=fixture`,
        },
      });
    }
    if (req.method() === 'PUT' && url.pathname === '/media/fixture-anchor-put') {
      return route.fulfill({ status: 201, body: '' });
    }
    if (req.method() === 'GET' && url.pathname === `/media/refs/${user.id}/anchor-fixture.webp`) {
      return route.fulfill({ contentType: 'image/png', body: Buffer.from(lookSheetPng, 'base64') });
    }
    return route.fallback();
  });

  await page.goto(new URL('/' + locale + '/studio', origin).href);
  await page.getByTestId('studio-stage-1').waitFor();
  await page.locator('#studio-prompt').fill('Orange tabby cat with knit scarf');
  await page.getByTestId('step1-next-btn').click();
  await page.getByTestId('character-lookbook-panel').waitFor();
  return { page, exploreRequests, packRequests, lookIds, anchorUrl };
}

test('studio keeps the original refinement after an author change', async suite => {
  const { page, lookIds } = await openLookbook(suite);
  await page.route('**/api/uploads/preview', route => route.fulfill({
    json:{ items:route.request().postDataJSON().urls.map(url => ({ url, previewUrl:url + '?signature=fresh' })) },
  }));
  await page.getByTestId('generate-look-btn').click();
  await page.getByTestId('look-candidate-1').click();
  await page.getByTestId('toggle-refine-look-btn').click();
  const instruction = page.getByTestId('look-refine-panel').locator('input');
  await instruction.fill('Keep the scarf');
  const attempts = [];
  await page.route('**/api/characters/explore', route => {
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ status:409, json:{ code:'ACCOUNT_CHANGED' } });
  });
  await page.getByTestId('submit-refine-look-btn').click();
  await page.getByRole('alert').filter({ hasText:/Your account has changed/ }).first().waitFor({ timeout:5000 });
  assert.equal(await instruction.inputValue(), 'Keep the scarf');
  assert.deepEqual(attempts.map(body => [body.mode, body.expectedUserId]), [['single_refine', user.id]]);
  await page.reload();
  await instruction.waitFor({ timeout:5000 });
  assert.equal(await instruction.inputValue(), 'Keep the scarf');
  const draft = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), studioDraftKey(user.id));
  assert.deepEqual(draft.lookHistory.map(look => look.lookId), [lookIds[0]]);
  assert.equal(draft.lookRefinements[0].submittedLookId, undefined);
  assert.equal(attempts.length, 1);
});

test('studio remembers an incomplete manual style selection, its order and the preview mode', async suite => {
  const { page, exploreRequests } = await openLookbook(suite);
  const panel = page.getByTestId('character-lookbook-panel');
  const preview = page.getByTestId('generate-look-btn');
  const compare = page.getByTestId('look-mode-style-compare');
  const variants = page.getByTestId('look-mode-variant-takes');
  const customize = panel.getByRole('button', { name:'Customize 4 Styles' });
  const done = panel.getByRole('button', { name:'Done', exact:true });
  const styles = panel.getByRole('listitem');
  await customize.click();
  await panel.getByRole('button', { name:/Low-Poly 3D/ }).click();
  await panel.getByRole('button', { name:/Photo Cutout$/, pressed:true }).click();
  const manual = await styles.allTextContents();
  assert.equal(manual.length, 3);
  await page.getByTestId('step2-back-btn').click();
  await page.getByTestId('step1-next-btn').click();
  await compare.waitFor();
  assert.deepEqual(await styles.allTextContents(), manual);
  assert.equal(await done.getAttribute('aria-expanded'), 'true');
  assert.equal(await preview.isEnabled(), false);
  await variants.click();
  await page.reload();
  await variants.waitFor();
  assert.equal(await variants.getAttribute('aria-pressed'), 'true');
  assert.equal(await preview.isEnabled(), true);
  await compare.click();
  assert.deepEqual(await styles.allTextContents(), manual);
  assert.equal(await preview.isEnabled(), false);
  await panel.getByRole('button', { name:/Flat Vector Sticker/ }).click();
  await done.click();
  const ready = await styles.allTextContents();
  await page.reload();
  await customize.waitFor();
  assert.deepEqual(await styles.allTextContents(), ready);
  assert.equal(exploreRequests.length, 0);
  await preview.click();
  await page.getByTestId('look-candidate-3').waitFor();
  assert.equal(exploreRequests.length, 1);
  assert.deepEqual(exploreRequests[0].candidateStyleIds, ['y2k-glossy','chibi-handdrawn','low-poly-3d','flat-vector']);

  await page.route('**/api/uploads/preview', route => route.fulfill({
    json:{ items:route.request().postDataJSON().urls.map(url => ({ url, previewUrl:url })) },
  }));
  await panel.getByRole('button', { name:'Try Another Look' }).click();
  await variants.click();
  await page.reload();
  await variants.waitFor({ timeout:5000 });
  assert.equal(await variants.getAttribute('aria-pressed'), 'true');
  assert.equal(exploreRequests.length, 1);
});

test('studio only bills a custom comparison after all four styles are selected', async suite => {
  const { page, exploreRequests } = await openLookbook(suite);
  const panel = page.getByTestId('character-lookbook-panel');
  const preview = page.getByTestId('generate-look-btn');
  const compare = page.getByTestId('look-mode-style-compare');
  const variants = page.getByTestId('look-mode-variant-takes');
  const customize = panel.getByRole('button', { name:'Customize 4 Styles' });
  const removed = panel.getByRole('button', { name:/Chibi Hand-Drawn/ });
  const help = panel.getByText('Select 4 styles to start the preview.');
  assert.equal(await preview.isEnabled(), true);
  await customize.click();
  await removed.click();
  assert.equal(await preview.isDisabled(), true);
  assert.equal(await removed.getAttribute('aria-pressed'), 'false');
  const done = panel.getByRole('button', { name:'Done', exact:true });
  assert.equal(await done.getAttribute('aria-expanded'), 'true');
  await done.click();
  assert.equal(await customize.getAttribute('aria-expanded'), 'false');
  assert.equal(await help.isVisible(), true);
  assert.equal(await preview.getAttribute('aria-describedby'), await help.getAttribute('id'));

  await variants.click();
  assert.equal(await variants.getAttribute('aria-pressed'), 'true');
  assert.equal(await compare.getAttribute('aria-pressed'), 'false');
  assert.equal(await preview.isEnabled(), true);
  assert.equal(await help.count(), 0);
  await compare.click();
  assert.equal(await preview.isDisabled(), true);
  await customize.click();
  const replacement = panel.getByRole('button', { name:/Low-Poly 3D/ });
  await replacement.press('Enter');
  assert.equal(await replacement.getAttribute('aria-pressed'), 'true');
  assert.equal(await help.count(), 0);
  assert.equal(exploreRequests.length, 0);
  const shown = await panel.getByRole('listitem').allTextContents();
  assert.equal(shown.length, 4);
  await preview.click();
  await page.getByTestId('look-candidate-3').waitFor();
  assert.equal(exploreRequests.length, 1);
  const { candidateStyleIds } = exploreRequests[0];
  assert.equal(new Set(candidateStyleIds).size, 4);
  assert.ok(!candidateStyleIds.includes('chibi-handdrawn'));
  assert.equal(candidateStyleIds[3], 'low-poly-3d');
  for (const [i, selection] of shown.entries()) {
    const label = await page.getByTestId('look-candidate-' + i).locator('img').getAttribute('alt');
    assert.ok(selection.endsWith(label), 'keep the displayed order in the paid preview');
  }
});

test('studio keeps the selected badge off the artwork and full candidate names visible', async suite => {
  const { page, exploreRequests, packRequests } = await openLookbook(suite);
  await page.getByTestId('generate-look-btn').click();
  await page.getByTestId('look-candidate-3').waitFor();
  const cards = page.locator('[data-testid^="look-candidate-"]');
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, size, columns] of [[1280, 100, 4], [640, 100, 2], [390, 100, 2], [320, 200, 1]]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(size => { document.documentElement.style.fontSize = size + '%'; }, size);
    const positions = await cards.evaluateAll(items => items.map(card => card.offsetLeft));
    assert.equal(new Set(positions).size, columns);
    const heights = await cards.evaluateAll(items => items.map(card => card.offsetHeight));
    for (const index of [1, 3, 2, 0]) {
      const card = cards.nth(index);
      await card.press('Enter');
      assert.equal(await card.getAttribute('aria-pressed'), 'true');
      assert.equal(await cards.and(page.locator('[aria-pressed=true]')).count(), 1);
      const name = await card.locator('img').getAttribute('alt');
      assert.equal(await card.getAttribute('aria-label'), name);
      const label = card.getByText(name, { exact: true });
      assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1), name);
      const image = await card.locator('img').boundingBox();
      const selected = await card.getByText('Selected', { exact: true }).boundingBox();
      const box = await card.boundingBox();
      assert.ok(Math.abs(image.width - image.height) <= 1);
      assert.ok(selected.y >= image.y + image.height - 1);
      assert.ok(selected.x >= box.x && selected.x + selected.width <= box.x + box.width + 1);
      assert.ok(selected.y + selected.height <= box.y + box.height + 1);
      assert.deepEqual(await cards.evaluateAll(items => items.map(card => card.offsetHeight)), heights);
    }
  }
  assert.equal(exploreRequests.length, 1);
  assert.equal(packRequests.length, 0);
});

for (const variants of [false, true]) {
  test('studio keeps the submitted ' + (variants ? 'variants' : 'styles') + ' when a receipt echoes a different layout', async suite => {
    const { page, exploreRequests, packRequests, lookIds } = await openLookbook(suite, {
      lookMetadata:body => ({
        mode:body.mode === 'single_refine' ? 'style_grid_2x2' : 'single_refine',
        candidateStyleIds:[], styleId:'wrong-style',
      }),
    });
    await page.route('**/api/uploads/preview', route => route.fulfill({
      json:{ items:route.request().postDataJSON().urls.map(url => ({ url, previewUrl:url + '?signature=fresh' })) },
    }));
    const candidates = page.locator('[data-testid^="look-candidate-"]');
    if (variants) await page.getByTestId('look-mode-variant-takes').click();
    await page.getByTestId('generate-look-btn').click();
    await page.getByTestId('look-review-stage').waitFor();
    assert.equal(await candidates.count(), 4);
    assert.equal(exploreRequests[0].mode, variants ? 'variant_grid_2x2' : 'style_grid_2x2');
    const expectedStyle = variants ? exploreRequests[0].styleId : exploreRequests[0].candidateStyleIds[2];
    await page.getByTestId('look-candidate-2').click();
    await page.reload();
    await page.getByTestId('look-candidate-2').waitFor({ timeout:5000 });
    assert.equal(await page.getByTestId('look-candidate-2').getAttribute('aria-pressed'), 'true');
    await page.getByTestId('toggle-refine-look-btn').click();
    await page.getByRole('button', { name:'Bigger eyes', exact:true }).click();
    await page.getByTestId('submit-refine-look-btn').click();
    await page.getByText('Review Your Refined Look').waitFor({ timeout:5000 });
    assert.equal(await candidates.count(), 1);
    assert.equal(exploreRequests[1].styleId, expectedStyle);
    await page.reload();
    await page.getByText('Review Your Refined Look').waitFor({ timeout:5000 });
    assert.equal(await candidates.count(), 1);
    await page.getByTestId('lock-look-btn').click();
    await page.getByRole('button', { name:/Generate HD Pack \(8 Credits\)/ }).click();
    await page.getByTestId('generation-complete').waitFor();
    assert.equal(exploreRequests.length, 2);
    assert.equal(packRequests.length, 1);
    assert.equal(packRequests[0].styleId, expectedStyle);
    assert.equal(packRequests[0].rebateLookId, lookIds[0]);
  });
}

for (const [field, value] of Object.entries({
  remainingBalance:-10, creditsCost:99, rebateEligible:'false', rebateAmount:2.5,
})) {
  test('studio checks the original look before applying a receipt with invalid ' + field, async suite => {
    const { page, exploreRequests, lookIds } = await openLookbook(suite, {
      lookMetadata:() => ({ [field]:value }),
    });
    const reads = [];
    const balance = page.getByTestId('studio-credit-balance');
    await page.route('**/api/characters/explore?*', route => {
      const req = route.request();
      const lookId = new URL(req.url()).searchParams.get('lookId');
      reads.push([req.method(), lookId]);
      if (reads.length === 1) return route.fulfill({ status:202, json:{ lookId, status:'PENDING' } });
      const sheet = new URL('/media/looks/' + user.id + '/' + lookId + '/sheet.png', origin).href;
      return route.fulfill({ json:{
        lookId, status:'COMPLETED', canonicalSheetUrl:sheet, sheetImageUrl:sheet + '?signature=fresh',
        remainingBalance:98, rebateAmount:field === 'creditsCost' ? 0 : 2,
      } });
    });
    await page.getByTestId('generate-look-btn').click();
    const review = page.getByTestId('character-lookbook-panel');
    await review.getByRole('alert').or(page.getByTestId('look-review-stage')).waitFor();
    assert.deepEqual(reads, [['GET', lookIds[0]]]);
    assert.equal(await balance.innerText(), 'Credits: 100');
    assert.equal(await page.getByTestId('generate-look-btn').count(), 0);
    await review.getByRole('button', { name:'Retry', exact:true }).click();
    await page.getByTestId('look-candidate-0').waitFor();
    assert.equal(await balance.innerText(), 'Credits: 98');
    await page.getByTestId('lock-look-btn').click();
    await page.getByTestId('studio-stage-3').waitFor();
    assert.match(await page.getByTestId('generate-pack-btn').innerText(), field === 'creditsCost' ? /10 Credits/ : /8 Credits/);
    assert.deepEqual(reads, Array(2).fill(['GET', lookIds[0]]));
    assert.equal(exploreRequests.length, 1);
  });
}

test('studio checks a disconnected look across a reload, rejects a mismatched receipt and recovers without a second charge', async suite => {
  const { page, packRequests } = await openLookbook(suite);
  const posts = [], reads = [];
  let lookId;
  await page.route('**/api/characters/explore', async route => {
    const body = route.request().postDataJSON();
    posts.push(body);
    lookId = await derivePackIdFromRequest(user.id, body.clientRequestId);
    return route.abort('connectionreset');
  });
  await page.route('**/api/characters/explore?*', route => {
    const req = route.request();
    reads.push([req.method(), new URL(req.url()).searchParams.get('lookId')]);
    if (reads.length === 1) return route.fulfill({ status:202, json:{ lookId, status:'PENDING' } });
    const sheet = new URL(`/media/looks/${user.id}/${lookId}/sheet.png`, origin).href;
    return route.fulfill({ json:{
      lookId:reads.length === 2 ? id : lookId, status:'COMPLETED', canonicalSheetUrl:sheet,
      sheetImageUrl:(reads.length === 3 ? sheet.replace(lookId, id) : sheet) + '?signature=fresh',
      rebateAmount:2, remainingBalance:reads.length < 4 ? 10 : 98,
    } });
  });
  await page.getByTestId('generate-look-btn').click();
  const alert = page.getByTestId('character-lookbook-panel').getByRole('alert');
  await alert.waitFor({ timeout:5000 });
  assert.match(await alert.innerText(), /status are unconfirmed/);
  assert.equal(await page.getByTestId('generate-look-btn').count(), 0);
  await page.reload();
  await alert.waitFor({ timeout:5000 });
  assert.match(await alert.innerText(), /status are unconfirmed/);
  assert.match(await page.getByTestId('studio-credit-balance').innerText(), /100/);
  await alert.getByRole('button', { name:'Retry' }).click();
  await alert.waitFor();
  assert.match(await page.getByTestId('studio-credit-balance').innerText(), /100/);
  await alert.getByRole('button', { name:'Retry' }).click();
  await page.getByTestId('look-candidate-1').click();
  assert.deepEqual(reads, Array(4).fill(['GET', lookId]));
  assert.match(await page.getByTestId('studio-credit-balance').innerText(), /98/);
  await page.getByTestId('lock-look-btn').click();
  await page.getByRole('button', { name:/Generate HD Pack \(8 Credits\)/ }).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(posts.length, 1);
  assert.equal(packRequests[0].rebateLookId, lookId);
  assert.equal(packRequests[0].styleId, posts[0].candidateStyleIds[1]);
});

test('studio recovers a confirmed refund after a look gateway error without billing again', async suite => {
  const { page } = await openLookbook(suite);
  let posts = 0, reads = 0;
  await page.route('**/api/characters/explore', route => {
    posts++;
    return route.fulfill({ status:524, contentType:'text/html', body:'Gateway timeout' });
  });
  await page.route('**/api/characters/explore?*', route => {
    reads++;
    const lookId = new URL(route.request().url()).searchParams.get('lookId');
    return route.fulfill({ json:{ lookId, status:'REFUNDED', remainingBalance:101 } });
  });
  await page.getByTestId('generate-look-btn').click();
  const panel = page.getByTestId('character-lookbook-panel');
  await panel.getByRole('alert').waitFor({ timeout:5000 });
  assert.match(await panel.getByRole('alert').innerText(), /Credits Auto-Refunded/);
  assert.match(await page.getByTestId('studio-credit-balance').innerText(), /101/);
  assert.equal(await page.getByTestId('generate-look-btn').isEnabled(), true);
  assert.equal(posts, 1);
  assert.equal(reads, 1);
});

test('studio restores the selected paid look on reload, loads other sheets on demand and remembers spent rebates', async suite => {
  const { page, exploreRequests, packRequests, lookIds, anchorUrl } = await openLookbook(suite);
  const sheet = id => new URL(`/media/looks/${user.id}/${id}/sheet.png`, origin).href;
  const previews = [];
  await page.route('**/api/uploads/preview', route => {
    const { urls } = route.request().postDataJSON();
    previews.push(urls);
    if (previews.length === 1) return route.fulfill({ status:503 });
    return route.fulfill({ json:{ items:urls.map(url => ({ url, previewUrl:`${url}?signature=fresh` })) } });
  });
  const review = page.getByTestId('look-review-stage');
  const history = number => review.getByRole('button', { name:`#${number}`, exact:true });
  const candidate = page.getByTestId('look-candidate-2');
  await page.getByTestId('generate-look-btn').click();
  await candidate.click();
  await page.getByTestId('toggle-refine-look-btn').click();
  await page.getByRole('button', { name:'Bigger eyes', exact:true }).click();
  await page.getByTestId('submit-refine-look-btn').click();
  await page.getByText('Review Your Refined Look').waitFor();
  await history(1).click();
  await candidate.click();
  await page.reload();

  const alert = page.getByTestId('character-lookbook-panel').getByRole('alert');
  await alert.waitFor({ timeout:5000 });
  await alert.getByRole('button', { name:'Retry' }).click();
  await candidate.waitFor();
  assert.equal(await candidate.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(previews, [[sheet(lookIds[0])], [sheet(lookIds[0])]]);
  await history(2).click();
  await page.getByText('Review Your Refined Look').waitFor();
  await history(1).click();
  assert.equal(await candidate.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(previews.slice(2), [[sheet(lookIds[1])]]);
  await page.getByTestId('lock-look-btn').click();
  await page.getByRole('button', { name:/Generate HD Pack \(8 Credits\)/ }).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(packRequests[0].styleId, exploreRequests[0].candidateStyleIds[2]);
  assert.equal(packRequests[0].rebateLookId, lookIds[0]);

  await page.getByRole('button', { name:'Create Another' }).click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.reload();
  await page.getByTestId('studio-stage-3').waitFor();
  assert.deepEqual(previews.slice(3), [[anchorUrl]]);
  await page.getByTestId('stepper-step-2').click();
  await page.getByRole('button', { name:'Try Another Look' }).click();
  await candidate.waitFor();
  await page.getByTestId('lock-look-btn').click();
  await page.getByRole('button', { name:/Generate HD Pack \(10 Credits\)/ }).waitFor();
  assert.equal(exploreRequests.length, 2);
  assert.equal(packRequests.length, 1);
});

test('studio retries the paid look image without generating again and keeps its rebate', async suite => {
  const { page, exploreRequests, packRequests, lookIds, anchorUrl } = await openLookbook(suite);
  const panel = page.getByTestId('character-lookbook-panel');
  const reads = [];
  const previews = [];
  await page.route('**/media/looks/**', route => {
    reads.push(route.request().url());
    if (reads.length === 1) return route.fulfill({ status:503 });
    return route.fallback();
  });
  await page.route('**/api/uploads/preview', route => {
    previews.push(route.request().postDataJSON().urls);
    if (previews.length === 1) return route.fulfill({ status:503 });
    return route.fulfill({ json:{ items:[{ url:sheet, previewUrl:refreshed }] } });
  });

  await page.getByTestId('generate-look-btn').click();
  const alert = panel.getByRole('alert');
  await alert.waitFor();
  const sheet = new URL(`/media/looks/${user.id}/${lookIds[0]}/sheet.png`, origin).href;
  const refreshed = `${sheet}?signature=refreshed`;
  assert.match(await alert.innerText(), /without using more credits/i);
  assert.match(await page.getByTestId('studio-credit-balance').innerText(), /98/);
  assert.equal(await page.getByTestId('generate-look-btn').count(), 0);
  const retry = alert.getByRole('button', { name:'Retry' });
  await retry.click();
  await retry.click();
  await page.getByTestId('look-candidate-2').click();
  assert.equal(await alert.count(), 0);
  assert.deepEqual(previews, [[sheet], [sheet]]);
  assert.deepEqual(reads, [`${sheet}?signature=initial`, refreshed]);
  assert.equal(exploreRequests.length, 1);

  await page.getByTestId('lock-look-btn').click();
  await page.getByRole('button', { name:/Generate HD Pack \(8 Credits\)/ }).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(packRequests.length, 1);
  assert.equal(packRequests[0].rebateLookId, lookIds[0]);
  assert.equal(packRequests[0].references[0].url, anchorUrl);
  assert.equal(packRequests[0].styleId, exploreRequests[0].candidateStyleIds[2]);
});

async function selectStudioPhoto(page) {
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    canvas.getContext('2d').fillRect(12, 18, 80, 100);
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('input[type="file"]').first().setInputFiles({
    name:'fixture.png', mimeType:'image/png', buffer:Buffer.from(photo, 'base64'),
  });
}

test('Studio names each photo action and keeps keyboard focus when retrying or removing photos', async suite => {
  const page = await browserFixture(suite);
  await page.setViewportSize({width:320, height:740});
  let attempts = 0;
  await page.route('**/api/uploads/presign', route => {
    attempts++;
    if (attempts <= 2) return route.fulfill({status:503, json:{}});
    const objectUrl = new URL(`/media/refs/${user.id}/photo-${attempts}.webp`, origin).href;
    return route.fulfill({json:{objectUrl, alreadyExists:true}});
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-stage-1').waitFor();
  const card = n => page.getByRole('group', {name:`Reference photo ${n}`, exact:true});
  const remove = n => card(n).getByRole('button', {name:`Remove photo ${n}`, exact:true});
  const role = n => card(n).getByRole('combobox', {name:`Role of photo ${n}`, exact:true});
  const retry = n => card(n).getByRole('button', {name:'Retry', exact:true});
  const focused = control => control.evaluate(node => node === document.activeElement);
  for (const n of [1, 2]) {
    await selectStudioPhoto(page);
    await retry(n).waitFor({timeout:5000});
  }
  await role(2).selectOption('pet');
  await retry(2).press('Enter');
  await retry(2).waitFor({state:'hidden'});
  assert.equal(await focused(role(2)), true);
  assert.equal(await retry(1).count(), 1);
  await remove(1).press('Enter');
  assert.equal(await focused(role(1)), true);
  assert.equal(await role(1).inputValue(), 'pet');
  assert.equal(await card(2).count(), 0);
  await selectStudioPhoto(page);
  await remove(2).press('Space');
  assert.equal(await focused(role(1)), true);
  await remove(1).press('Enter');
  assert.equal(await focused(page.getByRole('button', {name:'Add Photo', exact:true})), true);
  assert.equal(await card(1).count(), 0);
});

test('Studio protects local reference photos until an explicit retry succeeds or the photo is removed', async suite => {
  const page = await browserFixture(suite);
  const key = studioDraftKey(user.id);
  const objectUrl = new URL(`/media/refs/${user.id}/saved.webp`, origin).href;
  const release = Promise.withResolvers();
  let attempts = 0;
  await page.route('**/api/uploads/presign', async route => {
    attempts++;
    if (attempts !== 2) return route.fulfill({status:503, json:{}});
    await release.promise;
    return route.fulfill({json:{objectUrl, alreadyExists:true}});
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-stage-1').waitFor();
  const guarded = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', {cancelable:true})));
  const stored = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)).references ?? [], key);
  const warning = page.getByRole('status').filter({hasText:'Photos that haven’t finished uploading'});
  const retry = page.getByRole('button', {name:'Retry', exact:true});
  const failure = page.getByRole('alert').filter({hasText:'Failed to upload reference image'});
  const missing = page.getByRole('alert').filter({hasText:'Please enter a character description'});
  const uploading = page.getByRole('alert').filter({hasText:'Reference photos are still uploading'});
  await page.getByTestId('step1-next-btn').press('Enter');
  await missing.waitFor();
  assert.equal(await guarded(), false);
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(done, type, quality) {
      if (type !== 'image/webp') return encode.call(this, done, type, quality);
      HTMLCanvasElement.prototype.toBlob = encode;
      encode.call(this, blob => { window.finishPhoto = () => done(blob); }, type, quality);
    };
  });
  await selectStudioPhoto(page);
  await page.waitForFunction(() => !!window.finishPhoto);
  assert.equal(await missing.count(), 0);
  await page.getByTestId('stepper-step-2').press('Enter');
  await uploading.waitFor();
  assert.ok(await uploading.evaluate(el => el === document.activeElement));
  await page.locator('#studio-prompt').fill('A blue kitten');
  assert.ok(await uploading.isVisible());
  assert.equal(await guarded(), true);
  assert.equal(await warning.isVisible(), true);
  assert.deepEqual(await stored(), []);
  await page.evaluate(() => window.finishPhoto());
  await failure.waitFor();
  assert.equal(await uploading.count(), 0);
  assert.ok(await page.locator('#studio-prompt').evaluate(el => el === document.activeElement));
  assert.equal(await guarded(), true);
  assert.deepEqual(await stored(), []);
  try {
    await Promise.all([page.waitForRequest('**/api/uploads/presign'), retry.click()]);
    assert.equal(await guarded(), true);
    assert.equal(await page.getByTestId('step1-skip-to-pack-btn').isDisabled(), true);
    await page.getByTestId('stepper-step-3').click();
    await uploading.waitFor();
    assert.ok(await page.getByTestId('studio-stage-1').isVisible());
  } finally {
    release.resolve();
  }
  await warning.waitFor({state:'hidden'});
  assert.equal(await uploading.count(), 0);
  const photoRole = page.getByRole('combobox', {name:'Role of photo 1', exact:true});
  assert.ok(await photoRole.evaluate(el => el === document.activeElement));
  assert.equal(await failure.count(), 0);
  assert.equal(await guarded(), false);
  assert.equal((await stored())[0].url, objectUrl);
  await selectStudioPhoto(page);
  await failure.waitFor();
  assert.equal(await guarded(), true);
  const photos = page.getByRole('img', {name:'Reference photo', exact:true});
  await photos.last().locator('..').getByRole('button').click();
  await warning.waitFor({state:'hidden'});
  assert.equal(await failure.count(), 0);
  assert.equal(await guarded(), false);
  assert.equal(await photos.count(), 1);
  assert.equal((await stored())[0].url, objectUrl);
  assert.equal(attempts, 3);
});

test('Studio retries an unconfirmed photo upload before submitting the pack', async suite => {
  const requests = [], presigns = [], puts = [];
  const page = await browserFixture(suite, (route, pack) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({status:201, json:packReceipt(pack, 90)});
  });
  const objectUrl = new URL(`/media/refs/${user.id}/photo.webp`, origin).href;
  const uploadUrl = new URL('/media/fixture-photo-put', origin).href;
  await page.route('**/api/uploads/presign', route => {
    presigns.push(route.request().postDataJSON());
    return route.fulfill({json:{objectUrl, alreadyExists:false, uploadUrl:presigns.length === 1 ? null : uploadUrl}});
  });
  await page.route(uploadUrl, route => {
    puts.push([route.request().method(), route.request().postDataBuffer().length]);
    return route.fulfill({status:puts.length === 1 ? 503 : 409});
  });
  await page.goto(new URL('/en/studio', origin).href);
  await page.getByTestId('studio-stage-1').waitFor();
  await selectStudioPhoto(page);
  const alert = page.getByRole('alert').filter({hasText:'Failed to upload reference image'});
  await alert.waitFor({timeout:5000});
  await page.getByRole('img', {name:'Reference photo', exact:true}).waitFor();
  assert.equal(await page.evaluate(key => {
    window.dispatchEvent(new Event('pagehide'));
    return JSON.parse(sessionStorage.getItem(key)).references;
  }, studioDraftKey(user.id)), undefined);
  await page.getByTestId('step1-skip-to-pack-btn').click();
  const generate = page.getByTestId('generate-pack-btn');
  await Promise.all([page.waitForResponse(uploadUrl), generate.click()]);
  await alert.waitFor();
  assert.equal(requests.length, 0);
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.deepEqual(presigns, [presigns[0], presigns[0], presigns[0]]);
  assert.deepEqual(puts, [['PUT', presigns[0].fileSize], ['PUT', presigns[0].fileSize]]);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].references, [{url:objectUrl, role:'character', mimeType:presigns[0].contentType}]);
});

for (const stage of ['presign','PUT']) {
  test('Studio releases a stalled photo ' + stage + ' without persisting its URL', async suite => {
    const page = await browserFixture(suite);
    await installDeadlineClock(page);
    const key = studioDraftKey(user.id);
    const objectUrl = new URL(`/media/refs/${user.id}/stalled.webp`, origin).href;
    const uploadUrl = new URL('/media/fixture-put', origin).href;
    const release = Promise.withResolvers();
    const sign = Promise.withResolvers();
    let puts = 0;
    await page.route('**/api/uploads/presign', async route => {
      await sign.promise;
      return route.fulfill({json:{objectUrl, uploadUrl, alreadyExists:false}});
    });
    await page.route(uploadUrl, async route => {
      puts++;
      await release.promise;
      return route.fulfill({status:201});
    });
    await page.goto(new URL('/en/studio', origin).href);
    await page.getByTestId('studio-stage-1').waitFor();
    try {
      await Promise.all([page.waitForRequest('**/api/uploads/presign'), selectStudioPhoto(page)]);
      await page.clock.fastForward(30_000);
      if (stage === 'PUT') {
        const put = page.waitForRequest(uploadUrl, {timeout:5000});
        sign.resolve();
        await put;
      }
      assert.equal(await page.getByRole('main').getByRole('alert').count(), 0);
      await page.clock.fastForward(30_100);
      await page.getByRole('alert').filter({hasText:'Failed to upload reference image'}).waitFor({timeout:5000});
      assert.equal(await page.getByTestId('step1-skip-to-pack-btn').isEnabled(), true);
      assert.equal(await page.getByRole('img', {name:'Reference photo', exact:true}).count(), 1);
      assert.equal(puts, stage === 'PUT' ? 1 : 0);
      const saved = await page.evaluate(key => {
        window.dispatchEvent(new Event('pagehide'));
        return JSON.parse(sessionStorage.getItem(key));
      }, key);
      assert.equal(saved.references, undefined);
    } finally {
      sign.resolve();
      release.resolve();
    }
  });
}

test('Studio requires an upload target or confirmed existing object before locking a look', async suite => {
  const { page, anchorUrl, exploreRequests, packRequests } = await openLookbook(suite);
  const panel = page.getByTestId('character-lookbook-panel');
  const lock = page.getByTestId('lock-look-btn');
  const replies = [
    {objectUrl:anchorUrl, alreadyExists:false},
    {objectUrl:anchorUrl, alreadyExists:'true', uploadUrl:null},
    {objectUrl:anchorUrl, alreadyExists:true, uploadUrl:null},
  ];
  let attempts = 0;
  await page.route('**/api/uploads/presign', route => route.fulfill({json:replies[attempts++]}));
  await page.getByTestId('generate-look-btn').click();
  await page.getByTestId('look-candidate-1').click();
  for (let i = 0; i < 2; i++) {
    await Promise.all([page.waitForResponse('**/api/uploads/presign'), lock.click()]);
    await panel.getByRole('alert').waitFor({timeout:5000});
    assert.equal(await page.getByTestId('studio-stage-3').count(), 0);
    assert.equal(await lock.isEnabled(), true);
    assert.equal(packRequests.length, 0);
  }
  await lock.click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(attempts, 3);
  assert.equal(exploreRequests.length, 1);
  assert.equal(packRequests.length, 1);
  assert.equal(packRequests[0].references[0].url, anchorUrl);
});

test('studio waits for a preview or lock before allowing other actions and can retry a failed lock', async suite => {
  const { page, exploreRequests, packRequests, anchorUrl } = await openLookbook(suite);
  const panel = page.getByTestId('character-lookbook-panel');
  const lock = page.getByTestId('lock-look-btn');
  const continueStep = page.getByTestId('stepper-step-3');

  async function checkBusy() {
    for (const id of ['stepper-step-1', 'stepper-step-2', 'stepper-step-3',
      'skip-lookbook-btn', 'step2-back-btn', 'step2-next-btn']) {
      assert.equal(await page.getByTestId(id).isDisabled(), true, id);
    }
    assert.equal(await page.getByRole('button', { name:'Edit Character' }).isDisabled(), true);
    await continueStep.evaluate(button => button.click());
    assert.equal(await panel.isVisible(), true);
    assert.equal(await page.getByTestId('generate-pack-btn').count(), 0);
    assert.equal(packRequests.length, 0);
  }

  const preview = Promise.withResolvers();
  await page.route('**/api/characters/explore', async route => {
    await preview.promise;
    return route.fallback();
  }, { times:1 });
  try {
    await Promise.all([page.waitForRequest('**/api/characters/explore'), page.getByTestId('generate-look-btn').click()]);
    await checkBusy();
  } finally {
    preview.resolve();
  }

  await page.getByTestId('look-candidate-1').click();
  await page.getByTestId('toggle-refine-look-btn').click();
  const instruction = page.getByTestId('look-refine-panel').locator('input');
  await instruction.fill('Keep this candidate');
  const upload = Promise.withResolvers();
  await page.route('**/media/fixture-anchor-put', async route => {
    await upload.promise;
    return route.fulfill({ status:503 });
  }, { times:1 });
  try {
    await Promise.all([page.waitForRequest('**/media/fixture-anchor-put'), lock.click()]);
    await checkBusy();
    for (const id of ['look-candidate-3', 'lock-look-btn', 'toggle-refine-look-btn', 'submit-refine-look-btn']) {
      assert.equal(await page.getByTestId(id).isDisabled(), true, id);
    }
    assert.equal(await instruction.isDisabled(), true);
  } finally {
    upload.resolve();
  }
  await panel.getByRole('alert').waitFor();
  assert.equal(await lock.isEnabled(), true);
  assert.equal(await instruction.inputValue(), 'Keep this candidate');
  await lock.click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByTestId('generate-pack-btn').click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(exploreRequests.length, 1);
  assert.equal(packRequests.length, 1);
  assert.equal(packRequests[0].references[0].url, anchorUrl);
  assert.equal(packRequests[0].references[0].role, 'character_anchor');
  assert.equal(packRequests[0].styleId, exploreRequests[0].candidateStyleIds[1]);
});

test('studio keeps the refinement field, cost and lock action usable with large text', async suite => {
  const { page, exploreRequests, packRequests } = await openLookbook(suite, { locale:'fr' });
  await page.getByTestId('generate-look-btn').click();
  await page.getByTestId('look-candidate-2').click();
  const toggle = page.getByTestId('toggle-refine-look-btn');
  const lock = page.getByTestId('lock-look-btn');
  const submit = page.getByTestId('submit-refine-look-btn');
  const panel = page.getByTestId('look-refine-panel');
  const input = panel.locator('input');
  await toggle.press('Enter');
  await input.fill('Garder la même écharpe');
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);

  for (const [width, size] of [[1280, 100], [640, 175], [320, 200]]) {
    await page.setViewportSize({ width, height:800 });
    await page.evaluate(size => { document.documentElement.style.fontSize = size + '%'; }, size);
    for (const control of [toggle, lock, submit]) {
      assert.ok(await control.evaluate(button => {
        const box = button.getBoundingClientRect();
        const row = button.parentElement.getBoundingClientRect();
        return box.left >= row.left - 1 && box.right <= row.right + 1 &&
          button.scrollWidth <= button.clientWidth + 1 &&
          [...button.querySelectorAll('svg')].every(icon => icon.getBoundingClientRect().width >= 14);
      }), await control.textContent());
    }
    const field = await input.boundingBox();
    const action = await submit.boundingBox();
    assert.ok(field.width >= 120);
    if (width === 1280) assert.ok(field.x + field.width <= action.x);
    else assert.ok(field.y + field.height <= action.y);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.getByTestId('look-candidate-1').press('Enter');
  await page.getByTestId('look-candidate-2').press('Enter');
  assert.equal(await input.inputValue(), 'Garder la même écharpe');
  assert.equal(await submit.isEnabled(), true);
  assert.equal(exploreRequests.length, 1);
  assert.equal(packRequests.length, 0);
});

test('studio keeps unfinished refinements per look and candidate until that result is visible', async suite => {
  const { page, exploreRequests } = await openLookbook(suite);
  await page.route('**/api/uploads/preview', route => route.fulfill({
    json:{ items:route.request().postDataJSON().urls.map(url => ({ url, previewUrl:url + '?signature=fresh' })) },
  }));
  const candidate = n => page.getByTestId('look-candidate-' + n);
  const history = n => page.getByTestId('look-review-stage').getByRole('button', { name:'#' + n, exact:true });
  const toggle = page.getByTestId('toggle-refine-look-btn');
  const instruction = page.getByTestId('look-refine-panel').locator('input');
  const eyes = page.getByRole('button', { name:'Bigger eyes', exact:true });
  const check = async (text, selected) => {
    await instruction.waitFor({ timeout:5000 });
    assert.equal(await instruction.inputValue(), text);
    assert.equal(await eyes.getAttribute('aria-pressed'), String(selected));
  };

  await page.getByTestId('generate-look-btn').click();
  await candidate(2).click();
  await toggle.click();
  await eyes.click();
  await instruction.fill('Keep the scarf');
  await page.getByTestId('step2-back-btn').click();
  await page.getByTestId('step1-next-btn').click();
  await check('Keep the scarf', true);
  await candidate(1).click();
  assert.equal(await instruction.count(), 0);
  await toggle.click();
  await check('', false);
  await instruction.fill('Blue mittens');
  await toggle.click();
  await candidate(2).click();
  await page.reload();
  await check('Keep the scarf', true);
  assert.equal(exploreRequests.length, 1);

  await page.getByTestId('submit-refine-look-btn').click();
  await page.getByText('Review Your Refined Look').waitFor();
  assert.equal(exploreRequests[1].tweakInstruction, 'Keep the scarf');
  assert.deepEqual(exploreRequests[1].quickTweaks, ['bigger-eyes']);
  await toggle.click();
  await instruction.fill('Keep the stripes');
  await page.reload();
  await check('Keep the stripes', false);
  await history(1).click();
  await candidate(2).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.click();
  await check('', false);
  await candidate(1).click();
  assert.equal(await instruction.count(), 0);
  await toggle.click();
  await check('Blue mittens', false);

  // A failed refinement of #1 should reopen its input, even though #2 is newer.
  await page.route('**/api/characters/explore', route => route.abort('connectionreset'), { times:1 });
  await page.route('**/api/characters/explore?*', route => {
    const lookId = new URL(route.request().url()).searchParams.get('lookId');
    return route.fulfill({ json:{ lookId, status:'REFUNDED', remainingBalance:96 } });
  });
  await page.getByTestId('submit-refine-look-btn').click();
  await page.getByText(/Credits Auto-Refunded/).waitFor({ timeout:5000 });
  assert.equal(await history(1).getAttribute('aria-pressed'), 'true');
  await check('Blue mittens', false);
  await history(2).click();
  await check('Keep the stripes', false);
  assert.equal(exploreRequests.length, 2);
});

test('studio keeps the locked look, rebate and actions readable when returning from a 4 × 4 grid', async suite => {
  const { page, exploreRequests, packRequests } = await openLookbook(suite);
  await page.getByTestId('generate-look-btn').click();
  const chosen = page.getByTestId('look-candidate-1');
  await chosen.press('Enter');
  const style = await chosen.getAttribute('aria-label');
  await page.getByTestId('lock-look-btn').click();
  await page.getByRole('button', { name:/4 × 4/ }).press('Enter');
  const back = page.getByTestId('stepper-step-2');
  await back.press('Enter');

  const summary = page.getByTestId('locked-anchor-summary');
  const image = summary.getByRole('img', { name:'Locked character look' });
  const source = await image.getAttribute('src');
  await page.setViewportSize({ width:320, height:640 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.mouse.move(0, 0);
  await image.evaluate(img => img.decode());
  const picture = await image.boundingBox();
  const title = await summary.getByText('Character Look Locked').boundingBox();
  assert.ok(picture.width >= 48 && picture.width === picture.height);
  assert.ok(title.y >= picture.y + picture.height - 1 && title.width >= 100);
  assert.ok(await summary.getByText(style, { exact:true }).isVisible());
  assert.ok(await summary.getByText('-2 cr rebate ready').isVisible());
  assert.ok(await summary.evaluate(card => {
    const bounds = card.getBoundingClientRect();
    return card.scrollWidth <= card.clientWidth + 1 && [...card.querySelectorAll('button, svg')].every(el => {
      const box = el.getBoundingClientRect();
      return box.width >= 12 && box.left >= bounds.left && box.right <= bounds.right;
    });
  }));

  await summary.getByRole('button', { name:'Try Another Look' }).press('Enter');
  await summary.getByRole('button', { name:'Done' }).press('Enter');
  assert.equal(await image.getAttribute('src'), source);
  await summary.getByTestId('lookbook-continue-btn').press('Enter');
  assert.match(await page.getByTestId('generate-pack-btn').textContent(), /13 Credits/);
  await back.press('Enter');
  await summary.getByRole('button', { name:'Clear Lock' }).press('Enter');
  assert.equal(await summary.count(), 0);
  assert.equal(await chosen.getAttribute('aria-pressed'), 'true');
  assert.equal(exploreRequests.length, 1);
  assert.equal(packRequests.length, 0);
});

test('studio honors a closed locked editor and shows a recovered refinement without charging again', async suite => {
  const { page, exploreRequests } = await openLookbook(suite);
  await page.route('**/api/uploads/preview', route => route.fulfill({
    json:{ items:route.request().postDataJSON().urls.map(url => ({ url, previewUrl:url + '?signature=fresh' })) },
  }));
  const summary = page.getByTestId('locked-anchor-summary');
  const reopen = summary.getByRole('button', { name:'Try Another Look' });
  const toggle = page.getByTestId('toggle-refine-look-btn');
  const instruction = page.getByTestId('look-refine-panel').locator('input');
  await page.getByTestId('generate-look-btn').click();
  await page.getByTestId('lock-look-btn').click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByTestId('stepper-step-2').click();
  await reopen.click();
  await toggle.click();
  await instruction.fill('Longer scarf');
  await summary.getByRole('button', { name:'Done' }).click();
  await page.reload();
  await reopen.click({ timeout:5000 });
  await toggle.click();
  assert.equal(await instruction.inputValue(), 'Longer scarf');

  await page.route('**/media/looks/**', route => route.fulfill({ status:503 }), { times:1 });
  await page.getByTestId('submit-refine-look-btn').click();
  await page.getByText(/the preview could not load/).waitFor({ timeout:5000 });
  await page.reload();
  await page.getByText('Review Your Refined Look').waitFor({ timeout:5000 });
  assert.equal(exploreRequests.length, 2);
  assert.equal(await instruction.count(), 0);
});

for (const locked of [false, true]) {
  test(`studio keeps a ${locked ? 'locked' : 'new'} look refinement until the user accepts a new price`, async suite => {
    const { page, exploreRequests } = await openLookbook(suite, { refineCost:4 });
    await page.getByTestId('generate-look-btn').click();
    await page.getByTestId('look-candidate-0').waitFor();
    if (locked) {
      await page.getByTestId('lock-look-btn').click();
      await page.getByTestId('studio-stage-3').waitFor();
      await page.getByTestId('stepper-step-2').click();
      await page.getByRole('button', { name:'Try Another Look' }).click();
    }
    const toggle = page.getByTestId('toggle-refine-look-btn');
    const submit = page.getByTestId('submit-refine-look-btn');
    const instruction = page.getByTestId('look-refine-panel').locator('input');
    const eyes = page.getByRole('button', { name:'Bigger eyes', exact:true });
    await page.getByTestId('look-candidate-1').click();
    await toggle.click();
    await eyes.click();
    await instruction.fill('Keep the scarf');
    let rejected;
    await page.route('**/api/characters/explore', route => {
      rejected = route.request().postDataJSON();
      return route.fulfill({ status:409, json:{ code:'CREDIT_COST_CHANGED', creditCost:4 } });
    }, { times:1 });
    await submit.click();
    await page.getByText(/The AI price changed/).first().waitFor();
    assert.equal(rejected.expectedCreditCost, 2);
    assert.equal(exploreRequests.length, 1);
    assert.equal(await instruction.isVisible(), true);
    assert.equal(await instruction.inputValue(), 'Keep the scarf');
    assert.equal(await eyes.getAttribute('aria-pressed'), 'true');
    assert.match(await submit.innerText(), /4 cr/);
    await submit.click();
    await page.getByText('Review Your Refined Look').waitFor();
    assert.equal(exploreRequests.length, 2);
    assert.equal(exploreRequests[1].expectedCreditCost, 4);
    assert.equal(exploreRequests[1].styleId, rejected.styleId);
    assert.equal(exploreRequests[1].tweakInstruction, 'Keep the scarf');
    assert.deepEqual(exploreRequests[1].quickTweaks, ['bigger-eyes']);
    await instruction.waitFor({state:'hidden'});
    await toggle.click();
    assert.equal(await instruction.inputValue(), '');
    assert.equal(await eyes.getAttribute('aria-pressed'), 'false');
  });
}

test('studio: character lookbook previews 4 styles, refines, locks anchors, and spends each preview rebate once', async suite => {
  const { page, exploreRequests, packRequests, lookIds, anchorUrl } = await openLookbook(suite);

  // 1. Run 4-style look preview (2 credits)
  await page.getByTestId('generate-look-btn').click();
  await page.getByTestId('look-review-stage').waitFor();
  await page.getByTestId('look-candidate-0').waitFor();
  await page.getByTestId('look-candidate-3').waitFor();
  assert.equal(exploreRequests.length, 1);
  assert.equal(exploreRequests[0].mode, 'style_grid_2x2');
  assert.equal(exploreRequests[0].candidateStyleIds.length, 4);

  // 2. Select candidate #1 and refine with a quick tweak + instruction
  await page.getByTestId('look-candidate-1').click();
  await page.getByTestId('toggle-refine-look-btn').click();
  await page.getByTestId('look-refine-panel').waitFor();
  await page.getByRole('button', { name: 'Bigger eyes', exact: true }).click();
  const instruction = page.getByTestId('look-refine-panel').locator('input');
  await instruction.fill('保留围巾');
  await confirmComposition(instruction);
  assert.equal(exploreRequests.length, 1);
  await instruction.press('Enter');
  await page.getByText('Review Your Refined Look').waitFor();
  assert.equal(exploreRequests.length, 2);
  assert.equal(exploreRequests[1].mode, 'single_refine');
  assert.equal(exploreRequests[1].baseLookUrl, anchorUrl);
  assert.deepEqual(exploreRequests[1].quickTweaks, ['bigger-eyes']);
  assert.equal(exploreRequests[1].tweakInstruction, '保留围巾');

  // 3. Lock refined look -> auto-advances to Step 3 with context pill, rebate price & pack payload
  await page.getByTestId('lock-look-btn').click();
  await page.getByTestId('studio-stage-3').waitFor();
  await page.getByTestId('studio-context-pill').waitFor();
  for (const [name, original, net] of [['4 × 4 (16 pcs)', 15, 13], ['3 × 3 (9 pcs)', 10, 8]]) {
    const grid = page.getByRole('button', { name:name + ' ' + net + ' credits', exact:true });
    assert.equal(await grid.getAttribute('aria-description'), '-2 cr rebate');
    assert.equal(await grid.getByText(String(original), { exact:true }).isVisible(), true);
    await grid.press('Enter');
    assert.equal(await page.getByTestId('generate-pack-btn').textContent(), 'Generate HD Pack (' + net + ' Credits)');
  }
  await page.getByRole('button', { name: /Generate HD Pack \(8 Credits\)/ }).waitFor();
  await page.getByRole('button', { name: /Generate HD Pack \(8 Credits\)/ }).click();
  await page.getByTestId('generation-complete').waitFor();

  assert.equal(packRequests.length, 1);
  assert.equal(packRequests[0].rebateLookId, lookIds[0]);
  assert.equal(packRequests[0].expectedCreditCost, 8);
  assert.equal(packRequests[0].references[0].role, 'character_anchor');
  assert.equal(packRequests[0].references[0].url, anchorUrl);

  async function createAnotherWithLook(historyNumber) {
    await page.getByRole('button', { name:'Create Another' }).click();
    await page.getByTestId('stepper-step-2').click();
    await page.getByRole('button', { name:'Try Another Look' }).click();
    await page.getByTestId('look-review-stage').getByRole('button', { name:`#${historyNumber}`, exact:true }).click();
    await page.getByTestId('lock-look-btn').click();
    await page.getByTestId('studio-stage-3').waitFor();
  }

  const generate = page.getByRole('button', { name:/Generate HD Pack/ });
  await createAnotherWithLook(1);
  assert.match(await generate.innerText(), /10 Credits/);
  const fullPrice = page.getByRole('button', { name:'3 × 3 (9 pcs) 10 credits', exact:true });
  assert.equal(await fullPrice.getAttribute('aria-description'), null);
  await generate.click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(packRequests.length, 2);
  assert.equal(packRequests[1].rebateLookId, undefined);
  assert.equal(packRequests[1].references[0].role, 'character_anchor');
  await createAnotherWithLook(2);
  assert.match(await generate.innerText(), /8 Credits/);
  assert.equal(exploreRequests.length, 2);
});
