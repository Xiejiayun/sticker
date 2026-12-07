export type MatteMode = 'classic' | 'coverage';
type Color = [number, number, number];

function borderConsensus({ data, width, height }: ImageData) {
  const samples: Color[] = [];
  function sample(col: number, row: number) {
    const offset = (row * width + col) * 4;
    if (data[offset + 3] === 255) samples.push([data[offset], data[offset + 1], data[offset + 2]]);
  }
  for (let step = 0; step < 32; step++) {
    const col = Math.round((width - 1) * step / 31), row = Math.round((height - 1) * step / 31);
    sample(col, 0); sample(col, height - 1); sample(0, row); sample(width - 1, row);
  }
  if (!samples.length) return null;
  const median = [0,1,2].map(channel => samples.map(color => color[channel]).sort((a,b) => a-b)[Math.floor(samples.length / 2)]) as Color;
  const agree = samples.filter(color => color.every((value, channel) => Math.abs(value - median[channel]) <= 12));
  return agree.length >= samples.length * 0.7 ? { color: median, samples: agree } : null;
}

export function sampleBorder(image: ImageData): Color | null {
  return borderConsensus(image)?.color ?? null;
}

export function sampleNeutralPaper(image: ImageData) {
  const border = borderConsensus(image);
  if (!border || Math.min(...border.color) < 235 || Math.max(...border.color) - Math.min(...border.color) > 8) return null;
  const residuals = border.samples.map(sample => Math.sqrt(sample.reduce((sum, value, channel) =>
    sum + (value - border.color[channel]) ** 2, 0) / 3)).sort((left, right) => left - right);
  return { color: border.color, noise: residuals[Math.floor((residuals.length - 1) * 0.95)] };
}

const directions = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];

export function recoverCoverage(
  image: ImageData,
  tolerance: number,
  shared?: Color | null,
  protectPaleColors = false
) {
  const { data, width, height } = image;
  for (let offset = 3; offset < data.length; offset += 4) if (data[offset] < 255) return 'native-alpha';
  const border = borderConsensus(image);
  if (!border) return 'uncertain-background';
  const local = border.color;
  const bg = shared?.every((value, channel) => Math.abs(value - local[channel]) <= 4) ? shared : local;
  const residuals = border.samples.map(sample =>
    Math.sqrt(sample.reduce((sum, value, channel) => sum + (value - bg[channel]) ** 2, 0) / 3)
  ).sort((left, right) => left - right);
  const borderNoise = residuals[Math.floor((residuals.length - 1) * 0.95)] ?? 0;
  const paper = protectPaleColors ? sampleNeutralPaper(image) : null;
  // Clear real AI/WebP/JPEG background noise (typically 6-18 RMS) without eating pale foregrounds.
  // When protectPaleColors is active on neutral paper, preserve the paper-noise-bounded brightness & hue guard.
  const bgLimit = paper
    ? Math.min(tolerance, Math.max(tolerance / 4, paper.noise + 2))
    : tolerance === 0
      ? 0
      : Math.max(borderNoise + 3, Math.min(tolerance, Math.max(10, tolerance * 0.72)));
  const toleranceSq = paper ? tolerance * tolerance * 3 : 3 * bgLimit * bgLimit;
  const brightnessWeight = paper && bgLimit > 0 ? (tolerance / bgLimit) ** 2 : 1;

  const count = width * height, queue = new Int32Array(count), layer = new Uint8Array(count);
  let head = 0, tail = 0;
  function isBg(offset: number) {
    const dr = data[offset] - bg[0], dg = data[offset + 1] - bg[1], db = data[offset + 2] - bg[2];
    const distSq = dr * dr + dg * dg + db * db;
    if (!paper) return distSq <= toleranceSq;
    const tint = 3 * (Math.max(dr, dg, db) - Math.min(dr, dg, db));
    return Math.max(distSq * brightnessWeight, 3 * tint * tint) <= toleranceSq;
  }
  function visit(pixel: number) {
    if (layer[pixel]) return;
    const offset = pixel * 4;
    if (!isBg(offset)) return;
    layer[pixel] = 1;
    data[offset + 3] = 0;
    queue[tail++] = pixel;
  }
  function neighbors(pixel: number, accept: (index: number) => void) {
    const col = pixel % width;
    if (col) accept(pixel - 1);
    if (col < width - 1) accept(pixel + 1);
    if (pixel >= width) accept(pixel - width);
    if (pixel < count - width) accept(pixel + width);
  }
  for (let col = 0; col < width; col++) { visit(col); visit(count - width + col); }
  for (let row = 0; row < height; row++) { visit(row * width); visit(row * width + width - 1); }
  while (head < tail) neighbors(queue[head++], visit);

  const radius = Math.max(2, Math.min(5, Math.ceil(Math.min(width, height) / 220)));
  head = 0; tail = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    if (layer[pixel]) continue;
    const col = pixel % width;
    if (!(
      (col && layer[pixel - 1] === 1) ||
      (col < width - 1 && layer[pixel + 1] === 1) ||
      (pixel >= width && layer[pixel - width] === 1) ||
      (pixel < count - width && layer[pixel + width] === 1)
    )) continue;
    layer[pixel] = 2;
    queue[tail++] = pixel;
  }
  while (head < tail) {
    const pixel = queue[head++], depth = layer[pixel];
    if (depth <= radius) neighbors(pixel, next => {
      if (!layer[next]) { layer[next] = depth + 1; queue[tail++] = next; }
    });
  }

  // Snapshot original band RGB so decontaminated inner pixels do not distort outer reference sampling.
  const origR = new Uint8Array(tail), origG = new Uint8Array(tail), origB = new Uint8Array(tail);
  const bandIndex = new Int32Array(count).fill(-1);
  for (let i = 0; i < tail; i++) {
    const pixel = queue[i], offset = pixel * 4;
    bandIndex[pixel] = i;
    origR[i] = data[offset];
    origG[i] = data[offset + 1];
    origB[i] = data[offset + 2];
  }

  const maxFitErrorSq = 3 * Math.max(paper ? 4 : 8, tolerance * (paper ? 0.2 : 0.45)) ** 2;
  const bgNoiseSq = tolerance === 0 ? 0 : 3 * (borderNoise + 2) ** 2;
  const solvedAlpha = new Float32Array(tail).fill(1);

  for (let index = tail - 1; index >= 0; index--) {
    const pixel = queue[index], offset = pixel * 4, col = pixel % width, row = (pixel - col) / width;
    const r = origR[index], g = origG[index], b = origB[index];
    const red = r - bg[0], green = g - bg[1], blue = b - bg[2];
    const pixelContrast = red * red + green * green + blue * blue;

    if (!paper && pixelContrast <= bgNoiseSq) {
      data[offset + 3] = 0;
      solvedAlpha[index] = 0;
      continue;
    }

    let best = Infinity, bestR = 0, bestG = 0, bestB = 0, alpha = 1, found = false;
    const search = (allowSameLayerStronger: boolean) => {
      for (const [dx, dy] of directions) {
        const stepLen = dx && dy ? 1.414 : 1;
        for (let distance = 1; distance <= radius + 2; distance++) {
          const x = col + dx * distance, y = row + dy * distance;
          if (x < 0 || y < 0 || x >= width || y >= height) break;
          const other = y * width + x;
          const otherLayer = layer[other];
          if (otherLayer === 1) break;
          if (otherLayer && otherLayer < layer[pixel]) continue;
          if (otherLayer === layer[pixel] && !allowSameLayerStronger) continue;
          const otherBand = bandIndex[other];
          if (otherBand >= 0 && solvedAlpha[otherBand] < 0.85) continue;

          const ref = other * 4;
          const refR = otherBand >= 0 ? origR[otherBand] : data[ref];
          const refG = otherBand >= 0 ? origG[otherBand] : data[ref + 1];
          const refB = otherBand >= 0 ? origB[otherBand] : data[ref + 2];
          const fr = refR - bg[0], fg = refG - bg[1], fb = refB - bg[2];
          const contrast = fr * fr + fg * fg + fb * fb;
          if (contrast < 15 ** 2) continue;
          if (otherLayer === layer[pixel] && contrast <= pixelContrast * 1.35) continue;

          const fit = (red * fr + green * fg + blue * fb) / contrast;
          if (fit <= 0) continue;
          if (fit > 1.05) break;
          const clampedFit = Math.min(1, fit);
          const error = (red - clampedFit * fr) ** 2 + (green - clampedFit * fg) ** 2 + (blue - clampedFit * fb) ** 2;
          const score = error + distance * stepLen * 12;
          if (error <= maxFitErrorSq && score < best) {
            best = score; bestR = refR; bestG = refG; bestB = refB; alpha = clampedFit; found = true;
          }
          if (otherLayer === 0) break;
        }
      }
    };

    search(false);
    if (!found) search(true);

    if (found && alpha < 0.98) {
      if (alpha < 0.03 && layer[pixel] === 2) {
        data[offset + 3] = 0;
        solvedAlpha[index] = 0;
      } else {
        // Blend reference color with unmixed foreground estimate: stable at low alpha, color-faithful at high alpha.
        const wRef = Math.max(0, Math.min(1, (0.85 - alpha) / 0.55));
        const denom = Math.max(0.25, alpha);
        const unmixR = Math.max(0, Math.min(255, (r - bg[0] * (1 - alpha)) / denom));
        const unmixG = Math.max(0, Math.min(255, (g - bg[1] * (1 - alpha)) / denom));
        const unmixB = Math.max(0, Math.min(255, (b - bg[2] * (1 - alpha)) / denom));
        data[offset] = Math.round(bestR * wRef + unmixR * (1 - wRef));
        data[offset + 1] = Math.round(bestG * wRef + unmixG * (1 - wRef));
        data[offset + 2] = Math.round(bestB * wRef + unmixB * (1 - wRef));
        data[offset + 3] = Math.max(1, Math.min(254, Math.round(alpha * 255)));
        solvedAlpha[index] = alpha;
      }
    } else if (!found && layer[pixel] === 2 && !paper) {
      // Fallback for isolated 1-2px tips or stray fringe pixels with no deep foreground neighbor:
      // smoothly feather pixels close to background color so no harsh opaque gray dot survives on dark backgrounds.
      const softLimitSq = 3 * (bgLimit + 18) ** 2;
      if (pixelContrast <= softLimitSq) {
        const ratio = Math.max(0, Math.min(1, (pixelContrast - toleranceSq) / Math.max(1, softLimitSq - toleranceSq)));
        if (ratio < 0.04) {
          data[offset + 3] = 0;
          solvedAlpha[index] = 0;
        } else if (ratio < 0.98) {
          const denom = Math.max(0.28, ratio);
          data[offset] = Math.max(0, Math.min(255, Math.round((r - bg[0] * (1 - ratio)) / denom)));
          data[offset + 1] = Math.max(0, Math.min(255, Math.round((g - bg[1] * (1 - ratio)) / denom)));
          data[offset + 2] = Math.max(0, Math.min(255, Math.round((b - bg[2] * (1 - ratio)) / denom)));
          data[offset + 3] = Math.max(1, Math.min(254, Math.round(ratio * 255)));
          solvedAlpha[index] = ratio;
        }
      }
    }
  }
  return 'recovered';
}
