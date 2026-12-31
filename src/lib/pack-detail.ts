import type { GridSize, StickerPackStatus, StickerSlotSnapshot } from "@/db/schema";

export interface PackDetail {
  id: string;
  status: StickerPackStatus;
  gridSize: GridSize;
  styleId: string;
  themeId: string;
  userPrompt: string;
  slotsConfig: StickerSlotSnapshot[];
  masterImageUrl: string | null;
  errorMessage: string | null;
  createdAt: string;
}

function matchesSheet(value: string, packId: string, owner: string): boolean {
  try {
    const url = new URL(value, "https://sticker.local");
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
    // Signed URLs include query parameters. Compare the object path, never the signature.
    const path = url.pathname;
    if (/^\/media\/[^/]+$/.test(path)) return true;
    const master = /^\/media\/packs\/([^/]+)\/([^/]+)\/master\.(png|webp|jpg|svg)$/.exec(path);
    return master?.[1] === owner && master[2] === packId;
  } catch {
    return false;
  }
}

// Studio can return a job summary. Only a full detail can seed the editor without a GET.
export function parsePackDetail(value: unknown, packId: string, owner: string): PackDetail | null {
  if (!value || typeof value !== "object") return null;
  const pack = value as Partial<PackDetail> & { userId?: unknown };
  const { status, gridSize, styleId, themeId, userPrompt, slotsConfig, masterImageUrl, errorMessage, createdAt } = pack;
  if (
    typeof pack.id !== "string" || pack.id.toLowerCase() !== packId ||
    (pack.userId !== undefined && pack.userId !== owner) ||
    (status !== "PENDING" && status !== "PROCESSING" && status !== "COMPLETED" && status !== "FAILED") ||
    (gridSize !== "3x3" && gridSize !== "4x4") ||
    typeof styleId !== "string" || !styleId.trim() ||
    typeof themeId !== "string" || !themeId.trim() ||
    typeof userPrompt !== "string" ||
    typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt)) ||
    (errorMessage != null && typeof errorMessage !== "string") ||
    (masterImageUrl !== null && (typeof masterImageUrl !== "string" || !matchesSheet(masterImageUrl, packId, owner))) ||
    !Array.isArray(slotsConfig)
  ) return null;

  // Older packs can have no captions. A partial or reordered grid cannot map text to cells.
  if (slotsConfig.length !== 0 && slotsConfig.length !== (gridSize === "4x4" ? 16 : 9)) return null;
  for (const [index, slot] of slotsConfig.entries()) {
    if (slot?.index !== index || typeof slot.pose !== "string" || typeof slot.caption !== "string") return null;
  }

  return {
    id: packId, status, gridSize, styleId, themeId, userPrompt, slotsConfig, createdAt,
    masterImageUrl: status === "COMPLETED" ? masterImageUrl : null,
    errorMessage: errorMessage ?? null,
  };
}
