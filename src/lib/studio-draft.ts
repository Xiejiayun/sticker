import type { CaptionFontId } from "@/config/fonts";
import type { CaptionMode, GridSize, StickerSlotSnapshot } from "@/db/schema";

export const DRAFT_STORAGE_KEY = "stickerjam_studio_draft_v1";

export type DraftReferenceRole = "character" | "pet" | "outfit" | "prop";

export interface SavedDraftReference {
  url: string;
  mimeType: string;
  role: DraftReferenceRole;
}

export interface StudioDraft {
  ownerUserId?: string | null;
  userPrompt: string;
  styleId: string;
  themeId: string;
  gridSize: GridSize;
  captionMode: CaptionMode;
  captionFontId?: CaptionFontId;
  poseVariant?: number;
  slots: StickerSlotSnapshot[];
  editedIndices?: number[];
  references?: SavedDraftReference[];
}

const VALID_ROLES = new Set<DraftReferenceRole>(["character", "pet", "outfit", "prop"]);

function isValidReferenceRole(value: unknown): value is DraftReferenceRole {
  return typeof value === "string" && VALID_ROLES.has(value as DraftReferenceRole);
}

/**
 * Checks whether a persisted reference URL belongs to the expected user ID
 * based on the canonical `/media/refs/{userId}/` path structure.
 */
export function isReferenceUrlForUser(url: string, userId: string): boolean {
  if (!userId) return false;
  try {
    const parsed = new URL(url);
    if (parsed.search || parsed.hash) return false;
    return parsed.pathname.startsWith(`/media/refs/${userId}/`);
  } catch {
    return false;
  }
}

export function sanitizeDraftReferences(
  refs: unknown
): SavedDraftReference[] {
  if (!Array.isArray(refs)) return [];
  const seen = new Set<string>();
  const result: SavedDraftReference[] = [];
  for (const item of refs) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.url !== "string" || !candidate.url) continue;
    if (!isValidReferenceRole(candidate.role)) continue;
    // Strip any query string/signature so only stable canonical R2 URLs are stored.
    let canonicalUrl = "";
    try {
      const parsed = new URL(candidate.url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      parsed.search = "";
      parsed.hash = "";
      canonicalUrl = parsed.href;
    } catch {
      continue;
    }
    if (seen.has(canonicalUrl)) continue;
    seen.add(canonicalUrl);
    result.push({
      url: canonicalUrl,
      mimeType: typeof candidate.mimeType === "string" && candidate.mimeType ? candidate.mimeType : "image/jpeg",
      role: candidate.role,
    });
    if (result.length >= 4) break;
  }
  return result;
}

export function readStudioDraft(
  storage?: Pick<Storage, "getItem">
): Partial<StudioDraft> | null {
  try {
    const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (!target) return null;
    const raw = target.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as Partial<StudioDraft>;
  } catch {
    return null;
  }
}

export function writeStudioDraft(
  draft: StudioDraft,
  storage?: Pick<Storage, "setItem">
): void {
  try {
    const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (!target) return;
    const cleanRefs = sanitizeDraftReferences(draft.references);
    const payload: StudioDraft = {
      ownerUserId: draft.ownerUserId ?? null,
      userPrompt: draft.userPrompt,
      styleId: draft.styleId,
      themeId: draft.themeId,
      gridSize: draft.gridSize,
      captionMode: draft.captionMode,
      captionFontId: draft.captionFontId,
      poseVariant: draft.poseVariant,
      slots: draft.slots,
      editedIndices: draft.editedIndices,
      references: cleanRefs.length > 0 ? cleanRefs : undefined,
    };
    target.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function isDraftOwnedByDifferentUser(
  draft: Partial<StudioDraft> | null,
  currentUserId: string | null | undefined
): boolean {
  if (!draft?.ownerUserId || !currentUserId) return false;
  return draft.ownerUserId !== currentUserId;
}

export function filterDraftReferencesForUser(
  draft: Partial<StudioDraft> | null,
  currentUserId: string | null | undefined
): SavedDraftReference[] {
  if (!draft || !currentUserId) return [];
  if (draft.ownerUserId && draft.ownerUserId !== currentUserId) return [];
  return sanitizeDraftReferences(draft.references).filter((ref) =>
    isReferenceUrlForUser(ref.url, currentUserId)
  );
}
