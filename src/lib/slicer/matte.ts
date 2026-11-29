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

export function recoverCoverage(image: ImageData, tolerance: number, shared?: Color | null) {
  const { data, width, height } = image;
  for (let offset = 3; offset < data.length; offset += 4) if (data[offset] < 255) return 'native-alpha';
  const local = sampleBorder(image);
  if (!local) return 'uncertain-background';
  const bg = shared?.every((value, channel) => Math.abs(value - local[channel]) <= 4) ? shared : local;
  const count = width * height, queue = new Int32Array(count), layer = new Uint8Array(count);
  const toleranceSq = 3 * Math.min(10, Math.max(0, tolerance / 6)) ** 2;
  let head = 0, tail = 0;
  function visit(pixel: number) {
    if (layer[pixel]) return;
    const offset = pixel * 4;
    if ((data[offset]-bg[0])**2 + (data[offset+1]-bg[1])**2 + (data[offset+2]-bg[2])**2 > toleranceSq) return;
    layer[pixel] = 1;
    data[offset + 3] = 0;
    queue[tail++] = pixel;
  }
  function neighbors(pixel: number, accept: (index: number) => void) {
    if (pixel % width) accept(pixel-1);
    if (pixel % width < width-1) accept(pixel+1);
    if (pixel >= width) accept(pixel-width);
    if (pixel < count-width) accept(pixel+width);
  }
  for (let col = 0; col < width; col++) { visit(col); visit(count-width+col); }
  for (let row = 0; row < height; row++) { visit(row*width); visit(row*width+width-1); }
  while (head < tail) neighbors(queue[head++], visit);

  const radius = Math.max(1, Math.min(4, Math.ceil(Math.min(width, height) / 320)));
  head = 0; tail = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    if (layer[pixel] || !(pixel % width && layer[pixel-1] === 1 || pixel % width < width-1 && layer[pixel+1] === 1 || layer[pixel-width] === 1 || layer[pixel+width] === 1)) continue;
    layer[pixel] = 2;
    queue[tail++] = pixel;
  }
  while (head < tail) {
    const pixel = queue[head++], depth = layer[pixel];
    if (depth <= radius) neighbors(pixel, next => {
      if (!layer[next]) { layer[next] = depth+1; queue[tail++] = next; }
    });
  }
  for (let index = tail - 1; index >= 0; index--) {
    const pixel = queue[index], offset = pixel * 4, col = pixel % width, row = Math.floor(pixel / width);
    const red = data[offset]-bg[0], green = data[offset+1]-bg[1], blue = data[offset+2]-bg[2];
    let best = Infinity, reference = -1, alpha = 1;
    for (const [dx,dy] of directions) {
      for (let distance = 1; distance <= radius + 1; distance++) {
        const x = col + dx*distance, y = row + dy*distance;
        if (x < 0 || y < 0 || x >= width || y >= height) break;
        const other = y*width+x;
        if (layer[other] && layer[other] <= layer[pixel]) break;
        const ref = other*4, fr = data[ref]-bg[0], fg = data[ref+1]-bg[1], fb = data[ref+2]-bg[2];
        const contrast = fr*fr + fg*fg + fb*fb;
        if (contrast < 15**2) continue;
        const fit = (red*fr + green*fg + blue*fb) / contrast;
        if (fit <= 0 || fit > 1.03) continue;
        const error = (red-fit*fr)**2 + (green-fit*fg)**2 + (blue-fit*fb)**2;
        const score = error + distance * (dx && dy ? 1.414 : 1);
        if (error <= 3 * Math.max(2, tolerance / 6)**2 && score < best) {
          best = score; reference = ref; alpha = fit;
        }
        break;
      }
    }
    if (reference >= 0 && alpha < 0.98) {
      data[offset] = data[reference]; data[offset+1] = data[reference+1]; data[offset+2] = data[reference+2];
      data[offset+3] = Math.max(1, Math.round(alpha*255));
    }
  }
  return 'recovered';
}
