import JSZip from './jszip.js';
import { encodePngWithinBudget, exportStoreSubmissionZip, renderStoreCoverCanvas, renderStoreStickerFile } from './store-assets.js';
import { exportSingleStickerPng, exportStickerPackZip, sliceStickerPreview, sliceStickerPreviewCells } from './sticker-processor.js';

// Real browser Canvas/PNG regression checks; no AI, account or backend needed.
const output = document.querySelector('pre');
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const canvas = (w, h = w) => Object.assign(document.createElement('canvas'), { width: w, height: h });
async function decode(blob) {
  const bitmap = await createImageBitmap(blob);
  const result = canvas(bitmap.width, bitmap.height);
  result.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close();
  return result;
}
function pixels(image) { return image.getContext('2d').getImageData(0, 0, image.width, image.height).data; }
function matchesCrop(image, source, x, y, w, h) {
  assert(image.width === w && image.height === h, `Wrong dimensions: ${image.width}x${image.height}, expected ${w}x${h}`);
  const actual = pixels(image);
  const expected = source.getContext('2d').getImageData(x, y, w, h).data;
  assert(actual.every((v, i) => v === expected[i]), `Crop pixels differ at ${x},${y}`);
}
let passed = 0;
async function test(name, run) {
  await run();
  passed++;
  output.textContent += `PASS ${name}\n`;
}
async function run() {
  const source = canvas(2048);
  const ctx = source.getContext('2d');
  const pattern = ctx.createImageData(2048, 2048);
  for (let y = 0; y < 2048; y++) for (let x = 0; x < 2048; x++) {
    const i = (y * 2048 + x) * 4;
    pattern.data.set([x % 256, y % 256, (x + y) % 256, 255], i);
  }
  ctx.putImageData(pattern, 0, 0);
  const url = source.toDataURL('image/png');
  for (const n of [3, 4]) {
    const options = { gridSize: `${n}x${n}`, removeBackground: false, tolerance: 32, whiteBorderPx: 0 };
    await test(`${n}x${n}: native PNGs preserve every source pixel, including cell edges`, async () => {
      for (let i = 0; i < n * n; i++) {
        const row = Math.floor(i / n), col = i % n;
        const x = Math.floor(col * 2048 / n), y = Math.floor(row * 2048 / n);
        const w = Math.floor((col + 1) * 2048 / n) - x;
        const h = Math.floor((row + 1) * 2048 / n) - y;
        matchesCrop(await decode(await exportSingleStickerPng(url, i, options, 'original')), source, x, y, w, h);
      }
    });
    await test(`${n}x${n}: ZIP contains all named PNGs with correct pixels and dimensions`, async () => {
      const blob = await exportStickerPackZip(url, options, 'original', Array(n * n).fill('Hello!'));
      const zip = await JSZip.loadAsync(await blob.arrayBuffer());
      assert(Object.keys(zip.files).length === n * n, 'Incorrect ZIP entry count');
      for (let i = 0; i < n * n; i++) {
        const entry = zip.file(`sticker_${String(i + 1).padStart(2, '0')}_Hello.png`);
        assert(entry, 'Missing ZIP file');
        const row = Math.floor(i / n), col = i % n;
        const x = Math.floor(col * 2048 / n), y = Math.floor(row * 2048 / n);
        matchesCrop(await decode(await entry.async('blob')), source, x, y,
          Math.floor((col + 1) * 2048 / n) - x, Math.floor((row + 1) * 2048 / n) - y);
      }
    });
    await test(`${n}x${n}: previews and fixed-size presets keep opaque edges without added padding`, async () => {
      const previews = await sliceStickerPreview(url, options);
      assert(previews.length === n * n, 'Incorrect preview count');
      for (const [preset, size] of [['wechat', 240], ['telegram', 512]]) {
        const result = await decode(await exportSingleStickerPng(url, 0, options, preset));
        assert(result.width === size && result.height === size, 'Wrong preset dimensions');
        const data = pixels(result);
        assert(data[3] === 255 && data[data.length - 1] === 255, 'Extra transparent padding at edges');
      }
    });
  }
  await test('Background removal is optional; opaque white details survive default export', async () => {
    const solid = canvas(300);
    const s = solid.getContext('2d');
    s.fillStyle = 'white'; s.fillRect(0, 0, 300, 300);
    s.fillStyle = '#151525'; s.fillRect(20, 20, 60, 60);
    s.fillStyle = 'white'; s.fillRect(40, 40, 20, 20);
    const options = { gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0 };
    const url = solid.toDataURL();
    matchesCrop(await decode(await exportSingleStickerPng(url, 0, options, 'original')), solid, 0, 0, 100, 100);
    const cutout = await decode(await exportSingleStickerPng(url, 0, { ...options, removeBackground: true }, 'original'));
    const data = pixels(cutout);
    assert(data[3] === 0, 'Optional background removal did not clear corners');
    const center = (Math.floor(cutout.height / 2) * cutout.width + Math.floor(cutout.width / 2)) * 4;
    assert(data[center] === 255 && data[center + 3] === 255, 'Interior white highlight was removed');
  });
  await test('Pale-material guard preserves the classic result on colored or ambiguous paper', async () => {
    const opts = {gridSize:'3x3',removeBackground:true,tolerance:32,whiteBorderPx:0};
    for (const mixed of [false,true]) {
      const sheet=canvas(300), paint=sheet.getContext('2d');
      paint.fillStyle='#f6d7b6'; paint.fillRect(0,0,300,300);
      if (mixed) { paint.fillStyle='white'; paint.fillRect(0,0,50,100); }
      paint.fillStyle='#f9e6db'; paint.fillRect(22,25,35,35);
      paint.fillStyle='#4b3629'; paint.fillRect(50,20,20,60);
      const url=sheet.toDataURL();
      const baseline=pixels(await decode(await exportSingleStickerPng(url,0,opts,'original')));
      const guarded=pixels(await decode(await exportSingleStickerPng(url,0,{...opts,protectPaleColors:true},'original')));
      assert(baseline.length===guarded.length && baseline.every((value,index)=>value===guarded[index]),'Uncertain backgrounds must not use the neutral-paper guard');
    }
  });
  await test('Measured neutral paper noise clears without swallowing a light gray foreground', async () => {
    const sheet=canvas(300), paint=sheet.getContext('2d');
    paint.fillStyle='#fcfcfc'; paint.fillRect(0,0,300,300);
    paint.fillStyle='#f1f1f1';
    for (let col=4;col<100;col+=12) paint.fillRect(col,0,2,100);
    paint.fillStyle='#303030'; paint.fillRect(40,25,20,20);
    paint.fillStyle='#e6e6e6'; paint.fillRect(25,45,50,24);
    const url=sheet.toDataURL(), opts={gridSize:'3x3',removeBackground:true,tolerance:32,whiteBorderPx:0};
    for (const protectPaleColors of [false,true]) {
      const data=pixels(await decode(await exportSingleStickerPng(url,0,{...opts,protectPaleColors},'original')));
      let gray=0, otherInk=0;
      for (let offset=0;offset<data.length;offset+=4) {
        if (data[offset+3]===0) continue;
        if (data[offset]===230 && data[offset+3]===255) gray++; else otherInk++;
      }
      assert(gray===(protectPaleColors ? 50*24 : 0),'The gray foreground should survive only under the protected matte');
      assert(otherInk===20*20,'The anchor should remain and even the darker paper stripes must clear');
    }
  });
  await test('soft matte: recover edge coverage in native/sized PNG and ZIP without eating white eyes', async () => {
    const sheet = canvas(300), paint = sheet.getContext('2d');
    paint.fillStyle = 'white'; paint.fillRect(0,0,300,300);
    paint.fillStyle = 'black'; paint.fillRect(31,20,39,60);
    paint.fillStyle = '#7f7f7f'; paint.fillRect(30,20,1,60);
    paint.fillStyle = 'white'; paint.fillRect(44,40,12,12);
    const master = sheet.toDataURL(), opts = { gridSize:'3x3', removeBackground:true, tolerance:32, whiteBorderPx:0, smartSeam:false, matteMode:'coverage' };
    const check = image => {
      const rgba = pixels(image);
      let soft = 0, white = 0;
      for (let offset = 0; offset < rgba.length; offset += 4) {
        if (Math.abs(rgba[offset+3]-128) <= 8 && rgba[offset] <= 8) soft++;
        if (rgba[offset+3] === 255 && rgba[offset] === 255) white++;
      }
      assert(soft === 60 && white === 144, `Lost edge or white eye: ${soft}/60, ${white}/144`);
      for (const [bg, expected] of [['black',0],['white',127],['#4080c0',32]]) {
        const composite = canvas(image.width, image.height), ctx = composite.getContext('2d');
        ctx.fillStyle = bg; ctx.fillRect(0,0,image.width,image.height); ctx.drawImage(image,0,0);
        const pos = rgba.findIndex((alpha, pos) => pos % 4 === 3 && Math.abs(alpha-128) <= 8)-3;
        assert(Math.abs(pixels(composite)[pos]-expected) <= 8, `Visible fringe on ${bg}`);
      }
    };
    check(await decode(await exportSingleStickerPng(master,0,opts,'original')));
    const classic = pixels(await decode(await exportSingleStickerPng(master,0,{ ...opts, matteMode:'classic' },'original')));
    assert(classic.some((value, offset) => offset%4 === 0 && value === 127 && classic[offset+3] === 255), 'Classic comparison changed');
    const chat = await JSZip.loadAsync(await (await exportStickerPackZip(master,opts,'original')).arrayBuffer());
    check(await decode(await chat.file('sticker_01.png').async('blob')));
    const params = { packId:'fixture', masterImageUrl:master, gridSize:'3x3', sliceOptions:opts, platform:'telegram', coverCellIndex:0, iconCellIndex:0, iconHeadCrop:false, iconZoom:1, iconFocusX:0.5, iconFocusY:0.5 };
    const store = await renderStoreStickerFile(params,0);
    check(await decode(store.blob));
    const zipped = await JSZip.loadAsync(await (await exportStoreSubmissionZip(params)).blob.arrayBuffer());
    const entry = await zipped.file('stickers/01.png').async('uint8array');
    const newBytes = new Uint8Array(await store.blob.arrayBuffer());
    assert(entry.length === newBytes.length && entry.every((byte, pos) => byte === newBytes[pos]), 'Store ZIP and single file differ');
  });
  await test('native faint alpha survives matte, crop and PNG budget fallback', async () => {
    const sheet = canvas(300), paint = sheet.getContext('2d');
    paint.fillRect(30,30,40,40); paint.fillStyle = 'rgba(0,0,0,0.05)'; paint.fillRect(20,45,10,1);
    paint.fillStyle = 'white'; paint.fillRect(40,40,5,5);
    const image = await decode(await exportSingleStickerPng(sheet.toDataURL(), 0, { gridSize:'3x3', removeBackground:true, tolerance:32, whiteBorderPx:0, matteMode:'coverage' }, 'original'));
    assert(pixels(image).filter((value,pos) => pos%4 === 3 && value === 13).length === 10, 'Faint connected tips cropped');
    const noisy = canvas(128), ctx = noisy.getContext('2d'), data = ctx.createImageData(128,128);
    for (let pos = 0; pos < data.data.length/4; pos++) data.data.set([pos*31%255, pos*73%253, pos*37%251, pos%256],pos*4);
    ctx.putImageData(data,0,0);
    const budget = await encodePngWithinBudget(noisy, 1);
    const result = pixels(await decode(budget));
    assert(result.every((value,pos) => pos%4 !== 3 || Math.abs(value-data.data[pos]) <= 1), 'PNG budget changed alpha');
  });
  await test('store submission ZIP distinguishes compliant vs oversized bundles and lists oversized paths', async () => {
    // 1. Clean low-entropy sheet stays within WeChat limits -> compliant bundle filename, 0 oversized files.
    const clean = canvas(720), cCtx = clean.getContext('2d');
    cCtx.fillStyle = '#ffffff'; cCtx.fillRect(0, 0, 720, 720);
    cCtx.fillStyle = '#ff6b6b';
    for (let i = 0; i < 9; i++) {
      cCtx.fillRect((i % 3) * 240 + 60, Math.floor(i / 3) * 240 + 60, 120, 120);
    }
    const cleanRes = await exportStoreSubmissionZip({
      packId: '11111111-2222-4333-8444-555555555555',
      masterImageUrl: clean.toDataURL('image/png'),
      gridSize: '3x3',
      sliceOptions: { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0 },
      platform: 'wechat',
      coverCellIndex: 0, iconCellIndex: 0, iconHeadCrop: false, iconFocusX: 0, iconFocusY: 0, iconZoom: 1,
      bannerCells: [0, 1, 2], bannerTemplateId: 'sunny-pop',
      useAiCover: false, useAiIcon: false, useAiBanner: false,
    });
    assert(cleanRes.allWithinLimits === true, 'Clean sheet should pass all WeChat byte limits');
    assert(cleanRes.oversizedFiles.length === 0, 'Clean sheet should have 0 oversized files');
    assert(cleanRes.filename.includes('_wechat_store_'), 'Compliant bundle uses store filename');

    // 2. High-entropy RGBA noise cell exceeds WeChat 100KB sticker & 80KB cover limits -> draft bundle + explicit list.
    const noisySheet = canvas(720), nCtx = noisySheet.getContext('2d');
    const img = nCtx.createImageData(720, 720);
    let seed = 0x12345678;
    const nextByte = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; };
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 240; x++) {
        const off = (y * 720 + x) * 4;
        img.data[off] = nextByte();
        img.data[off + 1] = nextByte();
        img.data[off + 2] = nextByte();
        img.data[off + 3] = 1 + (nextByte() % 254); // varying non-zero alpha resists palette collapse
      }
    }
    nCtx.putImageData(img, 0, 0);
    const overRes = await exportStoreSubmissionZip({
      packId: '11111111-2222-4333-8444-555555555555',
      masterImageUrl: noisySheet.toDataURL('image/png'),
      gridSize: '3x3',
      sliceOptions: { gridSize: '3x3', removeBackground: false, tolerance: 0, whiteBorderPx: 0 },
      platform: 'wechat',
      coverCellIndex: 0, iconCellIndex: 0, iconHeadCrop: false, iconFocusX: 0, iconFocusY: 0, iconZoom: 1,
      bannerCells: [0, 1, 2], bannerTemplateId: 'sunny-pop',
      useAiCover: false, useAiIcon: false, useAiBanner: false,
    });
    assert(overRes.allWithinLimits === false, 'High-entropy RGBA noise must exceed WeChat byte limits');
    assert(overRes.oversizedFiles.length > 0, 'Oversized files must be enumerated');
    assert(overRes.oversizedFiles.some(f => f.path.startsWith('01_表情主图_240x240/01.png') && f.bytes > f.maxBytes), 'Expected sticker 01 to be reported as oversized');
    assert(overRes.filename.includes('_store_draft_'), 'Oversized bundle must be labeled as draft');
  });
  await test('4x4 2048px incremental single-cell slice matches full slice bit-for-bit', async () => {
    const sheet = canvas(2048), ctx = sheet.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 2048, 2048);
    for (let i = 0; i < 16; i++) {
      const col = i % 4, row = Math.floor(i / 4);
      ctx.fillStyle = `rgb(${40 + i * 12}, ${80 + (i % 4) * 40}, ${200 - i * 8})`;
      ctx.fillRect(col * 512 + 80, row * 512 + 80, 352, 352);
    }
    const url = sheet.toDataURL('image/png');
    const opts = {
      gridSize: '4x4',
      removeBackground: true,
      tolerance: 32,
      whiteBorderPx: 6,
      cellAdjustments: { 3: { tolerance: 48, whiteBorderPx: 10, zoom: 1.1 } },
    };
    const fullStart = performance.now();
    const full = await sliceStickerPreview(url, opts);
    const fullMs = performance.now() - fullStart;

    const incStart = performance.now();
    const single = await sliceStickerPreviewCells(url, opts, [3]);
    const incMs = performance.now() - incStart;

    assert(single.length === 1 && single[0].index === 3, 'Expected exactly cell 3');
    assert(single[0].dataUrl === full[3].dataUrl, 'Single-cell preview dataUrl must match full slice bit-for-bit');
    assert(incMs < fullMs, `Incremental 1-cell slice (${incMs.toFixed(1)}ms) should beat full 16-cell slice (${fullMs.toFixed(1)}ms)`);
  });
  await test('ZIP names preserve global scripts and combining characters without allowing paths', async () => {
    const sheet = canvas(90), context = sheet.getContext('2d');
    context.fillStyle = '#ff8fab'; context.fillRect(0, 0, 90, 90);
    const captions = ['こんにちは', 'مرحبا', 'नमस्ते', 'mañana', '안녕하세요', '../../escape', '', 'कि'.repeat(11), '👨‍👩‍👧‍👦'];
    const blob = await exportStickerPackZip(sheet.toDataURL(), {
      gridSize: '3x3', removeBackground: false, tolerance: 0, whiteBorderPx: 0,
    }, 'original', captions);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const expected = ['こんにちは', 'مرحبا', 'नमस्ते', 'mañana', '안녕하세요', 'escape', '', 'कि'.repeat(10), ''];
    expected.forEach((caption, index) => {
      const name = `sticker_${String(index + 1).padStart(2, '0')}${caption ? `_${caption}` : ''}.png`;
      assert(zip.file(name), `Missing correctly encoded filename: ${name}`);
    });
    assert(Object.keys(zip.files).length === 9, 'No directories or unexpected entries may be created');
  });
  await test('soft matte eliminates dark-mode white halos on curved anti-aliased & compressed WeChat exports', async () => {
    const sheet = canvas(1536), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 1536, 1536);
    // Cell 0: crisp curved cat-like silhouette with dark outline + thin whisker marks + white inner belly
    const tmp = canvas(512), t = tmp.getContext('2d');
    t.fillStyle = '#ffffff'; t.fillRect(0, 0, 512, 512);
    t.fillStyle = '#f59e3d';
    t.beginPath(); t.ellipse(256, 270, 175, 165, 0, 0, Math.PI * 2); t.fill();
    t.lineWidth = 10; t.strokeStyle = '#080608'; t.stroke();
    t.beginPath(); t.moveTo(115, 180); t.lineTo(135, 85); t.lineTo(205, 130); t.closePath(); t.fill(); t.stroke();
    t.fillStyle = '#ffffff';
    t.beginPath(); t.arc(256, 310, 38, 0, Math.PI * 2); t.fill(); t.stroke();
    t.lineWidth = 5; t.lineCap = 'round';
    t.beginPath(); t.moveTo(45, 200); t.lineTo(75, 215); t.stroke();
    paint.drawImage(tmp, 0, 0);

    // Test both lossless PNG and lossy WebP/JPEG (matching real AI provider outputs)
    for (const url of [sheet.toDataURL('image/png'), sheet.toDataURL('image/jpeg', 0.9)]) {
      const opts = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, autoCenter: true, matteMode: 'coverage' };
      const wechat = await renderStoreStickerFile({ masterImageUrl: url, sliceOptions: opts, platform: 'wechat' }, 0);
      const decoded = await decode(wechat.blob);
      assert(decoded.width === 240 && decoded.height === 240, 'WeChat export must be 240x240');

      // Composite onto WeChat dark-mode background (#1f2025) and verify zero bright white halo fringe pixels
      const comp = canvas(240, 240), cc = comp.getContext('2d');
      cc.fillStyle = '#1f2025'; cc.fillRect(0, 0, 240, 240);
      cc.drawImage(decoded, 0, 0);
      const raw = pixels(decoded), cmp = pixels(comp);
      let brightFringe = 0, semiTransparent = 0;
      for (let y = 1; y < 239; y++) {
        for (let x = 1; x < 239; x++) {
          const idx = y * 240 + x, o = idx * 4;
          const a = raw[o + 3];
          if (a === 0) continue;
          if (a < 250) semiTransparent++;
          const touchesBg = raw[(idx - 1) * 4 + 3] === 0 || raw[(idx + 1) * 4 + 3] === 0 || raw[(idx - 240) * 4 + 3] === 0 || raw[(idx + 240) * 4 + 3] === 0;
          if (!touchesBg) continue;
          const luma = 0.299 * cmp[o] + 0.587 * cmp[o + 1] + 0.114 * cmp[o + 2];
          if (luma > 60) brightFringe++;
        }
      }
      assert(semiTransparent > 400, `Expected smooth anti-aliased edge coverage, got only ${semiTransparent} semi-transparent pixels`);
      assert(brightFringe <= 3, `Visible bright white halo on WeChat dark background: ${brightFringe} boundary pixels with luma > 60`);
    }
  });
  await test('soft matte with protectPaleColors keeps pale gray & cream surfaces intact while removing white paper', async () => {
    const sheet = canvas(300), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 300, 300);
    paint.fillStyle = 'rgb(0,0,0)'; paint.fillRect(31, 20, 39, 60);
    paint.fillStyle = '#7f7f7f'; paint.fillRect(30, 20, 1, 60);
    paint.fillStyle = 'rgb(249,230,219)'; paint.fillRect(20, 35, 15, 20);
    paint.fillStyle = 'rgb(236,236,236)'; paint.fillRect(35, 65, 30, 15);
    const url = sheet.toDataURL('image/png');
    const base = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' };
    const guarded = pixels(await decode(await exportSingleStickerPng(url, 0, { ...base, protectPaleColors: true }, 'original')));
    let creamGuarded = 0, grayGuarded = 0;
    for (let o = 0; o < guarded.length; o += 4) {
      if (guarded[o] === 249 && guarded[o + 1] === 230 && guarded[o + 2] === 219 && guarded[o + 3] === 255) creamGuarded++;
      if (guarded[o] === 236 && guarded[o + 1] === 236 && guarded[o + 2] === 236 && guarded[o + 3] === 255) grayGuarded++;
    }
    assert(creamGuarded === 15 * 20, `Expected all 300 cream pixels preserved under soft matte + protectPaleColors, got ${creamGuarded}`);
    assert(grayGuarded === 30 * 15, `Expected all 450 light gray pixels preserved under soft matte + protectPaleColors, got ${grayGuarded}`);
    const unguarded = pixels(await decode(await exportSingleStickerPng(url, 0, { ...base, protectPaleColors: false }, 'original')));
    let grayUnguarded = 0;
    for (let o = 0; o < unguarded.length; o += 4) {
      if (unguarded[o] === 236 && unguarded[o + 1] === 236 && unguarded[o + 2] === 236 && unguarded[o + 3] === 255) grayUnguarded++;
    }
    assert(grayUnguarded === 0, `Expected unguarded soft matte to clear near-white gray pixels at tolerance 32, got ${grayUnguarded}`);
  });
  await test('custom cellOrder renumbers chat ZIP and WeChat store ZIP files without mixing source cells or captions', async () => {
    const sheet = canvas(300), paint = sheet.getContext('2d');
    const cellColors = [
      [220, 40, 40], [40, 180, 60], [40, 90, 220],
      [230, 180, 30], [180, 50, 200], [40, 200, 200],
      [240, 110, 40], [120, 80, 50], [90, 90, 110],
    ];
    for (let i = 0; i < 9; i++) {
      const col = i % 3, row = Math.floor(i / 3);
      paint.fillStyle = '#ffffff';
      paint.fillRect(col * 100, row * 100, 100, 100);
      const [r, g, b] = cellColors[i];
      paint.fillStyle = `rgb(${r},${g},${b})`;
      paint.fillRect(col * 100 + 20, row * 100 + 20, 60, 60);
    }
    const url = sheet.toDataURL('image/png');
    // Move cell 8 to #1 and cell 2 to #2
    const customOrder = [8, 2, 0, 1, 3, 4, 5, 6, 7];
    const captions = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'];
    const opts = { gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0, smartSeam: false };

    const chatBlob = await exportStickerPackZip(url, opts, 'original', captions, customOrder);
    const chatZip = await JSZip.loadAsync(await chatBlob.arrayBuffer());
    const firstChatEntry = chatZip.file('sticker_01_c8.png');
    const secondChatEntry = chatZip.file('sticker_02_c2.png');
    const thirdChatEntry = chatZip.file('sticker_03_c0.png');
    assert(firstChatEntry && secondChatEntry && thirdChatEntry, 'Reordered chat ZIP must match moved captions and numbering');
    const decodeCenterRgb = async (entry) => {
      const img = await decode(await entry.async('blob'));
      const d = pixels(img);
      const o = (Math.floor(img.height / 2) * img.width + Math.floor(img.width / 2)) * 4;
      return [d[o], d[o + 1], d[o + 2]];
    };
    const rgb1 = await decodeCenterRgb(firstChatEntry);
    const rgb2 = await decodeCenterRgb(secondChatEntry);
    assert(rgb1[0] === 90 && rgb1[1] === 90 && rgb1[2] === 110, `Expected cell 8 color in sticker_01, got ${rgb1}`);
    assert(rgb2[0] === 40 && rgb2[1] === 90 && rgb2[2] === 220, `Expected cell 2 color in sticker_02, got ${rgb2}`);

    const storeRes = await exportStoreSubmissionZip({
      packId: '11111111-2222-4333-8444-555555555555',
      masterImageUrl: url,
      gridSize: '3x3',
      sliceOptions: { ...opts, removeBackground: true, matteMode: 'coverage' },
      platform: 'wechat',
      coverCellIndex: 0, iconCellIndex: 0, iconHeadCrop: false, iconFocusX: 0, iconFocusY: 0, iconZoom: 1,
      bannerCells: [0, 1, 2], bannerTemplateId: 'sunny-pop',
      useAiCover: false, useAiIcon: false, useAiBanner: false,
      cellOrder: customOrder,
    });
    const storeZip = await JSZip.loadAsync(await storeRes.blob.arrayBuffer());
    const wechatMain01 = await decodeCenterRgb(storeZip.file('01_表情主图_240x240/01.png'));
    const wechatThumb01 = await decodeCenterRgb(storeZip.file('02_表情缩略图_120x120/01.png'));
    const wechatMain02 = await decodeCenterRgb(storeZip.file('01_表情主图_240x240/02.png'));
    assert(Math.abs(wechatMain01[0] - 90) <= 2 && Math.abs(wechatMain01[2] - 110) <= 2, `Expected cell 8 in WeChat main 01, got ${wechatMain01}`);
    assert(Math.abs(wechatThumb01[0] - 90) <= 2 && Math.abs(wechatThumb01[2] - 110) <= 2, `Expected cell 8 in WeChat thumb 01, got ${wechatThumb01}`);
    assert(Math.abs(wechatMain02[0] - 40) <= 2 && Math.abs(wechatMain02[2] - 220) <= 2, `Expected cell 2 in WeChat main 02, got ${wechatMain02}`);
  });
  await test('soft matte preserves pastel/colored anti-aliased edges without dark outlines (PNG & JPEG)', async () => {
    const opts = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' };
    for (const [label, color] of [['pink', '#ff8fab'], ['sky', '#74b9e8'], ['orange', '#f59e3d']]) {
      const gt = canvas(256, 256), gctx = gt.getContext('2d');
      gctx.fillStyle = color;
      gctx.beginPath(); gctx.arc(128, 128, 90, 0, Math.PI * 2); gctx.fill();
      // Center anchor block (far from outer edge) gives exact 1:1 integer crop alignment across Skia/OS backends.
      gctx.fillStyle = '#141414';
      gctx.fillRect(120, 120, 16, 16);
      const gtData = pixels(gt);

      const sheet = canvas(768, 768), sctx = sheet.getContext('2d');
      sctx.fillStyle = '#ffffff'; sctx.fillRect(0, 0, 768, 768);
      sctx.drawImage(gt, 0, 0);

      const pngOut = await decode(await exportSingleStickerPng(sheet.toDataURL('image/png'), 0, opts, 'original'));
      const pngData = pixels(pngOut);
      let outAnchorX = -1, outAnchorY = -1;
      for (let y = 0; y < pngOut.height && outAnchorX < 0; y++) {
        for (let x = 0; x < pngOut.width; x++) {
          const o = (y * pngOut.width + x) * 4;
          if (pngData[o + 3] === 255 && pngData[o] < 30 && pngData[o + 1] < 30 && pngData[o + 2] < 30) {
            outAnchorX = x; outAnchorY = y; break;
          }
        }
      }
      assert(outAnchorX >= 0, `${label} PNG missing center anchor`);
      const shiftX = outAnchorX - 120;
      const shiftY = outAnchorY - 120;
      let errSum = 0, edgeCnt = 0, eaten = 0;
      for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++) {
          const ga = gtData[(y * 256 + x) * 4 + 3];
          if (ga <= 5 || ga >= 250) continue;
          const ox = x + shiftX, oy = y + shiftY;
          const oa = (ox >= 0 && oy >= 0 && ox < pngOut.width && oy < pngOut.height)
            ? pngData[(oy * pngOut.width + ox) * 4 + 3]
            : 0;
          edgeCnt++;
          errSum += Math.abs(oa - ga);
          if (ga >= 15 && ga <= 240 && oa === 0) eaten++;
        }
      }
      const mae = errSum / Math.max(1, edgeCnt);
      assert(mae <= 2.5, `${label} PNG edge alpha MAE too high: ${mae.toFixed(2)}`);
      assert(eaten <= 15, `${label} PNG ate too many outer AA pixels: ${eaten}`);

      const jpgOut = await decode(await exportSingleStickerPng(sheet.toDataURL('image/jpeg', 0.85), 0, opts, 'original'));
      const jpgRaw = pixels(jpgOut);
      const comp = canvas(jpgOut.width, jpgOut.height), cc = comp.getContext('2d');
      cc.fillStyle = '#1f2025'; cc.fillRect(0, 0, jpgOut.width, jpgOut.height);
      cc.drawImage(jpgOut, 0, 0);
      const cmp = pixels(comp);
      let lowAlpha = 0, brightFringe = 0;
      for (let y = 1; y < jpgOut.height - 1; y++) {
        for (let x = 1; x < jpgOut.width - 1; x++) {
          const idx = y * jpgOut.width + x, o = idx * 4;
          const a = jpgRaw[o + 3];
          if (a >= 1 && a <= 60) lowAlpha++;
          if (a === 0) continue;
          const touchesZero = jpgRaw[(idx - 1) * 4 + 3] === 0 || jpgRaw[(idx + 1) * 4 + 3] === 0 || jpgRaw[(idx - jpgOut.width) * 4 + 3] === 0 || jpgRaw[(idx + jpgOut.width) * 4 + 3] === 0;
          if (!touchesZero) continue;
          const cluma = 0.299 * cmp[o] + 0.587 * cmp[o + 1] + 0.114 * cmp[o + 2];
          if (cluma > 215 && a > 120) brightFringe++;
        }
      }
      assert(lowAlpha > 40, `${label} JPEG expected smooth low-alpha ramp (>40), got ${lowAlpha}`);
      assert(brightFringe === 0, `${label} JPEG left ${brightFringe} bright fringe pixels on dark background`);
    }
  });
  await test('soft matte clears pinched diagonal V-crevices, thin 2px tips, and multi-color outline junctions', async () => {
    const sheet = canvas(600, 600), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 600, 600);
    // Cell 0 (200x200): colored shape with a narrow V-notch, dark outline, and 2px thin whisker tip
    paint.fillStyle = '#f59e3d';
    paint.beginPath();
    paint.moveTo(45, 50);
    paint.lineTo(155, 50);
    paint.lineTo(155, 145);
    paint.lineTo(100, 145);
    paint.lineTo(100, 82); // narrow V-crevice apex
    paint.lineTo(94, 145);
    paint.lineTo(45, 145);
    paint.closePath();
    paint.fill();
    paint.lineWidth = 4;
    paint.strokeStyle = '#12131c';
    paint.stroke();
    // 2px thin dark whisker tip extending into white background
    paint.lineWidth = 2;
    paint.lineCap = 'round';
    paint.beginPath();
    paint.moveTo(45, 72);
    paint.lineTo(24, 62);
    paint.stroke();

    const opts = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' };
    const decoded = await decode(await exportSingleStickerPng(sheet.toDataURL('image/png'), 0, opts, 'original'));
    const raw = pixels(decoded);

    // Ensure no trapped opaque white pocket remains anywhere in the image (V-notch cleared cleanly)
    let opaqueWhitePockets = 0;
    for (let o = 0; o < raw.length; o += 4) {
      if (raw[o + 3] === 255 && raw[o] > 240 && raw[o + 1] > 240 && raw[o + 2] > 240) opaqueWhitePockets++;
    }
    assert(opaqueWhitePockets === 0, `Expected V-crevice to clear cleanly, found ${opaqueWhitePockets} opaque white pocket pixels`);

    // Composite onto dark #1f2025 background and verify zero bright opaque gray halo dots
    const comp = canvas(decoded.width, decoded.height), cc = comp.getContext('2d');
    cc.fillStyle = '#1f2025'; cc.fillRect(0, 0, decoded.width, decoded.height);
    cc.drawImage(decoded, 0, 0);
    const cmp = pixels(comp);
    let brightHalo = 0;
    for (let y = 1; y < decoded.height - 1; y++) {
      for (let x = 1; x < decoded.width - 1; x++) {
        const idx = y * decoded.width + x, o = idx * 4;
        if (raw[o + 3] === 0) continue;
        const touchesZero = raw[(idx - 1) * 4 + 3] === 0 || raw[(idx + 1) * 4 + 3] === 0 || raw[(idx - decoded.width) * 4 + 3] === 0 || raw[(idx + decoded.width) * 4 + 3] === 0;
        if (!touchesZero) continue;
        const cluma = 0.299 * cmp[o] + 0.587 * cmp[o + 1] + 0.114 * cmp[o + 2];
        if (cluma > 105) brightHalo++;
      }
    }
    assert(brightHalo <= 2, `Expected zero bright gray halo on dark background around V-notch/tip, got ${brightHalo}`);
  });
  await test('die-cut white border produces smooth anti-aliased outer contour at 240x240 WeChat size', async () => {
    const sheet = canvas(1536, 1536), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 1536, 1536);
    paint.fillStyle = '#5c7cfa';
    paint.beginPath(); paint.arc(256, 256, 165, 0, Math.PI * 2); paint.fill();
    paint.lineWidth = 10; paint.strokeStyle = '#14151f'; paint.stroke();

    const opts = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 8, smartSeam: false, autoCenter: true, matteMode: 'coverage' };
    const decoded = await decode(await exportSingleStickerPng(sheet.toDataURL('image/png'), 0, opts, 'wechat'));
    assert(decoded.width === 240 && decoded.height === 240, `Expected 240x240 WeChat size, got ${decoded.width}x${decoded.height}`);

    const raw = pixels(decoded);
    let smoothBorderAa = 0, darkSeamOnWhite = 0;
    for (let y = 1; y < 239; y++) {
      for (let x = 1; x < 239; x++) {
        const idx = y * 240 + x, o = idx * 4;
        const a = raw[o + 3];
        if (a === 0) continue;
        const isWhite = raw[o] >= 245 && raw[o + 1] >= 245 && raw[o + 2] >= 245;
        if (isWhite && a >= 20 && a <= 235) smoothBorderAa++;
        // Verify no semi-transparent dark pixel leaks onto outer white border boundary
        const touchesZero = raw[(idx - 1) * 4 + 3] === 0 || raw[(idx + 1) * 4 + 3] === 0 || raw[(idx - 240) * 4 + 3] === 0 || raw[(idx + 240) * 4 + 3] === 0;
        if (touchesZero && raw[o] < 200) darkSeamOnWhite++;
      }
    }
    assert(smoothBorderAa > 200, `Expected smooth anti-aliased white border (>200 AA pixels), got ${smoothBorderAa}`);
    assert(darkSeamOnWhite === 0, `Expected zero dark seam pixels at outer white border edge, got ${darkSeamOnWhite}`);
  });
  await test('soft matte clears enclosed counter-holes in detached dark/colored text while preserving character white eyes and teeth', async () => {
    const sheet = canvas(1536, 1536), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 1536, 1536);

    // Main character in upper half (y ~ 71..279) with white eyes & white teeth
    paint.fillStyle = '#ffcfb0';
    paint.beginPath(); paint.arc(256, 175, 100, 0, Math.PI * 2); paint.fill();
    paint.lineWidth = 8; paint.strokeStyle = '#141418'; paint.stroke();
    paint.fillStyle = '#ffffff';
    paint.beginPath(); paint.arc(224, 160, 14, 0, Math.PI * 2); paint.fill();
    paint.lineWidth = 4; paint.stroke();
    paint.beginPath(); paint.arc(288, 160, 14, 0, Math.PI * 2); paint.fill(); paint.stroke();
    paint.fillRect(232, 200, 48, 16); paint.strokeRect(232, 200, 48, 16);

    // Detached caption glyphs below character (y ~ 340..396) separated by clear white gap
    // 1. Dark hollow square ('口')
    paint.fillStyle = '#0c0c10'; paint.fillRect(110, 340, 52, 52);
    paint.fillStyle = '#ffffff'; paint.fillRect(120, 350, 32, 32);
    // 2. Dark double-slit glyph ('目' / '宵'-style) with one pure white slit and one slightly darkened #efefef slit
    paint.fillStyle = '#101014'; paint.fillRect(220, 340, 56, 56);
    paint.fillStyle = '#ffffff'; paint.fillRect(230, 354, 36, 5);
    paint.fillStyle = '#efefef'; paint.fillRect(230, 376, 36, 5);
    // 3. Saturated red hollow ring ('O')
    paint.strokeStyle = '#d93025'; paint.lineWidth = 10;
    paint.beginPath(); paint.arc(360, 368, 23, 0, Math.PI * 2); paint.stroke();

    const opts = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' };
    for (const [fmt, url] of [['PNG', sheet.toDataURL('image/png')], ['JPEG', sheet.toDataURL('image/jpeg', 0.88)]]) {
      const decoded = await decode(await exportSingleStickerPng(url, 0, opts, 'original'));
      const raw = pixels(decoded);

      // Locate transparent horizontal gap separating character (above) and caption glyphs (below)
      let gapY = -1;
      for (let y = Math.floor(decoded.height * 0.45); y < Math.floor(decoded.height * 0.78); y++) {
        let rowOpaque = false;
        for (let x = 0; x < decoded.width; x++) {
          if (raw[(y * decoded.width + x) * 4 + 3] > 0) { rowOpaque = true; break; }
        }
        if (!rowOpaque) { gapY = y; break; }
      }
      assert(gapY > 0, `${fmt}: expected clear horizontal gap between character and caption`);

      // Upper character half must keep opaque white eyes & teeth
      let preservedWhite = 0;
      for (let y = 0; y < gapY; y++) {
        for (let x = 0; x < decoded.width; x++) {
          const o = (y * decoded.width + x) * 4;
          if (raw[o + 3] === 255 && raw[o] > 240 && raw[o + 1] > 240 && raw[o + 2] > 240) preservedWhite++;
        }
      }
      assert(preservedWhite >= 900, `${fmt}: character white eyes/teeth were damaged (kept ${preservedWhite})`);

      // Lower caption half must have zero trapped opaque white counter-hole pixels and clear enclosed holes
      let trappedWhite = 0, clearedHolePixels = 0;
      for (let y = gapY + 1; y < decoded.height - 1; y++) {
        for (let x = 1; x < decoded.width - 1; x++) {
          const idx = y * decoded.width + x, o = idx * 4;
          const a = raw[o + 3];
          if (a === 255 && raw[o] > 230 && raw[o + 1] > 230 && raw[o + 2] > 230) trappedWhite++;
          if (a === 0) {
            let hitLeft = false, hitRight = false, hitUp = false, hitDown = false;
            for (let dx = 1; dx <= 40; dx++) {
              if (x - dx >= 0 && raw[(y * decoded.width + x - dx) * 4 + 3] >= 200) { hitLeft = true; break; }
            }
            for (let dx = 1; dx <= 40; dx++) {
              if (x + dx < decoded.width && raw[(y * decoded.width + x + dx) * 4 + 3] >= 200) { hitRight = true; break; }
            }
            for (let dy = 1; dy <= 40; dy++) {
              if (y - dy >= gapY && raw[((y - dy) * decoded.width + x) * 4 + 3] >= 200) { hitUp = true; break; }
            }
            for (let dy = 1; dy <= 40; dy++) {
              if (y + dy < decoded.height && raw[((y + dy) * decoded.width + x) * 4 + 3] >= 200) { hitDown = true; break; }
            }
            if (hitLeft && hitRight && hitUp && hitDown) clearedHolePixels++;
          }
        }
      }
      assert(trappedWhite === 0, `${fmt}: found ${trappedWhite} trapped opaque white counter-hole pixels in caption`);
      assert(clearedHolePixels > 400, `${fmt}: expected enclosed glyph counter-holes to clear (>400 px), got ${clearedHolePixels}`);

      // Composite onto dark #1f2025 and verify zero bright white halo along dark glyph inner rims
      const comp = canvas(decoded.width, decoded.height), cc = comp.getContext('2d');
      cc.fillStyle = '#1f2025'; cc.fillRect(0, 0, decoded.width, decoded.height);
      cc.drawImage(decoded, 0, 0);
      const cmp = pixels(comp);
      let brightRimHalo = 0;
      for (let y = gapY + 1; y < decoded.height - 1; y++) {
        for (let x = 1; x < decoded.width - 1; x++) {
          const idx = y * decoded.width + x, o = idx * 4;
          if (raw[o + 3] === 0) continue;
          const touchesZero = raw[(idx - 1) * 4 + 3] === 0 || raw[(idx + 1) * 4 + 3] === 0 || raw[(idx - decoded.width) * 4 + 3] === 0 || raw[(idx + decoded.width) * 4 + 3] === 0;
          if (!touchesZero) continue;
          let darkNeighbor = false;
          for (const no of [(idx - 1) * 4, (idx + 1) * 4, (idx - decoded.width) * 4, (idx + decoded.width) * 4]) {
            if (raw[no + 3] >= 200 && (0.299 * raw[no] + 0.587 * raw[no + 1] + 0.114 * raw[no + 2]) < 80) darkNeighbor = true;
          }
          if (!darkNeighbor) continue;
          const cluma = 0.299 * cmp[o] + 0.587 * cmp[o + 1] + 0.114 * cmp[o + 2];
          if (cluma > 135) brightRimHalo++;
        }
      }
      assert(brightRimHalo === 0, `${fmt}: left ${brightRimHalo} bright white halo pixels on dark glyph inner rim`);
    }
  });
  await test('soft matte clears overlapped dark-outlined caption counter-holes without damaging character eyes, side-eyes, teeth, or clouds', async () => {
    const sheet = canvas(1536, 1536), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 1536, 1536);

    // Main character head (radius 98 with #111111 contour and #f8c8a0 skin)
    paint.fillStyle = '#111111';
    paint.beginPath(); paint.arc(256, 175, 98, 0, Math.PI * 2); paint.fill();
    paint.fillStyle = '#f8c8a0';
    paint.beginPath(); paint.arc(256, 175, 92, 0, Math.PI * 2); paint.fill();

    // Front white eyes
    paint.fillStyle = '#111111';
    paint.fillRect(212, 146, 28, 28);
    paint.fillRect(272, 146, 28, 28);
    paint.fillStyle = '#ffffff';
    paint.fillRect(216, 150, 20, 20);
    paint.fillRect(276, 150, 20, 20);

    // Side-of-head white eye close to outer edge (must stay opaque white)
    paint.fillStyle = '#111111';
    paint.fillRect(330, 164, 18, 22);
    paint.fillStyle = '#ffffff';
    paint.fillRect(333, 167, 12, 16);

    // White teeth inside red mouth (must stay opaque white)
    paint.fillStyle = '#111111';
    paint.fillRect(226, 206, 60, 24);
    paint.fillStyle = '#cc4455';
    paint.fillRect(229, 209, 54, 18);
    paint.fillStyle = '#ffffff';
    paint.fillRect(236, 211, 40, 10);

    // Brown torso touching both head and the overlapped caption below
    paint.fillStyle = '#111111';
    paint.fillRect(190, 260, 132, 95);
    paint.fillStyle = '#8b5a2b';
    paint.fillRect(195, 265, 122, 85);

    // Overlapped cyan caption '口' with dark ink outline fused to bottom of torso
    paint.fillStyle = '#111111';
    paint.fillRect(210, 340, 92, 92);
    paint.fillStyle = '#38c8f4';
    paint.fillRect(220, 350, 72, 72);
    paint.fillStyle = '#111111';
    paint.fillRect(232, 362, 48, 48);
    paint.fillStyle = '#ffffff';
    paint.fillRect(238, 368, 36, 36);

    // Detached white cloud with thin blue outline (must stay opaque white)
    paint.fillStyle = '#2596e8';
    paint.beginPath(); paint.arc(415, 210, 34, 0, Math.PI * 2); paint.fill();
    paint.fillStyle = '#ffffff';
    paint.beginPath(); paint.arc(415, 210, 28, 0, Math.PI * 2); paint.fill();

    const opts = { gridSize: '3x3', removeBackground: true, tolerance: 28, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' };
    const decoded = await decode(await exportSingleStickerPng(sheet.toDataURL('image/png'), 0, opts, 'original'));
    const raw = pixels(decoded);
    const w = decoded.width, h = decoded.height;
    const alphaAt = (x, y) => raw[(y * w + x) * 4 + 3];
    const bboxOf = (match) => {
      let minX = w, maxX = -1, minY = h, maxY = -1, hits = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = (y * w + x) * 4;
          if (!match(raw[o], raw[o + 1], raw[o + 2], raw[o + 3])) continue;
          hits++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      return { hits, minX, maxX, minY, maxY, cx: Math.round((minX + maxX) / 2), cy: Math.round((minY + maxY) / 2) };
    };

    const cyanBox = bboxOf((r, g, b, a) => a === 255 && r < 100 && g > 170 && b > 215);
    assert(cyanBox.hits > 1500, `Expected cyan caption glyph '口' to remain solid, got ${cyanBox.hits}`);
    assert(alphaAt(cyanBox.cx, cyanBox.cy) === 0, `Expected overlapped caption counter-hole center (${cyanBox.cx},${cyanBox.cy}) to be cleared, got alpha=${alphaAt(cyanBox.cx, cyanBox.cy)}`);

    const cloudBox = bboxOf((r, g, b, a) => a === 255 && r < 80 && g > 110 && g < 185 && b > 200);
    assert(cloudBox.hits > 500, `Expected detached cloud outline to remain solid, got ${cloudBox.hits}`);
    assert(alphaAt(cloudBox.cx, cloudBox.cy) === 255, `Expected detached white cloud to stay opaque, got alpha=${alphaAt(cloudBox.cx, cloudBox.cy)}`);

    const headBox = bboxOf((r, g, b, a) => a === 255 && r > 225 && g > 180 && g < 220 && b > 140 && b < 180);
    let headWhite = 0, sideEyeWhite = 0;
    const sideSplitX = headBox.minX + Math.round((headBox.maxX - headBox.minX) * 0.85);
    for (let y = headBox.minY; y <= headBox.maxY; y++) {
      for (let x = headBox.minX; x <= headBox.maxX; x++) {
        const o = (y * w + x) * 4;
        if (raw[o + 3] === 255 && raw[o] > 240 && raw[o + 1] > 240 && raw[o + 2] > 240) {
          headWhite++;
          if (x >= sideSplitX) sideEyeWhite++;
        }
      }
    }
    assert(headWhite >= 1250, `Expected front eyes, side-eye, and teeth to stay opaque white (>=1250 px), got ${headWhite}`);
    assert(sideEyeWhite >= 150, `Expected side-of-head white eye near contour to stay opaque (>=150 px), got ${sideEyeWhite}`);
  });
  await test('soft matte clears enclosed limb-to-head/body pockets while protecting white eyes, bangs-touching eyes, collars, and sleeves', async () => {
    const sheet = canvas(1536, 1536), paint = sheet.getContext('2d');
    paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 1536, 1536);

    // Cell 0 (512x512): saluting chibi boy with enclosed white pocket between raised left arm, head, and blue sleeve,
    // PLUS protected white features: white eyes (left eye touching black hair bangs), white collar under brown overalls,
    // and white right cuff/sleeve on the outer silhouette.
    const tmp = canvas(512, 512), t = tmp.getContext('2d');
    t.fillStyle = '#ffffff'; t.fillRect(0, 0, 512, 512);

    // Head + dark black hair cap
    t.fillStyle = '#101014';
    t.beginPath(); t.arc(265, 195, 108, 0, Math.PI * 2); t.fill();
    t.fillStyle = '#fbc6a4';
    t.beginPath(); t.arc(265, 195, 101, 0, Math.PI * 2); t.fill();
    // Black hair bangs coming down to touch the top of the left white eye, plus a brown bangs lock touching the right white eye
    t.fillStyle = '#101014';
    t.beginPath(); t.arc(265, 185, 108, Math.PI * 1.05, Math.PI * 1.95); t.lineTo(355, 165); t.lineTo(175, 165); t.closePath(); t.fill();
    t.fillStyle = '#8b5a2b';
    t.fillRect(274, 118, 52, 54);
    t.strokeStyle = '#101014';
    t.lineWidth = 6;
    t.strokeRect(274, 118, 52, 54);

    // Front white eyes: left eye top directly touches black bangs, right eye top touches brown bangs (BOTH must stay opaque!)
    t.fillStyle = '#101014';
    t.fillRect(212, 163, 30, 26);
    t.fillRect(284, 170, 30, 26);
    t.fillStyle = '#ffffff';
    t.fillRect(216, 167, 22, 18);
    t.fillRect(288, 174, 22, 18);

    // Torso: blue left sleeve, brown overalls, centered white collar, and white right sleeve on outer contour
    // Left blue sleeve (forms bottom boundary of the saluting arm-head pocket)
    t.fillStyle = '#101014';
    t.fillRect(102, 302, 95, 76);
    t.fillStyle = '#7ec8ff';
    t.fillRect(109, 309, 81, 62);

    // Right white sleeve sitting directly on outer silhouette (must stay opaque white!)
    t.fillStyle = '#101014';
    t.fillRect(334, 302, 74, 76);
    t.fillStyle = '#ffffff';
    t.fillRect(341, 309, 60, 62);

    // Brown overalls torso
    t.fillStyle = '#101014';
    t.fillRect(184, 296, 160, 146);
    t.fillStyle = '#8b5734';
    t.fillRect(191, 303, 146, 132);

    // Centered white collar between chin/neck and brown overalls (must stay opaque white!)
    t.fillStyle = '#101014';
    t.fillRect(228, 294, 72, 34);
    t.fillStyle = '#ffffff';
    t.fillRect(234, 300, 60, 22);

    // Raised saluting left arm: connects from left blue sleeve up to forehead, enclosing a pure white pocket around (138, 275)
    t.fillStyle = '#101014';
    t.beginPath();
    t.moveTo(106, 315);
    t.lineTo(66, 292);
    t.lineTo(132, 178);
    t.lineTo(180, 198);
    t.lineTo(124, 286);
    t.lineTo(136, 312);
    t.closePath();
    t.fill();
    t.fillStyle = '#fbc6a4';
    t.beginPath();
    t.moveTo(108, 308);
    t.lineTo(75, 290);
    t.lineTo(136, 188);
    t.lineTo(170, 202);
    t.lineTo(116, 286);
    t.lineTo(126, 307);
    t.closePath();
    t.fill();

    // Re-stroke head contour cleanly so arm-head contact forms crisp dark seam
    t.strokeStyle = '#101014';
    t.lineWidth = 7;
    t.beginPath(); t.arc(265, 195, 104, 0, Math.PI * 2); t.stroke();

    paint.drawImage(tmp, 0, 0);

    const opts = { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' };
    for (const [fmt, url] of [['PNG', sheet.toDataURL('image/png')], ['JPEG', sheet.toDataURL('image/jpeg', 0.9)]]) {
      const decoded = await decode(await exportSingleStickerPng(url, 0, opts, 'original'));
      const raw = pixels(decoded);
      const w = decoded.width, h = decoded.height;

      // Locate left blue sleeve and brown overalls to align coordinates dynamically after auto-crop
      const bboxOf = (match) => {
        let minX = w, maxX = -1, minY = h, maxY = -1, hits = 0;
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            if (!match(raw[o], raw[o + 1], raw[o + 2], raw[o + 3])) continue;
            hits++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
        return { hits, minX, maxX, minY, maxY };
      };

      const blueSleeve = bboxOf((r, g, b, a) => a === 255 && r < 160 && g > 170 && b > 220);
      assert(blueSleeve.hits > 3500, `${fmt}: expected blue left sleeve intact, got ${blueSleeve.hits}`);
      const shiftX = blueSleeve.minX - 109;
      const shiftY = blueSleeve.minY - 309;
      const alphaAtOrig = (ox, oy) => {
        const x = ox + shiftX, y = oy + shiftY;
        assert(x >= 0 && y >= 0 && x < w && y < h, `${fmt}: coord (${ox},${oy}) out of bounds`);
        return raw[(y * w + x) * 4 + 3];
      };

      // 1. Enclosed arm-head-sleeve pocket center (150, 275) MUST be cleared to transparent!
      assert(alphaAtOrig(150, 275) === 0, `${fmt}: expected arm-head pocket center (150,275) to be transparent, got alpha=${alphaAtOrig(150, 275)}`);
      assert(alphaAtOrig(142, 290) === 0, `${fmt}: expected lower arm-head pocket (142,290) to be transparent, got alpha=${alphaAtOrig(142, 290)}`);

      // 2. Left white eye touching black bangs MUST remain opaque white!
      assert(alphaAtOrig(227, 176) === 255, `${fmt}: bangs-touching left white eye was damaged (alpha=${alphaAtOrig(227, 176)})`);
      // 3. Right white eye touching colored brown bangs MUST remain opaque white!
      assert(alphaAtOrig(299, 183) === 255, `${fmt}: brown-bangs-touching right white eye was damaged (alpha=${alphaAtOrig(299, 183)})`);
      // 4. Centered white collar between chin and overalls MUST remain opaque white!
      assert(alphaAtOrig(264, 311) === 255, `${fmt}: centered white collar was damaged (alpha=${alphaAtOrig(264, 311)})`);
      // 5. Outer white right sleeve MUST remain opaque white!
      assert(alphaAtOrig(370, 340) === 255, `${fmt}: outer white right sleeve was damaged (alpha=${alphaAtOrig(370, 340)})`);
    }
  });
  await test('uncentered zoom and shift sample only the chosen sticker, even at a touching edge', async () => {
    for (const paper of ['#f2dfbb', null]) {
      const sheet = canvas(300), ctx = sheet.getContext('2d');
      if (paper) { ctx.fillStyle = paper; ctx.fillRect(0, 0, 300, 300); }
      ctx.fillStyle = '#fc0400'; ctx.fillRect(18, 18, 264, 264);
      ctx.fillStyle = '#1010e0'; ctx.fillRect(100, 100, 100, 100);
      const options = {
        gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0,
        smartSeam: false, autoCenter: false, pixelEdges: true,
        cellAdjustments: { 4: { zoom: 0.8, offsetX: 0.2, offsetY: -0.2 } },
      };
      for (const [preset, side, start] of [['original', 100, 0], ['wechat', 240, 70]]) {
        const expected = canvas(side), paint = expected.getContext('2d');
        if (paper) { paint.fillStyle = paper; paint.fillRect(start, start, 100, 100); }
        // An 80px cell shifted 16px on each axis leaves only 74px inside the frame.
        paint.fillStyle = '#1010e0'; paint.fillRect(start + 26, start, 74, 74);
        const png = await exportSingleStickerPng(sheet.toDataURL(), 4, options, preset);
        matchesCrop(await decode(png), expected, 0, 0, side, side);
      }
    }
  });
  await test('fractional crop edges do not punch a translucent seam through opaque paper', async () => {
    const sheet = canvas(300), ctx = sheet.getContext('2d');
    ctx.fillStyle = '#f2dfbb'; ctx.fillRect(0, 0, 300, 300);
    ctx.fillStyle = '#1010e0'; ctx.fillRect(120, 120, 60, 60);
    const png = await exportSingleStickerPng(sheet.toDataURL(), 4, {
      gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0,
      autoCenter: false, cellAdjustments: { 4: { zoom: 0.83, offsetX: 0.08, offsetY: -0.17 } },
    }, 'original');
    const data = pixels(await decode(png));
    for (let i = 3; i < data.length; i += 4) assert(data[i] === 255, 'Unexpected transparent seam');
  });
  await test('manual edits reuse the transparency check only for the same source cell', async () => {
    const sheet = canvas(300), ctx = sheet.getContext('2d');
    ctx.fillStyle = '#f2dfbb'; ctx.fillRect(0, 0, 300, 300);
    const opaque = sheet.toDataURL();
    ctx.clearRect(100, 100, 100, 100);
    ctx.fillStyle = '#1010e0'; ctx.fillRect(120, 120, 60, 60);
    const mixed = sheet.toDataURL();
    const options = { gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0, autoCenter: false };
    const outputs = [];
    const read = CanvasRenderingContext2D.prototype.getImageData;
    let reads = 0;
    CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h, ...rest) {
      if (w === 100 && h === 100) reads++;
      return read.call(this, x, y, w, h, ...rest);
    };
    try {
      for (const [url, index, alpha] of [[mixed, 4, 0], [mixed, 5, 255], [opaque, 4, 255], [mixed, 4, 0]]) {
        for (const [zoom, preset] of [[0.8, 'original'], [0.9, 'wechat']]) {
          const cellAdjustments = { [index]: { zoom, offsetX: 0.1 } };
          const blob = await exportSingleStickerPng(url, index, { ...options, cellAdjustments }, preset);
          outputs.push([blob, alpha]);
        }
      }
    } finally {
      CanvasRenderingContext2D.prototype.getImageData = read;
    }
    assert(reads <= 3, `Expected at most one read per source cell, got ${reads}`);
    for (const [blob, alpha] of outputs) {
      const result = await decode(blob);
      const start = (result.width - 100) / 2;
      assert(pixels(result)[(start * result.width + start) * 4 + 3] === alpha, 'Stale transparency after changing cells or sheets');
    }
  });
  await test('uncentered edits keep local transparency on sheets with opaque borders', async () => {
    for (const transparentEdge of [true, false]) {
      const sheet = canvas(300), ctx = sheet.getContext('2d');
      ctx.fillStyle = '#f2dfbb'; ctx.fillRect(0, 0, 300, 300);
      if (transparentEdge) ctx.clearRect(100, 100, 100, 100);
      ctx.fillStyle = '#1010e0'; ctx.fillRect(120, 120, 60, 60);
      ctx.clearRect(130, 130, 40, 40);
      ctx.fillStyle = 'rgba(10, 20, 30, 0.5)'; ctx.fillRect(140, 140, 20, 20);
      const options = {
        gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0,
        autoCenter: false, cellAdjustments: { 4: { zoom: 0.8, offsetX: 0.1 } },
      };
      const result = await decode(await exportSingleStickerPng(sheet.toDataURL(), 4, options, 'original'));
      const data = pixels(result);
      const alphaAt = (x, y) => data[(y * result.width + x) * 4 + 3];
      assert(alphaAt(0, 0) === (transparentEdge ? 0 : 255), 'Exposed margin must match the cell background');
      assert(alphaAt(38, 50) === 255, 'Solid part of the sticker must stay opaque');
      assert(alphaAt(46, 50) === 0, 'Paper filled the transparent opening');
      assert(Math.abs(alphaAt(58, 50) - 128) <= 1, 'Paper flattened translucent details');
    }
  });
  await test('invalid data URLs fail on every attempt and a working PNG fallback still loads', async () => {
    const { canvasToPreviewUrl } = await import('./sticker-processor.js');
    const sheet = canvas(64);
    const valid = sheet.toDataURL();
    sheet.toBlob = done => done(null);
    sheet.toDataURL = () => 'data:image/png;base64,YmFk';
    for (let i = 0; i < 2; i++) {
      const failed = await canvasToPreviewUrl(sheet).then(() => false, () => true);
      assert(failed, 'A corrupt data URL must not be returned as a preview');
    }
    sheet.toDataURL = () => valid;
    assert(await canvasToPreviewUrl(sheet) === valid, 'A valid data URL must still work');
  });
  await test('a failed preview batch releases its partial results while leaving other callers valid', async () => {
    const { loadStickerImage, resetPreviewUrlCache, revokeStickerPreviews } = await import('./sticker-processor.js');
    const sheet = canvas(300);
    const url = sheet.toDataURL();
    const image = await loadStickerImage(url);
    const opts = { gridSize:'3x3', removeBackground:false, tolerance:32, whiteBorderPx:0 };
    const kept = await sliceStickerPreviewCells(url, opts, [0], null);
    const encode = HTMLCanvasElement.prototype.toBlob;
    const fallback = HTMLCanvasElement.prototype.toDataURL;
    let calls = 0;
    try {
      HTMLCanvasElement.prototype.toBlob = function (done, ...args) {
        if (++calls > 1) return done(null);
        return encode.call(this, done, ...args);
      };
      HTMLCanvasElement.prototype.toDataURL = () => 'data:,';
      let failed = false;
      try {
        await sliceStickerPreviewCells(url, opts, [0, 1, 2], null);
      } catch (error) {
        failed = error.message === 'Preview encoding failed';
      }
      assert(failed && calls === 3, 'An empty fallback must fail a partially cached batch');
    } finally {
      HTMLCanvasElement.prototype.toBlob = encode;
      HTMLCanvasElement.prototype.toDataURL = fallback;
    }
    resetPreviewUrlCache(image);
    assert((await fetch(kept[0].dataUrl)).ok, 'The existing caller still needs its URL');
    revokeStickerPreviews(kept);
    const revoked = await fetch(kept[0].dataUrl).then(() => false, () => true);
    assert(revoked, 'A failed batch must not leak its additional reference');
  });
  await test('preview cache distinguishes native, rectangular and downscaled sticker frames', async () => {
    const sheet = canvas(300), ctx = sheet.getContext('2d');
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 300, 300);
    ctx.fillStyle = '#151525'; ctx.fillRect(120, 120, 60, 60);
    const url = sheet.toDataURL();
    const opts = { gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0, autoCenter: true };
    const native = await sliceStickerPreview(url, opts, null);
    assert(native[4].width === 66 && native[4].height === 66, 'Native preview must fit the native frame');
    for (const [width, height, w, h] of [[370, 320, 370, 320], [512, 512, 384, 384], [512, 320, 384, 240]]) {
      const [cell] = await sliceStickerPreviewCells(url, opts, [4], { width, height });
      assert(cell.width === w && cell.height === h, 'Preview frame has the wrong aspect ratio or size');
      const image = await decode(await (await fetch(cell.dataUrl)).blob());
      assert(image.width === w && image.height === h, 'Encoded thumbnail must match reported dimensions');
      const row = image.getContext('2d').getImageData(0, Math.floor(h / 2), w, 1).data;
      const ink = row.filter((value, i) => i % 4 === 0 && value < 100).length;
      assert(Math.abs(ink - 60 * w / width) <= 1, 'Resizing changed the relative width of the subject');
    }
    const [again] = await sliceStickerPreviewCells(url, opts, [4], null);
    assert(again.dataUrl === native[4].dataUrl, 'Reopening native output should reuse the original thumbnail');
  });
  await test('autoCenter keeps detached one-pixel marks around a large opaque sticker', async () => {
    const sheet = canvas(900), ctx = sheet.getContext('2d');
    ctx.fillStyle = '#fff5ed';
    ctx.fillRect(0, 0, 900, 900);
    ctx.translate(300, 300);
    ctx.fillStyle = '#151525';
    ctx.fillRect(80, 80, 110, 130);
    // The main shape covers even samples. These four extremes are on odd rows or columns.
    ctx.fillStyle = '#dc3528';
    ctx.fillRect(31, 63, 1, 91);
    ctx.fillRect(229, 89, 1, 1);
    ctx.fillRect(55, 33, 55, 1);
    ctx.fillRect(127, 231, 1, 1);
    const options = { gridSize: '3x3', removeBackground: false, autoCenter: true, tolerance: 32, whiteBorderPx: 0 };
    const url = sheet.toDataURL();
    // The full subject spans 199×199 pixels. Native padding is 10px on each side.
    for (const [preset, side, pad] of [['original', 219, 10], ['wechat', 240, 21]]) {
      const image = await decode(await exportSingleStickerPng(url, 4, options, preset));
      matchesCrop(image, sheet, 331 - pad, 333 - pad, side, side);
    }
  });
  await test('autoCenter reuses measurements across edits but respects cell tolerance, grid and sheet', async () => {
    const sheet = canvas(1200), ctx = sheet.getContext('2d');
    ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1200, 1200);
    ctx.fillStyle = '#151525'; ctx.fillRect(80, 120, 60, 60);
    ctx.fillStyle = '#c8c8c8'; ctx.fillRect(325, 121, 1, 1);
    const paper = sheet.toDataURL();
    ctx.clearRect(0, 0, 1200, 1200);
    ctx.fillStyle = '#151525'; ctx.fillRect(90, 110, 40, 40);
    const transparent = sheet.toDataURL();
    const options = { gridSize: '3x3', removeBackground: false, autoCenter: true, tolerance: 32, whiteBorderPx: 0 };
    const read = CanvasRenderingContext2D.prototype.getImageData;
    let reads = 0;
    CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h, ...rest) {
      if (w === 400 && h === 400) reads++;
      return read.call(this, x, y, w, h, ...rest);
    };
    const width = async (url, settings) => (await decode(await exportSingleStickerPng(url, 0, settings, 'original'))).width;
    try {
      assert(await width(paper, options) === 270, 'Missing pale mark');
      for (const zoom of [0.75, 1.25]) {
        assert(await width(paper, { ...options, cellAdjustments: { 0: { zoom } } }) === 270, 'Zoom changed the frame');
      }
      assert(reads === 1, `Expected a single measurement across zoom changes, got ${reads}`);
      assert(await width(transparent, options) === 44, 'Reused another sheet');
      assert(await width(paper, { ...options, cellAdjustments: { 0: { tolerance: 64 } } }) === 66, 'Stale tolerance');
      assert(await width(paper, options) === 270, 'Stale override');
      assert(await width(paper, { ...options, gridSize: '4x4' }) === 66, 'Reused a different grid');
    } finally {
      CanvasRenderingContext2D.prototype.getImageData = read;
    }
  });
  await test('autoCenter places manual edits on a stable canvas without removing the background', async () => {
    for (const paper of ['#ffe0bc', null]) {
      const sheet = canvas(360), ctx = sheet.getContext('2d');
      if (paper) { ctx.fillStyle = paper; ctx.fillRect(0, 0, 360, 360); }
      ctx.fillStyle = '#151525';
      ctx.fillRect(138, 157, 40, 60); // Off-center subject in the middle cell.
      const url = sheet.toDataURL();
      const options = { gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0, autoCenter: true, pixelEdges: true };
      for (const [preset, side, x, y] of [['original', 66, 24, 2], ['wechat', 240, 128, 72]]) {
        const expected = canvas(side), paint = expected.getContext('2d');
        if (paper) { paint.fillStyle = paper; paint.fillRect(0, 0, side, side); }
        paint.fillStyle = '#151525';
        paint.fillRect(x, y, 32, 48);
        const cellAdjustments = { 4: { zoom: 0.8, offsetX: 0.1, offsetY: -0.1 } };
        const png = await exportSingleStickerPng(url, 4, { ...options, cellAdjustments }, preset);
        matchesCrop(await decode(png), expected, 0, 0, side, side);
      }
    }
  });
  await test('native transparent sheet preserves alpha through autoCenter, crop adjustments, and classic cutout', async () => {
    const sheet = canvas(900), ctx = sheet.getContext('2d');
    // Leave background completely transparent (alpha=0) and paint an off-center sticker with a white belly in cell 0
    ctx.fillStyle = '#FF6B6B';
    ctx.fillRect(60, 70, 120, 120);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(90, 100, 60, 60);
    const url = sheet.toDataURL('image/png');

    // 1. Default exporter mode (removeBackground=false, autoCenter=true) resizing to WeChat 240x240 MUST keep transparent corners!
    const centered = await decode(await exportSingleStickerPng(
      url,
      0,
      { gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0, smartSeam: false, autoCenter: true },
      'wechat'
    ));
    const centeredPx = pixels(centered);
    assert(centered.width === 240 && centered.height === 240, `Expected 240x240, got ${centered.width}x${centered.height}`);
    assert(centeredPx[3] === 0, `Top-left corner should stay transparent (got alpha=${centeredPx[3]})`);
    assert(centeredPx[centeredPx.length - 1] === 0, `Bottom-right corner should stay transparent (got alpha=${centeredPx[centeredPx.length - 1]})`);
    const midOff = (120 * 240 + 120) * 4;
    assert(centeredPx[midOff] === 255 && centeredPx[midOff + 1] === 255 && centeredPx[midOff + 2] === 255 && centeredPx[midOff + 3] === 255,
      'White subject interior should remain centered and opaque');

    // 2. Per-cell zoom/offset adjustment with removeBackground=false MUST keep transparent borders (no white fill)
    const zoomed = await decode(await exportSingleStickerPng(
      url,
      0,
      {
        gridSize: '3x3', removeBackground: false, tolerance: 32, whiteBorderPx: 0, smartSeam: false, autoCenter: false,
        cellAdjustments: { 0: { zoom: 0.85, offsetX: 0.08, offsetY: -0.05 } },
      },
      'original'
    ));
    const zoomedPx = pixels(zoomed);
    assert(zoomedPx[3] === 0, `Zoomed cell corner should stay transparent (got alpha=${zoomedPx[3]})`);

    // 3. Classic cutout mode on a native-alpha sheet MUST protect white foreground pixels touching transparent background
    const whiteEdgeSheet = canvas(900), wCtx = whiteEdgeSheet.getContext('2d');
    wCtx.fillStyle = '#FFFFFF';
    wCtx.fillRect(90, 90, 120, 120);
    const classicOut = await decode(await exportSingleStickerPng(
      whiteEdgeSheet.toDataURL('image/png'),
      0,
      { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'classic' },
      'wechat'
    ));
    const classicPx = pixels(classicOut);
    const cMid = (120 * 240 + 120) * 4;
    assert(classicPx[3] === 0, 'Classic mode outer corner should remain transparent');
    assert(classicPx[cMid + 3] === 255 && classicPx[cMid] === 255, 'Classic mode must not erase pure white foreground on native-alpha sheet');
  });
  await test('soft matte removes colored gradient, edge-touching, and stray-alpha opaque backgrounds without leaving color behind', async () => {
    // 1. Subtle colored gradient background (delta > 24 across cell, which used to trigger uncertain-background)
    const gradSheet = canvas(900), gCtx = gradSheet.getContext('2d');
    const grad = gCtx.createLinearGradient(0, 0, 300, 300);
    grad.addColorStop(0, '#f7e4d4');
    grad.addColorStop(1, '#dec6b2');
    gCtx.fillStyle = grad;
    gCtx.fillRect(0, 0, 900, 900);
    gCtx.fillStyle = '#1e1b2e';
    gCtx.beginPath(); gCtx.arc(150, 150, 75, 0, Math.PI * 2); gCtx.fill();
    gCtx.fillStyle = '#ff6b6b';
    gCtx.beginPath(); gCtx.arc(150, 150, 65, 0, Math.PI * 2); gCtx.fill();

    const gradOut = await decode(await exportSingleStickerPng(
      gradSheet.toDataURL('image/png'),
      0,
      { gridSize: '3x3', removeBackground: true, tolerance: 36, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' },
      'wechat'
    ));
    const gradPx = pixels(gradOut);
    assert(gradPx[3] === 0, `Gradient colored background top-left should be cleared (alpha=${gradPx[3]})`);
    assert(gradPx[(239 * 240 + 239) * 4 + 3] === 0, 'Gradient colored background bottom-right should be cleared');
    const gMid = (120 * 240 + 120) * 4;
    assert(gradPx[gMid + 3] === 255 && gradPx[gMid] > 230, 'Foreground center must remain opaque red');

    // 2. Cell where subject touches >35% of the cell perimeter on a colored background (strict 70% border consensus fails)
    const edgeSheet = canvas(900), eCtx = edgeSheet.getContext('2d');
    eCtx.fillStyle = '#d9ecff';
    eCtx.fillRect(0, 0, 900, 900);
    // Large subject touching the entire bottom edge and most of the right edge of cell 0 (300x300)
    eCtx.fillStyle = '#22223b';
    eCtx.fillRect(0, 210, 300, 90);
    eCtx.fillRect(210, 40, 90, 260);
    eCtx.fillStyle = '#ffb703';
    eCtx.fillRect(60, 80, 140, 140);

    const edgeOut = await decode(await exportSingleStickerPng(
      edgeSheet.toDataURL('image/png'),
      0,
      { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'coverage' },
      'wechat'
    ));
    const edgePx = pixels(edgeOut);
    assert(edgePx[3] === 0, `Edge-touching colored cell corner should be transparent (alpha=${edgePx[3]})`);
    let remainingBlueBg = 0;
    for (let o = 0; o < edgePx.length; o += 4) {
      if (edgePx[o + 3] > 200 && Math.abs(edgePx[o] - 0xd9) <= 8 && Math.abs(edgePx[o + 1] - 0xec) <= 8 && Math.abs(edgePx[o + 2] - 0xff) <= 8) {
        remainingBlueBg++;
      }
    }
    assert(remainingBlueBg === 0, `Expected colored background to be fully removed, found ${remainingBlueBg} opaque blue pixels`);

    // 3. Opaque colored sheet with an isolated stray alpha=254 pixel must NOT be misclassified as native-alpha
    const straySheet = canvas(900), sCtx = straySheet.getContext('2d');
    sCtx.fillStyle = '#e8f5e9';
    sCtx.fillRect(0, 0, 900, 900);
    sCtx.fillStyle = '#3a86ff';
    sCtx.fillRect(90, 90, 120, 120);
    const strayImg = sCtx.getImageData(0, 0, 900, 900);
    strayImg.data[(150 * 900 + 150) * 4 + 3] = 254;
    sCtx.putImageData(strayImg, 0, 0);
    const strayUrl = straySheet.toDataURL('image/png');
    for (const matteMode of ['coverage', 'classic']) {
      const strayOut = await decode(await exportSingleStickerPng(
        strayUrl,
        0,
        { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode },
        'wechat'
      ));
      const strayPx = pixels(strayOut);
      assert(strayPx[3] === 0, `${matteMode}: opaque colored sheet with stray alpha=254 must clear background (alpha=${strayPx[3]})`);
      const sMid = (120 * 240 + 120) * 4;
      assert(strayPx[sMid + 3] >= 250 && strayPx[sMid + 2] > 220, `${matteMode}: blue subject center must stay intact`);
    }

    // 4. Non-square opaque AI cover asset cuts out its colored background instead of aborting on transparent letterbox margins
    const aiCover = canvas(480, 320), cCtx = aiCover.getContext('2d');
    cCtx.fillStyle = '#ffe5ec';
    cCtx.fillRect(0, 0, 480, 320);
    cCtx.fillStyle = '#1e1b2e';
    cCtx.beginPath(); cCtx.arc(240, 160, 95, 0, Math.PI * 2); cCtx.fill();
    cCtx.fillStyle = '#ff8fab';
    cCtx.beginPath(); cCtx.arc(240, 160, 85, 0, Math.PI * 2); cCtx.fill();
    const coverCanvas = await renderStoreCoverCanvas({
      masterImageUrl: strayUrl,
      sliceOptions: { gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, matteMode: 'coverage' },
      coverCellIndex: 0,
      aiCoverUrl: aiCover.toDataURL('image/png'),
      size: 240,
    });
    const coverPx = pixels(coverCanvas);
    assert(coverPx[3] === 0, `Non-square AI cover outer corner must be transparent (alpha=${coverPx[3]})`);
    let remainingPinkBg = 0;
    for (let o = 0; o < coverPx.length; o += 4) {
      if (coverPx[o + 3] > 200 && Math.abs(coverPx[o] - 0xff) <= 8 && Math.abs(coverPx[o + 1] - 0xe5) <= 8 && Math.abs(coverPx[o + 2] - 0xec) <= 8) {
        remainingPinkBg++;
      }
    }
    assert(remainingPinkBg === 0, `Non-square AI cover left ${remainingPinkBg} opaque pink background pixels`);

    // 5. Classic cutout with zoom/offset on colored background uses sheet background color (not #FFFFFF) and zeroes RGB
    const zoomedColored = await decode(await exportSingleStickerPng(
      strayUrl,
      0,
      {
        gridSize: '3x3', removeBackground: true, tolerance: 32, whiteBorderPx: 0, smartSeam: false, matteMode: 'classic',
        cellAdjustments: { 0: { zoom: 0.85, offsetX: 0.08, offsetY: -0.05 } },
      },
      'wechat'
    ));
    const zcPx = pixels(zoomedColored);
    assert(zcPx[3] === 0 && zcPx[0] === 0 && zcPx[1] === 0 && zcPx[2] === 0,
      `Zoomed classic cutout on colored sheet should clear corner to (0,0,0,0), got (${zcPx[0]},${zcPx[1]},${zcPx[2]},${zcPx[3]})`);
    let remainingGreenBg = 0;
    for (let o = 0; o < zcPx.length; o += 4) {
      if (zcPx[o + 3] > 200 && Math.abs(zcPx[o] - 0xe8) <= 8 && Math.abs(zcPx[o + 1] - 0xf5) <= 8 && Math.abs(zcPx[o + 2] - 0xe9) <= 8) {
        remainingGreenBg++;
      }
    }
    assert(remainingGreenBg === 0, `Zoomed classic cutout left ${remainingGreenBg} opaque green background pixels`);
  });
  await test('smartSeam separates wide bottom-row sticker spillover without bleeding into penultimate cell (white & native-alpha sheets)', async () => {
    // Reproduces the real 4x4 failure mode:
    // - Upper rows (rows 0..2) occupy standard column boundaries around x=1152 (cols 2 & 3 on 1536x1536),
    //   locking any global column seam near x=1152.
    // - In row 3 (bottom row), cell 14 (penultimate, col 2) is a compact upright sticker ending at x=1060,
    //   while cell 15 (last, col 3) is a wide reclining sticker whose left shoe/sole extends left to x=1100
    //   (well across the nominal x=1152 seam!).
    for (const nativeAlpha of [false, true]) {
      const sheet = canvas(1536, 1536), ctx = sheet.getContext('2d');
      if (!nativeAlpha) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 1536, 1536);
      }
      // Draw rows 0..2 centered in each 384x384 cell so column 2 reaches x=1124 and column 3 starts at x=1178
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++) {
          ctx.fillStyle = '#4c6ef5';
          ctx.fillRect(c * 384 + 26, r * 384 + 40, 330, 300);
        }
      }
      // Row 3, cols 0 & 1 normal
      for (let c = 0; c < 2; c++) {
        ctx.fillStyle = '#4c6ef5';
        ctx.fillRect(c * 384 + 40, 3 * 384 + 40, 300, 300);
      }
      // Row 3, col 2 (cell 14, penultimate): upright green subject occupying x=[810..1055], y=[1195..1490]
      ctx.fillStyle = '#2b8a3e';
      ctx.fillRect(810, 1195, 245, 295);
      // Row 3, col 3 (cell 15, last): wide red reclining body occupying x=[1170..1490], y=[1210..1490],
      // PLUS its white-and-blue shoe sticking left across x=1152 to x=1102..1180, y=[1370..1470]!
      ctx.fillStyle = '#e03131';
      ctx.fillRect(1170, 1210, 320, 280);
      ctx.fillStyle = '#1971c2';
      ctx.fillRect(1102, 1370, 78, 100);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(1110, 1385, 42, 70);

      const url = sheet.toDataURL('image/png');
      const opts = {
        gridSize: '4x4',
        removeBackground: !nativeAlpha,
        tolerance: 32,
        whiteBorderPx: 0,
        smartSeam: true,
        autoCenter: true,
        matteMode: 'coverage',
      };

      const cell14 = await decode(await exportSingleStickerPng(url, 14, opts, 'wechat'));
      const cell15 = await decode(await exportSingleStickerPng(url, 15, opts, 'wechat'));
      const px14 = pixels(cell14);
      const px15 = pixels(cell15);

      let green14 = 0, blue14 = 0, red14 = 0;
      for (let o = 0; o < px14.length; o += 4) {
        if (px14[o + 3] < 128) continue;
        if (px14[o + 1] > 100 && px14[o] < 80 && px14[o + 2] < 100) green14++;
        if (px14[o + 2] > 140 && px14[o] < 80) blue14++;
        if (px14[o] > 180 && px14[o + 1] < 80) red14++;
      }
      let blue15 = 0, red15 = 0, white15 = 0, green15 = 0;
      for (let o = 0; o < px15.length; o += 4) {
        if (px15[o + 3] < 128) continue;
        if (px15[o + 1] > 100 && px15[o] < 80 && px15[o + 2] < 100) green15++;
        if (px15[o + 2] > 140 && px15[o] < 80) blue15++;
        if (px15[o] > 180 && px15[o + 1] < 80) red15++;
        if (px15[o] > 235 && px15[o + 1] > 235 && px15[o + 2] > 235) white15++;
      }

      const mode = nativeAlpha ? 'native-alpha' : 'white-bg';
      assert(green14 > 15000, `${mode}: cell 14 must preserve its green subject (${green14})`);
      assert(blue14 === 0 && red14 === 0, `${mode}: cell 14 must have ZERO bleed from cell 15's shoe/body (blue=${blue14}, red=${red14})`);
      assert(red15 > 15000, `${mode}: cell 15 must preserve its red body (${red15})`);
      assert(blue15 > 1000 && white15 > 500, `${mode}: cell 15 must keep its entire protruding blue/white shoe (blue=${blue15}, white=${white15})`);
      assert(green15 === 0, `${mode}: cell 15 must have ZERO bleed from cell 14 (green=${green15})`);
    }
  });
  await test('smartSeam isolates interlocking adjacent stickers via component bleed masking when no straight vertical seam exists', async () => {
    // Hardest case: in row 3, cell 14's upper-right ear/accent reaches x=1138 (y=1200..1260),
    // while cell 15's lower-left shoe reaches x=1085 (y=1380..1480). No straight vertical line
    // can separate x=1138 (cell 14) from x=1085 (cell 15), yet the two stickers are separate
    // connected components! Component-level bleed masking must give cell 14 its full upper-right
    // subject with zero blue shoe, and cell 15 its full blue shoe with zero green ear.
    for (const nativeAlpha of [false, true]) {
      const sheet = canvas(1536, 1536), ctx = sheet.getContext('2d');
      if (!nativeAlpha) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 1536, 1536);
      }
      for (let i = 0; i < 14; i++) {
        const c = i % 4, r = Math.floor(i / 4);
        ctx.fillStyle = '#4c6ef5';
        ctx.fillRect(c * 384 + 45, r * 384 + 45, 290, 290);
      }
      // Cell 14 (green): body x=[810..1050], y=[1195..1490], plus upper-right arm reaching x=1138 at y=[1200..1260]
      ctx.fillStyle = '#2b8a3e';
      ctx.fillRect(810, 1195, 240, 295);
      ctx.fillRect(1040, 1200, 98, 60);
      // Cell 15 (red + blue shoe): body x=[1175..1495], y=[1205..1490], plus lower-left blue shoe reaching x=1085 at y=[1385..1475]
      ctx.fillStyle = '#e03131';
      ctx.fillRect(1175, 1205, 320, 285);
      ctx.fillStyle = '#1971c2';
      ctx.fillRect(1085, 1385, 95, 90);

      const url = sheet.toDataURL('image/png');
      const opts = {
        gridSize: '4x4',
        removeBackground: !nativeAlpha,
        tolerance: 32,
        whiteBorderPx: 0,
        smartSeam: true,
        autoCenter: true,
        matteMode: 'coverage',
      };

      const cell14 = await decode(await exportSingleStickerPng(url, 14, opts, 'wechat'));
      const cell15 = await decode(await exportSingleStickerPng(url, 15, opts, 'wechat'));
      const px14 = pixels(cell14);
      const px15 = pixels(cell15);

      let green14 = 0, blue14 = 0, red14 = 0;
      for (let o = 0; o < px14.length; o += 4) {
        if (px14[o + 3] < 128) continue;
        if (px14[o + 1] > 100 && px14[o] < 80 && px14[o + 2] < 100) green14++;
        if (px14[o + 2] > 140 && px14[o] < 80) blue14++;
        if (px14[o] > 180 && px14[o + 1] < 80) red14++;
      }
      let green15 = 0, blue15 = 0, red15 = 0;
      for (let o = 0; o < px15.length; o += 4) {
        if (px15[o + 3] < 128) continue;
        if (px15[o + 1] > 100 && px15[o] < 80 && px15[o + 2] < 100) green15++;
        if (px15[o + 2] > 140 && px15[o] < 80) blue15++;
        if (px15[o] > 180 && px15[o + 1] < 80) red15++;
      }

      const mode = nativeAlpha ? 'native-alpha' : 'white-bg';
      assert(green14 > 15000, `${mode}: interlocking cell 14 must preserve its green subject (${green14})`);
      assert(blue14 === 0 && red14 === 0, `${mode}: interlocking cell 14 must mask out cell 15's shoe completely (blue=${blue14}, red=${red14})`);
      assert(red15 > 15000 && blue15 > 1500, `${mode}: interlocking cell 15 must keep its entire body and protruding shoe (red=${red15}, blue=${blue15})`);
      assert(green15 === 0, `${mode}: interlocking cell 15 must mask out cell 14's arm completely (green=${green15})`);
    }
  });
  document.title = `PASS ${passed} slicer browser checks`;
  output.textContent += `\n${passed} checks passed. No AI or production APIs called.`;
}
run().catch(error => {
  document.title = 'FAIL slicer browser checks';
  output.textContent += `\nFAIL ${error.stack}`;
});
