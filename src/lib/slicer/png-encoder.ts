/**
 * Zero-dependency pure TypeScript lossless RGBA PNG encoder.
 * Used as a fallback when canvas.toBlob() exceeds platform byte budgets
 * without quantizing or damaging alpha channels.
 */

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(typeBytes: Uint8Array, data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < typeBytes.length; i++) {
    c = CRC_TABLE[(c ^ typeBytes[i]) & 0xff] ^ (c >>> 8);
  }
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3),
  ]);
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  writeU32BE(out, 8 + data.length, crc32(typeBytes, data));
  return out;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function zlibStoreFallback(raw: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let cursor = 2;
  let offset = 0;
  for (let b = 0; b < blockCount; b++) {
    const len = Math.min(MAX_BLOCK, raw.length - offset);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    out[cursor++] = isFinal;
    out[cursor++] = len & 0xff;
    out[cursor++] = (len >>> 8) & 0xff;
    const nlen = ~len & 0xffff;
    out[cursor++] = nlen & 0xff;
    out[cursor++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(offset, offset + len), cursor);
      cursor += len;
      offset += len;
    }
  }
  writeU32BE(out, cursor, adler32(raw));
  return out;
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "undefined") {
    return zlibStoreFallback(raw);
  }
  try {
    const stream = new CompressionStream("deflate");
    const writer = stream.writable.getWriter();
    const chunks: Uint8Array[] = [];
    const reader = stream.readable.getReader();

    const readAll = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
    })();

    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    await writer.write(copy);
    await writer.close();
    await readAll;

    const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.byteLength;
    }
    return merged;
  } catch {
    return zlibStoreFallback(raw);
  }
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = p >= a ? p - a : a - p;
  const pb = p >= b ? p - b : b - p;
  const pc = p >= c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function buildFilteredScanlines(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const rowBytes = width * 4;
  const out = new Uint8Array(height * (rowBytes + 1));
  const candNone = new Uint8Array(rowBytes);
  const candSub = new Uint8Array(rowBytes);
  const candUp = new Uint8Array(rowBytes);
  const candPaeth = new Uint8Array(rowBytes);

  for (let y = 0; y < height; y++) {
    const srcRow = y * rowBytes;
    const prevRow = srcRow - rowBytes;
    const hasPrev = y > 0;

    let scoreNone = 0;
    let scoreSub = 0;
    let scoreUp = 0;
    let scorePaeth = 0;

    for (let i = 0; i < rowBytes; i++) {
      const raw = rgba[srcRow + i];
      const left = i >= 4 ? rgba[srcRow + i - 4] : 0;
      const up = hasPrev ? rgba[prevRow + i] : 0;
      const upLeft = hasPrev && i >= 4 ? rgba[prevRow + i - 4] : 0;

      // Filter 0: None
      candNone[i] = raw;
      scoreNone += raw < 128 ? raw : 256 - raw;

      // Filter 1: Sub
      const fSub = (raw - left) & 0xff;
      candSub[i] = fSub;
      scoreSub += fSub < 128 ? fSub : 256 - fSub;

      // Filter 2: Up
      const fUp = (raw - up) & 0xff;
      candUp[i] = fUp;
      scoreUp += fUp < 128 ? fUp : 256 - fUp;

      // Filter 4: Paeth
      const fPaeth = (raw - paethPredictor(left, up, upLeft)) & 0xff;
      candPaeth[i] = fPaeth;
      scorePaeth += fPaeth < 128 ? fPaeth : 256 - fPaeth;
    }

    let bestType = 0;
    let bestScore = scoreNone;
    let bestBuf = candNone;
    if (scoreSub < bestScore) {
      bestScore = scoreSub;
      bestType = 1;
      bestBuf = candSub;
    }
    if (scoreUp < bestScore) {
      bestScore = scoreUp;
      bestType = 2;
      bestBuf = candUp;
    }
    if (scorePaeth < bestScore) {
      bestType = 4;
      bestBuf = candPaeth;
    }

    const dstRow = y * (rowBytes + 1);
    out[dstRow] = bestType;
    out.set(bestBuf, dstRow + 1);
  }

  return out;
}

function rgbaHeader(width: number, height: number) {
  const header = new Uint8Array(13);
  writeU32BE(header, 0, width);
  writeU32BE(header, 4, height);
  header[8] = 8;
  header[9] = 6;
  return makeChunk("IHDR", header);
}

export async function encodeLosslessPng(image: ImageData) {
  const { width, height, data } = image;
  const compressed = await zlibDeflate(buildFilteredScanlines(data, width, height));
  const chunks = [
    PNG_SIGNATURE,
    rgbaHeader(width, height),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", new Uint8Array()),
  ];
  return new Blob(
    chunks.map((chunk) => chunk.buffer as ArrayBuffer),
    { type: "image/png" }
  );
}
