import JSZip from './jszip.js';
import { encodePngWithinBudget, exportStoreSubmissionZip, renderStoreStickerFile } from './store-assets.js';
import { motionSamples, renderAnimatedStickerGif } from './animator.js';
import { exportSpriteClipForPlatform, renderSpriteClipPreview } from './sprite-animator.js';
import { exportSingleStickerPng, exportStickerPackZip, sliceStickerPreview } from './sticker-processor.js';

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
  for (const platform of ['line', 'slack']) await test(`${platform}: encoded cycle matches actual reported frames, timing and loops`, async () => {
    const sheet = canvas(512), paint = sheet.getContext('2d');
    const noise = paint.createImageData(512, 512);
    let seed = 17;
    for (let offset = 0; offset < noise.data.length; offset += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noise.data.set([seed >>> 24, seed >>> 16 & 255, seed >>> 8 & 255, 255], offset);
    }
    paint.putImageData(noise, 0, 0);
    for (let id = 0; id < 16; id++) {
      paint.fillStyle = `rgb(${id * 16},0,0)`;
      paint.fillRect(id % 4 * 128 + 56, Math.floor(id / 4) * 128 + 56, 16, 16);
    }
    const output = await exportSpriteClipForPlatform(sheet.toDataURL(), { gridSize: '4x4',
      cellIndices: Array.from({ length: 16 }, (_, id) => id), removeBackground: false, tolerance: 32,
      whiteBorderPx: 0, smartSeam: false, alignMode: 'none', fps: 8, loopMode: 'pingpong' }, platform);
    const decoder = new ImageDecoder({ data: await output.blob.arrayBuffer(), type: output.mimeType });
    try {
      await decoder.tracks.ready;
      const track = decoder.tracks.selectedTrack;
      assert(track.frameCount === output.frameCount && track.frameCount === output.playback.sequence.length, 'Incorrect encoded frame count');
      assert(track.repetitionCount === (output.playback.numPlays ? output.playback.numPlays - 1 : Infinity), 'Wrong loop count');
      const durations = [];
      for (let pos = 0; pos < track.frameCount; pos++) {
        const { image } = await decoder.decode({ frameIndex: pos });
        durations.push(image.duration / 1000);
        if (platform === 'line') {
          const sample = canvas(1).getContext('2d');
          sample.drawImage(image, 135, 135, 1, 1, 0, 0, 1, 1);
          assert(sample.getImageData(0,0,1,1).data[0] === output.playback.sequence[pos] * 16, 'Missing or out-of-order APNG pose');
        }
        image.close();
      }
      assert(JSON.stringify(durations) === JSON.stringify(output.playback.delaysMs), 'Incorrect encoded frame delays');
      assert(Math.abs(durations.reduce((sum, ms) => sum + ms, 0) - 3750) <= 5, 'Cycle duration changed');
      if (platform === 'slack') assert(output.playback.reasons.includes('cycle-sampled'), 'Budget fallback not exercised');
    } finally { decoder.close(); }
  });
  await test('single-sticker shake uses preview poses and clock even at reduced frame count', async () => {
    const tile = canvas(96), paint = tile.getContext('2d');
    paint.fillRect(40,40,16,16);
    for (const frames of [12, 8]) {
      const poses = motionSamples('shake', frames);
      const blob = renderAnimatedStickerGif(tile, 'shake', { size: 96, frames });
      const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type: 'image/gif' });
      for (let index = 0; index < frames; index++) {
        const { image } = await decoder.decode({ frameIndex: index });
        const surface = canvas(96), ctx = surface.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const data = pixels(surface);
        let mass = 0, sumX = 0, sumY = 0;
        for (let pos = 0; pos < 96*96; pos++) if (data[pos*4+3]) { mass++; sumX += pos % 96; sumY += Math.floor(pos / 96); }
        assert(Math.abs(sumX / mass - 47.5 - poses[index].tx * 96) < 1 && Math.abs(sumY / mass - 47.5 - poses[index].ty * 96) < 1, 'Preview and encoded pose differ');
        assert(image.duration / 1000 === poses[index].delayCs * 10, 'Preview and encoded clock differ');
        image.close();
      }
      decoder.close();
      assert(poses.reduce((sum, pose) => sum + pose.delayCs, 0) === 96, 'Fallback changed cycle duration');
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
    const params = { packId:'fixture', masterImageUrl:master, gridSize:'3x3', sliceOptions:opts, platform:'telegram', motionPreset:'none', coverCellIndex:0, iconCellIndex:0, iconHeadCrop:false, iconZoom:1, iconFocusX:0.5, iconFocusY:0.5 };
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
  await test('jump: retain vertical trajectory and remove horizontal drift even on an opaque background', async () => {
    const sheet=canvas(384), paint=sheet.getContext('2d');
    paint.fillStyle='white'; paint.fillRect(0,0,384,384); paint.fillStyle='black';
    const rise=[0,-4,-8,-12,-16,-12,-8,-4,0], jitter=[0,3,-4,2,-5,2,4,-3,0];
    rise.forEach((dy,id) => { paint.beginPath(); paint.arc(id%3*128+64+jitter[id], Math.floor(id/3)*128+68+dy,23,0,2*Math.PI); paint.fill(); });
    for (const cut of [false,true]) {
      const clip = await renderSpriteClipPreview(sheet.toDataURL(), { gridSize:'3x3', cellIndices:rise.map((_,id)=>id), removeBackground:cut, matteMode:'coverage', tolerance:32, whiteBorderPx:0, smartSeam:false, alignMode:'horizontal', fps:8, loopMode:'loop' },128);
      clip.frames.forEach((frame,id) => {
        assert(Math.abs(frame.autoDx+jitter[id])<=2 && frame.autoDy===0, `Incorrect correction in ${id}: ${frame.autoDx},${frame.autoDy}`);
      });
      assert(Math.abs(rise[4]+clip.frames[4].autoDy)>=14,'Jump flattened');
    }
  });
  document.title = `PASS ${passed} slicer browser checks`;
  output.textContent += `\n${passed} checks passed. No AI or production APIs called.`;
}
run().catch(error => {
  document.title = 'FAIL slicer browser checks';
  output.textContent += `\nFAIL ${error.stack}`;
});
