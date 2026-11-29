import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import JSZip from 'jszip';

const origin = new URL(process.env.EXPORT_UI_ORIGIN ?? 'http://127.0.0.1:4387');
assert.ok(origin.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname));
const id = '11111111-2222-4333-8444-555555555555';
const user = { id:'quality-fixture', name:'Quality Tester', email:'quality@example.invalid' };

async function browserFixture(suite, animated, submit, { dims = animated ? 4 : 3, cellSize = 100, styleId = 'flat-vector' } = {}) {
  const browser = await chromium.launch({ channel:process.platform === 'win32' ? 'msedge' : 'chrome' });
  suite.after(() => browser.close());
  const page = await browser.newPage({ locale:'en-US', serviceWorkers:'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  suite.after(() => assert.deepEqual(errors, []));
  const master = await page.evaluate(({ animated, dims, cellSize, styleId }) => {
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = dims*cellSize;
    const paint = sheet.getContext('2d');
    paint.fillStyle='white'; paint.fillRect(0,0,sheet.width,sheet.height);
    for (let index=0; index<dims*dims; index++) {
      const col=index%dims*cellSize, row=Math.floor(index/dims)*cellSize;
      paint.fillStyle=`rgb(${animated ? index*16 : 0},0,0)`; paint.fillRect(col+31,row+20,39,60);
      paint.fillStyle='#7f7f7f'; paint.fillRect(col+30,row+20,1,60);
      if (styleId === '3d-blindbox') {
        paint.fillStyle='rgb(249,230,219)'; paint.fillRect(col+20,row+35,15,20);
      }
      if (cellSize > 100) {
        paint.fillStyle='#232323'; paint.fillRect(col+20,row+20,cellSize-40,cellSize-40);
        paint.fillStyle='#efefef';
        for (let stripe=100;stripe<cellSize-100;stripe+=2) paint.fillRect(col+stripe,row+100,1,cellSize-200);
      }
    }
    return sheet.toDataURL().split(',')[1];
  },{ animated, dims, cellSize, styleId });
  const pack = { id, status:'COMPLETED', gridSize:`${dims}x${dims}`, themeId:animated ? 'anim-sprite-16' : 'daily-essentials', styleId, userPrompt:'fixture',
    masterImageUrl:new URL('/media/fixture.png',origin).href, errorMessage:null, createdAt:'2026-11-29T00:00:00Z',
    slotsConfig:Array.from({length:dims*dims},(_,index) => ({ index,pose:'jump in place',caption:'', ...(animated ? {animActionId:'custom',customPose:'jump in place', animGroup:0,animFrame:index,animLoopMode:'pingpong',animFps:8}: {}) })) };
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname === '/api/auth/get-session') return route.fulfill({ json:{ user,session:{userId:user.id} }, headers:{'Access-Control-Allow-Origin':origin.origin,'Access-Control-Allow-Credentials':'true'} });
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname === '/api/credits') return route.fulfill({json:{balance:100}});
    if (request.method() === 'POST' && url.pathname === '/api/packs' && submit) return submit(route,pack);
    if (request.method() !== 'GET') return route.abort();
    if (url.pathname === `/api/packs/${id}`) return route.fulfill({json:{pack}});
    if (url.pathname === `/api/packs/${id}/assets`) return route.fulfill({json:{assets:{}}});
    if (url.pathname === '/media/fixture.png') return route.fulfill({contentType:'image/png',body:Buffer.from(master,'base64')});
    return url.pathname.startsWith('/api/') ? route.abort() : route.continue();
  });
  return page;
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
  return page.evaluate(async ({ bytes, type }) => {
    const decoder=new ImageDecoder({ data:Uint8Array.from(bytes), type });
    try {
      await decoder.tracks.ready;
      const track=decoder.tracks.selectedTrack, frames=[];
      for (let frameIndex=0; frameIndex<track.frameCount; frameIndex++) {
        const {image}=await decoder.decode({frameIndex});
        const surface=document.createElement('canvas'); surface.width=image.displayWidth; surface.height=image.displayHeight;
        const ctx=surface.getContext('2d'); ctx.drawImage(image,0,0);
        const rgba=ctx.getImageData(0,0,surface.width,surface.height).data;
        let soft=0;
        for(let off=0;off<rgba.length;off+=4) if (rgba[off]<=8 && Math.abs(rgba[off+3]-128)<=8) soft++;
        frames.push({ms:image.duration/1000, soft, red:rgba[(Math.floor(surface.height/2)*surface.width+Math.floor(surface.width/2))*4]});
        image.close();
      }
      return { plays:track.repetitionCount===Infinity ? 0 : track.repetitionCount+1, frames };
    } finally { decoder.close(); }
  }, { bytes:[...bytes],type });
}

test('static pack: change matte, inspect real file, save PNG and compare downloaded ZIP', async suite => {
  const page=await browserFixture(suite,false);
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  const settings=page.getByRole('button',{name:'Cutout settings'});
  await settings.click(); await page.getByLabel(/Soft matte/).check(); await settings.click();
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

test('store cards identify the small file and offer native detail without changing cutout or store mode', async suite => {
  const page=await browserFixture(suite,false,undefined,{dims:4,cellSize:512});
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  await page.getByText(/Each cell ≈ 512×512 px/).waitFor();
  await page.getByRole('button',{name:'Store Pack',exact:true}).click();
  const platform=await download(page,page.getByRole('button',{name:'240×240 PNG',exact:true}).first(),/_wechat\.png$/);
  assert.deepEqual([platform.readUInt32BE(16),platform.readUInt32BE(20)],[240,240]);
  const native=await download(page,page.getByRole('button',{name:'Save native PNG instead'}).first(),/_original\.png$/);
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
  const page=await browserFixture(suite,false,undefined,{styleId:'3d-blindbox'});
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
  await settings.click(); await protection.uncheck(); await settings.click();
  await checkCream(0);
});

test('animated pack: inspect, download and decode the actual GIF/APNG and ZIP manifest', async suite => {
  const page=await browserFixture(suite,true);
  await page.goto(new URL(`/en/packs/view?id=${id}`,origin).href);
  const stage=page.getByLabel('Motion inspection stage');
  for (const value of ['source','matte','aligned']) await stage.selectOption(value);
  for (const [platform,type,card] of [['wechat','image/gif',/WeChat Animated GIF/],['line','image/png',/LINE Animated APNG/]]) {
    await page.getByRole('button',{name:card}).click();
    await page.getByRole('button',{name:'Preview encoded file'}).click();
    const preview=page.getByRole('img',{name:'Encoded file',exact:true});
    await preview.waitFor();
    const viewed=await preview.evaluate(async img=>[...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
    const single=await download(page,page.getByRole('button',{name:/^Download Clip/}));
    assert.deepEqual(single,Buffer.from(viewed));
    const decoded=await inspectFile(page,single,type);
    const zip=await JSZip.loadAsync(await download(page,page.getByRole('button',{name:'Download Complete Bundle (ZIP)'})));
    const manifest=JSON.parse(await zip.file('manifest.json').async('text'));
    const [clip]=manifest.clips;
    assert.equal(manifest.platform,platform); assert.equal(clip.bytes,single.length); assert.equal(clip.withinBudget,true);
    const entry=Object.values(zip.files).find(file=>file.name.endsWith(clip.name));
    assert.deepEqual(await entry.async('nodebuffer'),single);
    assert.equal(decoded.frames.length,platform==='wechat'?30:20);
    assert.deepEqual(decoded.frames.map(frame=>frame.ms),clip.playback.delaysMs);
    assert.equal(decoded.plays,clip.playback.numPlays);
    assert.ok(clip.playback.sequence.includes(15) && clip.playback.sequence.at(-1)<=2);
    if (platform==='line') assert.deepEqual(decoded.frames.map(frame=>frame.red/16),clip.playback.sequence);
    else assert.equal(zip.file(/_thumb\.png$/).length,1);
  }
});

test('studio: opt-in generation sends one catalog job and immediate export uses the returned snapshot', async suite => {
  const requests=[];
  const page=await browserFixture(suite,false,(route,pack)=>{
    const body=route.request().postDataJSON(); requests.push(body);
    return route.fulfill({status:201,json:{pack:{...pack, gridSize:body.gridSize,themeId:body.themeId,slotsConfig:body.slots.map(slot=>({...slot,caption:'Saved'}))},remainingBalance:90}});
  });
  await page.goto(new URL('/en/studio?theme=daily-essentials',origin).href);
  await page.getByRole('link',{name:'Credits: 100',exact:true}).waitFor();
  await page.getByRole('button',{name:/AI Animated Stickers \(Recommended\)/}).click();
  await page.getByRole('button',{name:/Single hero/}).click();
  await page.getByLabel(/Try motion storyboards/).check();
  await page.locator('#studio-prompt').fill('A round cat (local E2E)');
  await page.getByRole('button',{name:/Generate AI Animated Stickers/}).click();
  await page.getByTestId('generation-complete').waitFor();
  assert.equal(requests.length,1); assert.equal(requests[0].motionStoryboard,true);
  assert.equal(requests[0].slots.length,9); assert.equal(requests[0].slots[0].sourceVariantIndex,0);
  assert.equal(requests[0].slots[0].animStoryboard,2);
  assert.equal(await page.getByPlaceholder('Optional crisp caption...').inputValue(),'Saved');
  const single=await download(page,page.getByRole('button',{name:/^Download Clip/}));
  assert.ok((await inspectFile(page,single,'image/gif')).frames.length>=9);
});
