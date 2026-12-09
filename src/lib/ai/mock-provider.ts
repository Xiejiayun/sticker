import type {
  GenerateAssetRequest,
  GenerateGridRequest,
  GenerateGridResult,
  GenerateLookRequest,
  ImageBackgroundMode,
  ImageProvider,
} from "./types";

export function isMockTransparentEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  const background = (env.AI_IMAGE_BACKGROUND || "").trim().toLowerCase();
  return !background || background === "transparent";
}

const PALETTE = [
  "#FF8FAB",
  "#FFB703",
  "#8ECAE6",
  "#2EC4B6",
  "#B8F2E6",
  "#FFD166",
  "#C77DFF",
  "#FF9F1C",
  "#A0C4FF",
  "#FDFFB6",
  "#CAFFBF",
  "#FFC6FF",
  "#FFADAD",
  "#9BF6FF",
  "#BDB2FF",
  "#FFD6A5",
];

const FACES = [
  "M -28 -10 Q -20 -22 -12 -10 M 12 -10 Q 20 -22 28 -10 M -22 14 Q 0 34 22 14",
  "M -26 -14 L -14 -14 M 14 -14 L 26 -14 M -18 18 Q 0 28 18 18",
  "M -26 -12 Q -18 -20 -10 -12 M 10 -12 Q 18 -20 26 -12 M -14 16 Q 0 36 14 16",
  "M -24 -12 L -12 -6 M 24 -12 L 12 -6 M -16 18 Q 0 8 16 18",
];

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Local zero-cost mock provider that generates a crisp transparent-background
 * (or pure-white when opaque is requested) 3x3 or 4x4 sticker sheet (SVG) so
 * the full generation -> slicing -> cutout -> white border -> ZIP export
 * pipeline can be tested without API keys.
 */
export class MockImageProvider implements ImageProvider {
  readonly name = "mock";

  get nativeTransparentBackground(): boolean {
    return isMockTransparentEnabled();
  }

  supportsTransparentBackground(): boolean {
    return this.nativeTransparentBackground;
  }

  private shouldUseTransparentBackground(background?: ImageBackgroundMode): boolean {
    if (background === "transparent") return true;
    if (background === "opaque") return false;
    return this.nativeTransparentBackground;
  }

  async generateGrid(req: GenerateGridRequest): Promise<GenerateGridResult> {
    // Simulate a brief realistic async delay
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const dims = req.gridSize === "4x4" ? 4 : 3;
    const size = 1536;
    const cell = size / dims;
    const radius = cell * 0.27;
    const isSpriteSheet = req.prompt.includes("[ANIMATION SPRITE SHEET");

    const cells: string[] = [];
    if (isSpriteSheet) {
      const isSingle16 = dims === 4 && req.prompt.includes("16-frame");
      const isDual8 = dims === 4 && req.prompt.includes("2 independent");
      const isQuad = dims === 4 && !isSingle16 && !isDual8;
      const rowColors = ["#FFB703", "#FF8FAB", "#8ECAE6", "#2EC4B6"];
      for (let i = 0; i < dims * dims; i++) {
        const row = Math.floor(i / dims);
        const col = i % dims;
        const groupIdx = isQuad ? row : isDual8 ? Math.floor(i / 8) : 0;
        const frameIdx = isQuad ? col : isDual8 ? i % 8 : i;
        const frameCount = isQuad ? 4 : isDual8 ? 8 : isSingle16 ? 16 : 9;
        const phase = (frameIdx / frameCount) * Math.PI * 2;
        // Progressive character motion (bounce + waving paw + floating heart/star)
        const hopY = -Math.abs(Math.sin(phase)) * radius * 0.24;
        const squashX = 1 + Math.cos(phase * 2) * 0.05;
        const squashY = 1 - Math.cos(phase * 2) * 0.05;
        const armAngle = -28 + Math.sin(phase) * 34;
        const sparkY = -radius * 0.9 - (frameIdx % frameCount) * (radius * 0.07);
        const sparkScale = 0.65 + Math.abs(Math.sin(phase)) * 0.45;
        // Subtle realistic AI framing jitter (+/- 5px) so stabilizer can visibly clean it up
        const driftX = Math.sin(frameIdx * 2.1 + groupIdx) * 5;
        const driftY = Math.cos(frameIdx * 1.7 + groupIdx) * 4;

        const cx = col * cell + cell / 2 + driftX;
        const cy = row * cell + cell / 2 + 12 + driftY;
        const color = rowColors[groupIdx % rowColors.length];
        const facePath = FACES[groupIdx % FACES.length];

        cells.push(`
          <g transform="translate(${cx.toFixed(1)}, ${(cy + hopY).toFixed(1)}) scale(${squashX.toFixed(3)}, ${squashY.toFixed(3)})">
            <g transform="translate(${(radius * 0.85).toFixed(1)}, ${(radius * 0.1).toFixed(1)}) rotate(${armAngle.toFixed(1)})">
              <ellipse cx="${(radius * 0.26).toFixed(1)}" cy="0" rx="${(radius * 0.34).toFixed(1)}" ry="${(radius * 0.18).toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="9" />
            </g>
            <circle cx="${(-radius * 0.65).toFixed(1)}" cy="${(-radius * 0.72).toFixed(1)}" r="${(radius * 0.28).toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="9" />
            <circle cx="${(radius * 0.65).toFixed(1)}" cy="${(-radius * 0.72).toFixed(1)}" r="${(radius * 0.28).toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="9" />
            <circle r="${radius.toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="10" />
            <ellipse cx="${(-radius * 0.38).toFixed(1)}" cy="10" rx="14" ry="8" fill="#FF6B6B" opacity="0.58" />
            <ellipse cx="${(radius * 0.38).toFixed(1)}" cy="10" rx="14" ry="8" fill="#FF6B6B" opacity="0.58" />
            <path d="${facePath}" fill="none" stroke="#1E1B2E" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" />
            <g transform="translate(${(radius * 0.82).toFixed(1)}, ${sparkY.toFixed(1)}) scale(${sparkScale.toFixed(2)})">
              <path d="M 0 -18 L 5 -5 L 18 0 L 5 5 L 0 18 L -5 5 L -18 0 L -5 -5 Z" fill="#FF6B6B" stroke="#1E1B2E" stroke-width="4" />
            </g>
          </g>
        `);
      }
    } else {
      for (let i = 0; i < dims * dims; i++) {
        const row = Math.floor(i / dims);
        const col = i % dims;
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2 - 14;
        const color = PALETTE[i % PALETTE.length];
        const facePath = FACES[i % FACES.length];
        const caption = req.slotsPreview?.[i]?.caption ?? `#${i + 1}`;

        cells.push(`
          <g transform="translate(${cx.toFixed(1)}, ${cy.toFixed(1)})">
            <circle r="${radius.toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="10" />
            <circle cx="${(-radius * 0.65).toFixed(1)}" cy="${(-radius * 0.72).toFixed(1)}" r="${(radius * 0.28).toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="9" />
            <circle cx="${(radius * 0.65).toFixed(1)}" cy="${(-radius * 0.72).toFixed(1)}" r="${(radius * 0.28).toFixed(1)}" fill="${color}" stroke="#1E1B2E" stroke-width="9" />
            <ellipse cx="${(-radius * 0.38).toFixed(1)}" cy="10" rx="14" ry="8" fill="#FF6B6B" opacity="0.55" />
            <ellipse cx="${(radius * 0.38).toFixed(1)}" cy="10" rx="14" ry="8" fill="#FF6B6B" opacity="0.55" />
            <path d="${facePath}" fill="none" stroke="#1E1B2E" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" />
            ${
              caption
                ? `<text x="0" y="${(radius + 44).toFixed(1)}" text-anchor="middle" font-family="sans-serif" font-size="34" font-weight="900" fill="#1E1B2E" stroke="#FFFFFF" stroke-width="8" paint-order="stroke">${escapeXml(caption)}</text>`
                : ""
            }
          </g>
        `);
      }
    }

    const bgRect = this.shouldUseTransparentBackground(req.background)
      ? ""
      : `<rect width="100%" height="100%" fill="#FFFFFF" />`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      ${bgRect}
      ${cells.join("\n")}
    </svg>`;

    return {
      imageBytes: new TextEncoder().encode(svg),
      mimeType: "image/svg+xml",
      providerJobId: `mock-${Date.now()}`,
      rawMeta: { provider: "mock", gridSize: req.gridSize },
    };
  }

  async generateAsset(req: GenerateAssetRequest): Promise<GenerateGridResult> {
    await new Promise((resolve) => setTimeout(resolve, 650));

    let svg = "";
    if (req.kind === "banner") {
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="800" viewBox="0 0 1500 800">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#FFF3C4"/>
            <stop offset="52%" stop-color="#FFE1EA"/>
            <stop offset="100%" stop-color="#C8F5EC"/>
          </linearGradient>
        </defs>
        <rect width="1500" height="800" fill="url(#sky)"/>
        <circle cx="230" cy="140" r="88" fill="#FFD166" opacity="0.7"/>
        <circle cx="1290" cy="170" r="64" fill="#FF8FAB" opacity="0.45"/>
        <ellipse cx="750" cy="760" rx="840" ry="200" fill="#FFFFFF" opacity="0.55"/>
        <g transform="translate(390, 440)">
          <circle r="130" fill="#FFB703" stroke="#1E1B2E" stroke-width="14"/>
          <circle cx="-85" cy="-95" r="38" fill="#FFB703" stroke="#1E1B2E" stroke-width="12"/>
          <circle cx="85" cy="-95" r="38" fill="#FFB703" stroke="#1E1B2E" stroke-width="12"/>
          <ellipse cx="-52" cy="16" rx="18" ry="10" fill="#FF6B6B" opacity="0.6"/>
          <ellipse cx="52" cy="16" rx="18" ry="10" fill="#FF6B6B" opacity="0.6"/>
          <path d="M -38 -14 Q -26 -30 -14 -14 M 14 -14 Q 26 -30 38 -14 M -28 24 Q 0 50 28 24" fill="none" stroke="#1E1B2E" stroke-width="12" stroke-linecap="round"/>
        </g>
        <g transform="translate(750, 395)">
          <circle r="165" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="15"/>
          <circle cx="-106" cy="-118" r="46" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="13"/>
          <circle cx="106" cy="-118" r="46" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="13"/>
          <ellipse cx="-64" cy="20" rx="22" ry="12" fill="#FF6B6B" opacity="0.6"/>
          <ellipse cx="64" cy="20" rx="22" ry="12" fill="#FF6B6B" opacity="0.6"/>
          <path d="M -46 -18 Q -32 -38 -18 -18 M 18 -18 Q 32 -38 46 -18 M -32 28 Q 0 64 32 28" fill="none" stroke="#1E1B2E" stroke-width="13" stroke-linecap="round"/>
        </g>
        <g transform="translate(1110, 440)">
          <circle r="130" fill="#8ECAE6" stroke="#1E1B2E" stroke-width="14"/>
          <circle cx="-85" cy="-95" r="38" fill="#8ECAE6" stroke="#1E1B2E" stroke-width="12"/>
          <circle cx="85" cy="-95" r="38" fill="#8ECAE6" stroke="#1E1B2E" stroke-width="12"/>
          <ellipse cx="-52" cy="16" rx="18" ry="10" fill="#FF6B6B" opacity="0.6"/>
          <ellipse cx="52" cy="16" rx="18" ry="10" fill="#FF6B6B" opacity="0.6"/>
          <path d="M -38 -14 L -18 -14 M 18 -14 L 38 -14 M -24 24 Q 0 42 24 24" fill="none" stroke="#1E1B2E" stroke-width="12" stroke-linecap="round"/>
        </g>
        <path d="M 555 170 L 570 205 L 605 220 L 570 235 L 555 270 L 540 235 L 505 220 L 540 205 Z" fill="#FFFFFF" stroke="#1E1B2E" stroke-width="6"/>
        <path d="M 965 150 L 976 178 L 1004 189 L 976 200 L 965 228 L 954 200 L 926 189 L 954 178 Z" fill="#FFD166" stroke="#1E1B2E" stroke-width="6"/>
      </svg>`;
    } else if (req.kind === "reward_guide") {
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="1120" viewBox="0 0 1500 1120">
        <defs>
          <linearGradient id="guideBg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#FFF5D6"/>
            <stop offset="55%" stop-color="#FFE4EC"/>
            <stop offset="100%" stop-color="#D8F3FF"/>
          </linearGradient>
        </defs>
        <rect width="1500" height="1120" fill="url(#guideBg)"/>
        <circle cx="220" cy="210" r="110" fill="#FFD166" opacity="0.55"/>
        <circle cx="1280" cy="240" r="90" fill="#FF8FAB" opacity="0.4"/>
        <ellipse cx="750" cy="1020" rx="820" ry="210" fill="#FFFFFF" opacity="0.6"/>
        <g transform="translate(560, 580)">
          <ellipse cx="0" cy="220" rx="150" ry="82" fill="#B8F2E6" stroke="#1E1B2E" stroke-width="18"/>
          <circle cx="-135" cy="-155" r="64" fill="#FFB703" stroke="#1E1B2E" stroke-width="18"/>
          <circle cx="135" cy="-155" r="64" fill="#FFB703" stroke="#1E1B2E" stroke-width="18"/>
          <circle r="198" fill="#FFB703" stroke="#1E1B2E" stroke-width="20"/>
          <ellipse cx="-82" cy="26" rx="28" ry="15" fill="#FF6B6B" opacity="0.65"/>
          <ellipse cx="82" cy="26" rx="28" ry="15" fill="#FF6B6B" opacity="0.65"/>
          <circle cx="-62" cy="-24" r="22" fill="#1E1B2E"/>
          <circle cx="62" cy="-24" r="22" fill="#1E1B2E"/>
          <circle cx="-54" cy="-32" r="8" fill="#FFFFFF"/>
          <circle cx="70" cy="-32" r="8" fill="#FFFFFF"/>
          <path d="M -42 40 Q 0 84 42 40" fill="none" stroke="#1E1B2E" stroke-width="18" stroke-linecap="round"/>
        </g>
        <g transform="translate(990, 610)">
          <circle cx="-102" cy="-118" r="48" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="16"/>
          <circle cx="102" cy="-118" r="48" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="16"/>
          <circle r="154" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="18"/>
          <ellipse cx="-62" cy="18" rx="22" ry="12" fill="#FF6B6B" opacity="0.6"/>
          <ellipse cx="62" cy="18" rx="22" ry="12" fill="#FF6B6B" opacity="0.6"/>
          <path d="M -52 -16 Q -34 -36 -16 -16 M 16 -16 Q 34 -36 52 -16 M -30 28 Q 0 58 30 28" fill="none" stroke="#1E1B2E" stroke-width="15" stroke-linecap="round"/>
        </g>
        <path d="M 780 390 C 780 340, 850 340, 850 390 C 850 435, 780 475, 780 495 C 780 475, 710 435, 710 390 C 710 340, 780 340, 780 390 Z" fill="#FF5D8F" stroke="#1E1B2E" stroke-width="14" stroke-linejoin="round"/>
        <path d="M 330 290 L 346 330 L 386 346 L 346 362 L 330 402 L 314 362 L 274 346 L 314 330 Z" fill="#FFFFFF" stroke="#1E1B2E" stroke-width="8"/>
        <path d="M 1170 290 L 1184 322 L 1216 336 L 1184 350 L 1170 382 L 1156 350 L 1124 336 L 1156 322 Z" fill="#FFD166" stroke="#1E1B2E" stroke-width="8"/>
      </svg>`;
    } else if (req.kind === "reward_thanks") {
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
        <defs>
          <linearGradient id="thanksBg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#FFE6EE"/>
            <stop offset="50%" stop-color="#FFF5CC"/>
            <stop offset="100%" stop-color="#D7F7EC"/>
          </linearGradient>
        </defs>
        <rect width="1024" height="1024" fill="url(#thanksBg)"/>
        <circle cx="512" cy="512" r="390" fill="#FFFFFF" opacity="0.45"/>
        <circle cx="205" cy="215" r="36" fill="#FFD166" opacity="0.85"/>
        <circle cx="835" cy="255" r="28" fill="#FF8FAB" opacity="0.75"/>
        <circle cx="215" cy="785" r="26" fill="#8ECAE6" opacity="0.8"/>
        <g transform="translate(512, 535)">
          <ellipse cx="0" cy="225" rx="170" ry="88" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="20"/>
          <circle cx="-158" cy="-180" r="72" fill="#FFB703" stroke="#1E1B2E" stroke-width="20"/>
          <circle cx="158" cy="-180" r="72" fill="#FFB703" stroke="#1E1B2E" stroke-width="20"/>
          <circle cy="-24" r="228" fill="#FFB703" stroke="#1E1B2E" stroke-width="22"/>
          <ellipse cx="-96" cy="18" rx="34" ry="18" fill="#FF6B6B" opacity="0.65"/>
          <ellipse cx="96" cy="18" rx="34" ry="18" fill="#FF6B6B" opacity="0.65"/>
          <path d="M -82 -34 Q -56 -68 -30 -34 M 30 -34 Q 56 -68 82 -34 M -54 38 Q 0 96 54 38" fill="none" stroke="#1E1B2E" stroke-width="20" stroke-linecap="round"/>
          <path d="M 0 132 C 0 86, 68 86, 68 132 C 68 178, 0 218, 0 238 C 0 218, -68 178, -68 132 C -68 86, 0 86, 0 132 Z" fill="#FF5D8F" stroke="#1E1B2E" stroke-width="16" stroke-linejoin="round"/>
        </g>
        <path d="M 225 320 L 243 364 L 287 382 L 243 400 L 225 444 L 207 400 L 163 382 L 207 364 Z" fill="#FFD166" stroke="#1E1B2E" stroke-width="10"/>
        <path d="M 810 315 L 826 353 L 864 369 L 826 385 L 810 423 L 794 385 L 756 369 L 794 353 Z" fill="#FFFFFF" stroke="#1E1B2E" stroke-width="10"/>
        <path d="M 795 720 L 809 752 L 841 766 L 809 780 L 795 812 L 781 780 L 749 766 L 781 752 Z" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="9"/>
      </svg>`;
    } else if (req.kind === "icon") {
      const bgRect = this.shouldUseTransparentBackground(req.background)
        ? ""
        : `<rect width="1024" height="1024" fill="#FFFFFF"/>`;
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
        ${bgRect}
        <g transform="translate(512, 540)">
          <circle cx="-210" cy="-240" r="95" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="26"/>
          <circle cx="210" cy="-240" r="95" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="26"/>
          <circle r="310" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="28"/>
          <ellipse cx="-135" cy="36" rx="46" ry="26" fill="#FF6B6B" opacity="0.6"/>
          <ellipse cx="135" cy="36" rx="46" ry="26" fill="#FF6B6B" opacity="0.6"/>
          <circle cx="-105" cy="-42" r="28" fill="#1E1B2E"/>
          <circle cx="105" cy="-42" r="28" fill="#1E1B2E"/>
          <circle cx="-95" cy="-52" r="9" fill="#FFFFFF"/>
          <circle cx="115" cy="-52" r="9" fill="#FFFFFF"/>
          <path d="M -56 58 Q 0 116 56 58" fill="none" stroke="#1E1B2E" stroke-width="26" stroke-linecap="round"/>
        </g>
      </svg>`;
    } else {
      const bgRect = this.shouldUseTransparentBackground(req.background)
        ? ""
        : `<rect width="1024" height="1024" fill="#FFFFFF"/>`;
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
        ${bgRect}
        <g transform="translate(512, 520)">
          <ellipse cx="0" cy="245" rx="185" ry="90" fill="#B8F2E6" stroke="#1E1B2E" stroke-width="22"/>
          <circle cx="-170" cy="-190" r="76" fill="#FFB703" stroke="#1E1B2E" stroke-width="22"/>
          <circle cx="170" cy="-190" r="76" fill="#FFB703" stroke="#1E1B2E" stroke-width="22"/>
          <circle cy="-10" r="245" fill="#FFB703" stroke="#1E1B2E" stroke-width="24"/>
          <ellipse cx="-105" cy="24" rx="34" ry="18" fill="#FF6B6B" opacity="0.6"/>
          <ellipse cx="105" cy="24" rx="34" ry="18" fill="#FF6B6B" opacity="0.6"/>
          <path d="M -84 -32 Q -58 -68 -32 -32 M 32 -32 Q 58 -68 84 -32 M -56 44 Q 0 100 56 44" fill="none" stroke="#1E1B2E" stroke-width="22" stroke-linecap="round"/>
          <path d="M 215 -140 L 235 -95 L 280 -75 L 235 -55 L 215 -10 L 195 -55 L 150 -75 L 195 -95 Z" fill="#FF6B6B" stroke="#1E1B2E" stroke-width="12"/>
        </g>
      </svg>`;
    }

    return {
      imageBytes: new TextEncoder().encode(svg),
      mimeType: "image/svg+xml",
      providerJobId: `mock-asset-${req.kind}-${Date.now()}`,
      rawMeta: { provider: "mock", kind: req.kind },
    };
  }

  async generateLook(req: GenerateLookRequest): Promise<GenerateGridResult> {
    await new Promise((resolve) => setTimeout(resolve, 650));

    const lookBgRect = this.shouldUseTransparentBackground(req.background)
      ? ""
      : `<rect width="1024" height="1024" fill="#FFFFFF"/>`;

    if (req.mode === "single_refine") {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
        ${lookBgRect}
        <g transform="translate(512, 540)">
          <ellipse cx="0" cy="240" rx="175" ry="96" fill="#FF8FAB" stroke="#1E1B2E" stroke-width="22"/>
          <ellipse cx="0" cy="182" rx="130" ry="38" fill="#E04848" stroke="#1E1B2E" stroke-width="18"/>
          <circle cx="-170" cy="-190" r="82" fill="#FFB703" stroke="#1E1B2E" stroke-width="22"/>
          <circle cx="170" cy="-190" r="82" fill="#FFB703" stroke="#1E1B2E" stroke-width="22"/>
          <circle cy="-24" r="240" fill="#FFB703" stroke="#1E1B2E" stroke-width="24"/>
          <ellipse cx="-106" cy="14" rx="34" ry="18" fill="#FF6B6B" opacity="0.62"/>
          <ellipse cx="106" cy="14" rx="34" ry="18" fill="#FF6B6B" opacity="0.62"/>
          <circle cx="-86" cy="-42" r="26" fill="#1E1B2E"/>
          <circle cx="86" cy="-42" r="26" fill="#1E1B2E"/>
          <circle cx="-78" cy="-50" r="9" fill="#FFFFFF"/>
          <circle cx="94" cy="-50" r="9" fill="#FFFFFF"/>
          <path d="M -52 38 Q 0 92 52 38" fill="none" stroke="#1E1B2E" stroke-width="20" stroke-linecap="round"/>
          <path d="M 225 -170 L 242 -130 L 282 -113 L 242 -96 L 225 -56 L 208 -96 L 168 -113 L 208 -130 Z" fill="#2EC4B6" stroke="#1E1B2E" stroke-width="10"/>
        </g>
      </svg>`;
      return {
        imageBytes: new TextEncoder().encode(svg),
        mimeType: "image/svg+xml",
        providerJobId: `mock-look-refine-${Date.now()}`,
        rawMeta: { provider: "mock", mode: req.mode },
      };
    }

    const size = 1024;
    const cell = 512;
    const lookSpecs = [
      { body: "#FFB703", outfit: "#E04848", strokeW: 14, earScale: 1.0, headR: 122, accessory: "scarf" },
      { body: "#FF8FAB", outfit: "#2EC4B6", strokeW: 11, earScale: 1.12, headR: 132, accessory: "sparkle" },
      { body: "#8ECAE6", outfit: "#FB5607", strokeW: 13, earScale: 0.94, headR: 118, accessory: "glasses" },
      { body: "#FFD166", outfit: "#8338EC", strokeW: 17, earScale: 1.05, headR: 126, accessory: "bow" },
    ];

    const cells = lookSpecs.map((spec, idx) => {
      const row = Math.floor(idx / 2);
      const col = idx % 2;
      const cx = col * cell + cell / 2;
      const cy = row * cell + cell / 2 + 12;
      const earR = (spec.headR * 0.34 * spec.earScale).toFixed(1);
      const earX = (spec.headR * 0.7).toFixed(1);
      const earY = (-spec.headR * 0.78).toFixed(1);
      const acc =
        spec.accessory === "glasses"
          ? `<circle cx="-42" cy="-14" r="24" fill="none" stroke="#1E1B2E" stroke-width="8"/><circle cx="42" cy="-14" r="24" fill="none" stroke="#1E1B2E" stroke-width="8"/><line x1="-18" y1="-14" x2="18" y2="-14" stroke="#1E1B2E" stroke-width="8"/>`
          : spec.accessory === "bow"
            ? `<polygon points="-28,-126 0,-112 -28,-98" fill="${spec.outfit}" stroke="#1E1B2E" stroke-width="7"/><polygon points="28,-126 0,-112 28,-98" fill="${spec.outfit}" stroke="#1E1B2E" stroke-width="7"/><circle cx="0" cy="-112" r="9" fill="#FFF3C4" stroke="#1E1B2E" stroke-width="6"/>`
            : spec.accessory === "sparkle"
              ? `<path d="M 118 -86 L 128 -64 L 150 -54 L 128 -44 L 118 -22 L 108 -44 L 86 -54 L 108 -64 Z" fill="#FFD166" stroke="#1E1B2E" stroke-width="6"/>`
              : `<ellipse cx="0" cy="108" rx="74" ry="20" fill="${spec.outfit}" stroke="#1E1B2E" stroke-width="10"/>`;

      return `<g transform="translate(${cx}, ${cy})">
        <ellipse cx="0" cy="136" rx="92" ry="52" fill="${spec.outfit}" stroke="#1E1B2E" stroke-width="${spec.strokeW}"/>
        <circle cx="-${earX}" cy="${earY}" r="${earR}" fill="${spec.body}" stroke="#1E1B2E" stroke-width="${spec.strokeW}"/>
        <circle cx="${earX}" cy="${earY}" r="${earR}" fill="${spec.body}" stroke="#1E1B2E" stroke-width="${spec.strokeW}"/>
        <circle cy="-8" r="${spec.headR}" fill="${spec.body}" stroke="#1E1B2E" stroke-width="${spec.strokeW}"/>
        <ellipse cx="-52" cy="12" rx="18" ry="10" fill="#FF6B6B" opacity="0.58"/>
        <ellipse cx="52" cy="12" rx="18" ry="10" fill="#FF6B6B" opacity="0.58"/>
        <circle cx="-42" cy="-14" r="13" fill="#1E1B2E"/>
        <circle cx="42" cy="-14" r="13" fill="#1E1B2E"/>
        <circle cx="-38" cy="-18" r="4.5" fill="#FFFFFF"/>
        <circle cx="46" cy="-18" r="4.5" fill="#FFFFFF"/>
        <path d="M -26 24 Q 0 50 26 24" fill="none" stroke="#1E1B2E" stroke-width="11" stroke-linecap="round"/>
        ${acc}
      </g>`;
    });

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      ${lookBgRect}
      ${cells.join("\n")}
    </svg>`;

    return {
      imageBytes: new TextEncoder().encode(svg),
      mimeType: "image/svg+xml",
      providerJobId: `mock-look-${req.mode}-${Date.now()}`,
      rawMeta: { provider: "mock", mode: req.mode },
    };
  }
}
