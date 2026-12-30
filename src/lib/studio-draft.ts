import type { LookExploreMode } from "@/lib/ai/types";
import type { ThemePlanTone } from "@/lib/prompt/theme-planner";
import type { CaptionFontId } from "@/config/fonts";
import type { CaptionMode, GridSize, StickerSlotSnapshot } from "@/db/schema";

export const DRAFT_STORAGE_KEY = "stickerjam_studio_draft_v1";

export function studioDraftKey(userId: string | null): string {
  return userId ? `${DRAFT_STORAGE_KEY}:user:${userId}` : `${DRAFT_STORAGE_KEY}:guest`;
}

export type DraftReferenceRole = "character" | "pet" | "outfit" | "prop";

export interface SavedDraftReference {
  url: string;
  mimeType: string;
  role: DraftReferenceRole;
}

export interface SavedLockedAnchor {
  url: string;
  mimeType: string;
  styleId: string;
  sourceLookId?: string;
}

export interface SavedLook {
  lookId: string;
  mode: LookExploreMode;
  styleId: string;
  candidateStyleIds: string[];
  // Null until a generation receipt confirms the stored image.
  canonicalSheetUrl: string | null;
  selectedCellIndex: number;
  rebateAmount: number;
}

export interface SavedLookRefinement {
  lookId: string;
  cellIndex: number;
  expanded: boolean;
  quickTweaks: string[];
  tweakInstruction: string;
  submittedLookId?: string;
}

export interface SavedLookComparison {
  mode?: Exclude<LookExploreMode, "single_refine">;
  styleIds?: string[];
  pickerOpen?: boolean;
  editing?: boolean;
}

export type StudioWorkflowStep = 1 | 2 | 3;

export interface StudioDraft {
  ownerUserId?: string | null;
  entryId?: string;
  userPrompt: string;
  styleId: string;
  themeId: string;
  customIdea?: string;
  customTone?: ThemePlanTone;
  bulkPasteText?: string;
  showBulkPaste?: boolean;
  gridSize: GridSize;
  captionMode: CaptionMode;
  captionLanguage?: Exclude<CaptionMode, "none">;
  captionFontId?: CaptionFontId;
  poseVariant?: number;
  slots: StickerSlotSnapshot[];
  editedIndices?: number[];
  references?: SavedDraftReference[];
  lockedAnchor?: SavedLockedAnchor;
  lookHistory?: SavedLook[];
  lookComparison?: SavedLookComparison;
  lookRefinements?: SavedLookRefinement[];
  activeLookId?: string;
  rebateLookId?: string;
  rebateAmount?: number;
  workflowStep?: StudioWorkflowStep;
}

const VALID_ROLES = new Set<DraftReferenceRole>(["character", "pet", "outfit", "prop"]);

export function canApplyStudioEntry(userId: string | null): boolean {
  const entryId = typeof window !== "undefined" && window.history.state?.stickerjamStudioEntry;
  return typeof entryId !== "string" || readStudioDraft(userId)?.entryId === entryId;
}

export function getStudioEntryId(): string {
  const { state } = window.history;
  if (typeof state?.stickerjamStudioEntry === "string") return state.stickerjamStudioEntry;
  const entryId = crypto.randomUUID();
  window.history.replaceState({ ...state, stickerjamStudioEntry: entryId }, "");
  return entryId;
}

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

export function canonicalLookSheet(value: unknown, userId: string, lookId: string): string | null {
  if (typeof value !== "string") return null;
  try {
    const sheet = new URL(value);
    if (sheet.protocol !== "https:" && sheet.protocol !== "http:") return null;
    const prefix = `/media/looks/${userId}/${lookId}/`;
    if (!sheet.pathname.startsWith(prefix) || !/^sheet\.(png|webp|jpg|svg)$/.test(sheet.pathname.slice(prefix.length))) return null;
    return sheet.origin + sheet.pathname;
  } catch {
    return null;
  }
}

function savedLookId(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : undefined;
}

// Apply on both read and write. The server still verifies ownership before signing.
function savedLookHistory(draft: Partial<StudioDraft>): Pick<StudioDraft, "lookHistory" | "activeLookId"> {
  if (!draft.ownerUserId || !Array.isArray(draft.lookHistory)) return {};
  const history: SavedLook[] = [];
  const seen = new Set<string>();
  const isStyleId = (id: unknown) => typeof id === "string" && /^[a-z0-9_-]+$/i.test(id);
  for (const item of draft.lookHistory) {
    if (!item || typeof item !== "object") continue;
    const lookId = savedLookId(item.lookId);
    if (!lookId || seen.has(lookId)) continue;
    const { mode, styleId, candidateStyleIds, selectedCellIndex, rebateAmount } = item;
    if (mode !== "style_grid_2x2" && mode !== "variant_grid_2x2" && mode !== "single_refine") continue;
    if (!isStyleId(styleId) || !Array.isArray(candidateStyleIds) ||
      candidateStyleIds.length < 1 || candidateStyleIds.length > 4 || !candidateStyleIds.every(isStyleId)) continue;
    if (item.canonicalSheetUrl === null) {
      seen.add(lookId);
      history.push({ lookId, mode, styleId, candidateStyleIds, canonicalSheetUrl: null, selectedCellIndex: 0, rebateAmount: 0 });
      continue;
    }
    const canonicalSheetUrl = canonicalLookSheet(item.canonicalSheetUrl, draft.ownerUserId, lookId);
    if (!canonicalSheetUrl) continue;
    seen.add(lookId);
    history.push({
      lookId, mode, styleId, candidateStyleIds,
      canonicalSheetUrl,
      selectedCellIndex: Number.isInteger(selectedCellIndex) && selectedCellIndex >= 0 &&
        selectedCellIndex < (mode === "single_refine" ? 1 : 4) ? selectedCellIndex : 0,
      rebateAmount: Number.isSafeInteger(rebateAmount) && rebateAmount > 0 ? rebateAmount : 0,
    });
  }
  if (!history.length) return {};
  const selected = savedLookId(draft.activeLookId);
  const activeLookId = selected && seen.has(selected) ? selected : history.at(-1)?.lookId;
  return { lookHistory: history, activeLookId };
}

function savedLookRefinements(edits?: SavedLookRefinement[], history?: SavedLook[]) {
  if (!Array.isArray(edits) || !edits.length || !history?.length) return;
  const indices = new Map(history.map((look, index) => [look.lookId, index]));
  const saved: SavedLookRefinement[] = [];
  const seen = new Set<string>();
  for (const edit of edits) {
    if (!edit || typeof edit !== "object") continue;
    const lookId = savedLookId(edit.lookId);
    if (!lookId) continue;
    const submittedLookId = savedLookId(edit.submittedLookId);
    const { cellIndex, quickTweaks, tweakInstruction } = edit;
    const index = indices.get(lookId);
    if (index === undefined || !history[index].canonicalSheetUrl) continue;
    const cellCount = history[index].mode === "single_refine" ? 1 : 4;
    if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= cellCount) continue;
    const key = `${lookId}:${cellIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const resultIndex = submittedLookId ? indices.get(submittedLookId) : undefined;
    saved.push({
      lookId, cellIndex, expanded: edit.expanded === true,
      quickTweaks: Array.isArray(quickTweaks)
        ? [...new Set(quickTweaks.filter((id) => typeof id === "string" && /^[a-z-]+$/.test(id)))].slice(0, 6)
        : [],
      tweakInstruction: typeof tweakInstruction === "string" ? tweakInstruction.slice(0, 300) : "",
      ...(resultIndex !== undefined && resultIndex > index && history[resultIndex].mode === "single_refine"
        ? { submittedLookId } : {}),
    });
  }
  return saved.length ? saved : undefined;
}

function parseDraft(raw: string | null): Partial<StudioDraft> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { lookHistory, activeLookId, lookRefinements, ...draft } = parsed as Partial<StudioDraft>;
    if (draft.rebateLookId !== undefined) draft.rebateLookId = savedLookId(draft.rebateLookId);
    const looks = savedLookHistory({ ownerUserId: draft.ownerUserId, lookHistory, activeLookId });
    const edits = savedLookRefinements(lookRefinements, looks.lookHistory);
    return { ...draft, ...looks, ...(edits ? { lookRefinements: edits } : {}) };
  } catch {
    return null;
  }
}

/** null means no matching draft. On undefined the tab could not be read, so do not autosave. */
export function readStudioDraft(
  userId: string | null,
  storage?: Pick<Storage, "getItem">
): Partial<StudioDraft> | null | undefined {
  try {
    const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (!target) return undefined;
    const own = parseDraft(target.getItem(studioDraftKey(userId)));
    if (own && (own.ownerUserId ?? null) === userId) return own;
    // A pre-upgrade tab may still have its only copy under the shared key.
    const legacy = parseDraft(target.getItem(DRAFT_STORAGE_KEY));
    if (legacy && (legacy.ownerUserId ?? null) === userId) return legacy;
    if (!userId) return null;
    const guest = parseDraft(target.getItem(studioDraftKey(null))) ?? legacy;
    return guest?.ownerUserId ? null : guest;
  } catch {
    return undefined;
  }
}

export function sanitizeDraftLockedAnchor(
  anchor: unknown
): SavedLockedAnchor | undefined {
  if (!anchor || typeof anchor !== "object") return undefined;
  const candidate = anchor as Record<string, unknown>;
  if (typeof candidate.url !== "string" || !candidate.url) return undefined;
  if (typeof candidate.styleId !== "string" || !candidate.styleId) return undefined;
  let canonicalUrl = "";
  try {
    const parsed = new URL(candidate.url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    parsed.search = "";
    parsed.hash = "";
    canonicalUrl = parsed.href;
  } catch {
    return undefined;
  }
  return {
    url: canonicalUrl,
    mimeType:
      typeof candidate.mimeType === "string" && candidate.mimeType
        ? candidate.mimeType
        : "image/webp",
    styleId: candidate.styleId,
    sourceLookId: savedLookId(candidate.sourceLookId),
  };
}

type DraftStorage = Pick<Storage, "setItem" | "getItem" | "removeItem">;

export function writeStudioDraft(draft: StudioDraft, storage?: DraftStorage): boolean {
  return saveDraft(draft, storage, "studio");
}

export function writeRemixDraft(draft: StudioDraft, storage?: DraftStorage): boolean {
  if (!draft.ownerUserId) return false;
  return saveDraft(draft, storage, "remix");
}

function saveDraft(draft: StudioDraft, storage: DraftStorage | undefined, source: "studio" | "remix"): boolean {
  try {
    const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (!target) return false;
    const owner = draft.ownerUserId ?? null;
    const key = studioDraftKey(owner);
    const legacy = parseDraft(target.getItem(DRAFT_STORAGE_KEY));
    const existing = owner ? target.getItem(key) : null;
    // Remix replaces the project, but paid previews and their receipts belong to the author.
    let looks: Partial<StudioDraft> = draft;
    if (source === "remix") {
      const own = parseDraft(existing);
      looks = own?.ownerUserId === owner ? own : legacy?.ownerUserId === owner ? legacy : {};
    }
    const cleanRefs = sanitizeDraftReferences(draft.references);
    const cleanAnchor = sanitizeDraftLockedAnchor(draft.lockedAnchor);
    const paidLooks = savedLookHistory(looks);
    const payload: StudioDraft = {
      ownerUserId: owner,
      entryId: draft.entryId,
      userPrompt: draft.userPrompt,
      styleId: draft.styleId,
      themeId: draft.themeId,
      customIdea: draft.customIdea,
      customTone: draft.customTone,
      bulkPasteText: draft.bulkPasteText,
      showBulkPaste: draft.showBulkPaste,
      gridSize: draft.gridSize,
      captionMode: draft.captionMode,
      captionLanguage: draft.captionMode === "none" ? draft.captionLanguage : undefined,
      captionFontId: draft.captionFontId,
      poseVariant: draft.poseVariant,
      slots: draft.slots,
      editedIndices: draft.editedIndices,
      references: cleanRefs.length > 0 ? cleanRefs : undefined,
      lockedAnchor: cleanAnchor,
      ...paidLooks,
      lookComparison: source === "studio" ? draft.lookComparison : undefined,
      lookRefinements: source === "studio" ? savedLookRefinements(draft.lookRefinements, paidLooks.lookHistory) : undefined,
      rebateLookId: savedLookId(looks.rebateLookId),
      rebateAmount: typeof looks.rebateAmount === "number" && looks.rebateAmount > 0 ? looks.rebateAmount : undefined,
      workflowStep:
        draft.workflowStep === 3
          ? 3
          : draft.workflowStep === 2
            ? 2
            : draft.workflowStep === 1
              ? 1
              : undefined,
    };
    // Remix starts from a pack and never reads the guest project.
    const adoptingGuest = source === "studio" && owner && !existing && legacy?.ownerUserId !== owner;
    target.setItem(key, JSON.stringify(payload));
    // A returning author's own work takes precedence. Keep any separate guest
    // draft available on sign-out unless we just adopted it into a new account.
    if (legacy && ((legacy.ownerUserId ?? null) === owner || (adoptingGuest && !legacy.ownerUserId))) {
      target.removeItem(DRAFT_STORAGE_KEY);
    }
    if (adoptingGuest) target.removeItem(studioDraftKey(null));
    return true;
  } catch {
    return false;
  }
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

export function filterDraftLockedAnchorForUser(
  draft: Partial<StudioDraft> | null,
  currentUserId: string | null | undefined
): SavedLockedAnchor | null {
  if (!draft || !currentUserId) return null;
  if (draft.ownerUserId && draft.ownerUserId !== currentUserId) return null;
  const clean = sanitizeDraftLockedAnchor(draft.lockedAnchor);
  if (!clean) return null;
  return isReferenceUrlForUser(clean.url, currentUserId) ? clean : null;
}

export const PENDING_GENERATION_STORAGE_KEY = "stickerjam_pending_generation_v1";
export const PENDING_GENERATION_TTL_MS = 2 * 60 * 60 * 1000;

export function pendingGenerationKey(userId: string): string {
  return `${PENDING_GENERATION_STORAGE_KEY}:user:${userId}`;
}

export interface PendingGenerationRecord {
  userId: string;
  clientRequestId: string;
  packId: string;
  gridSize: GridSize;
  createdAt: number;
  /** Lightweight deterministic fingerprint of generation inputs to avoid replaying stale requests. */
  payloadFingerprint?: string;
}

// Only the browser writes here. Keep the same retry identity even if this
// tab cannot access sessionStorage or runs out of quota mid-request.
const pageRequests = new Map<string, PendingGenerationRecord>();

export interface GenerationFingerprintInput {
  userPrompt: string;
  styleId: string;
  themeId: string;
  gridSize: GridSize;
  captionMode: CaptionMode;
  captionFontId?: string;
  poseVariant?: number;
  references: ReadonlyArray<{ url: string; role: string }>;
  lockedAnchorUrl?: string | null;
  slots?: ReadonlyArray<{ index: number; pose: string; caption: string; customPose?: string }>;
}

/**
 * Computes a fast, deterministic FNV-1a 64-bit-like hex fingerprint of the user's
 * generation parameters so changing prompt/style/grid/theme/refs/anchor invalidates
 * any stale `pendingGeneration` instead of silently replaying a dead `clientRequestId`.
 */
export function computeGenerationPayloadFingerprint(input: GenerationFingerprintInput): string {
  const canonical = JSON.stringify({
    p: input.userPrompt.trim(),
    s: input.styleId,
    t: input.themeId,
    g: input.gridSize,
    cm: input.captionMode,
    cf: input.captionFontId ?? "",
    pv: input.poseVariant ?? 0,
    a: input.lockedAnchorUrl ?? "",
    r: input.references.map((ref) => `${ref.role}:${ref.url}`),
    sl: (input.slots ?? []).map((slot) => `${slot.index}|${slot.pose}|${slot.caption}|${slot.customPose ?? ""}`),
  });
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function parsePendingGeneration(raw: string | null, userId: string): PendingGenerationRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingGenerationRecord>;
    if (
      parsed.userId !== userId ||
      typeof parsed.clientRequestId !== "string" ||
      typeof parsed.packId !== "string" ||
      (parsed.gridSize !== "3x3" && parsed.gridSize !== "4x4") ||
      typeof parsed.createdAt !== "number"
    ) {
      return null;
    }
    return parsed as PendingGenerationRecord;
  } catch {
    return null;
  }
}

export function readPendingGeneration(
  userId: string,
  expectedFingerprint?: string,
  storage?: Pick<Storage, "getItem" | "removeItem">,
  now = Date.now()
): PendingGenerationRecord | null {
  let pending = storage ? undefined : pageRequests.get(userId);
  try {
    if (!pending) {
      const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
      if (!target) return null;
      const raw = target.getItem(pendingGenerationKey(userId)) ?? target.getItem(PENDING_GENERATION_STORAGE_KEY);
      pending = parsePendingGeneration(raw, userId) ?? undefined;
    }
  } catch {
    return null;
  }
  if (!pending) return null;
  if (now - pending.createdAt > PENDING_GENERATION_TTL_MS) {
    clearPendingGeneration(userId, pending.packId, storage);
    return null;
  }
  if (expectedFingerprint && pending.payloadFingerprint && pending.payloadFingerprint !== expectedFingerprint) {
    return null;
  }
  return pending;
}

export function savePendingGeneration(
  record: PendingGenerationRecord,
  storage?: DraftStorage
): boolean {
  if (!storage && typeof window !== "undefined") pageRequests.set(record.userId, record);
  try {
    const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (!target) return false;
    target.setItem(pendingGenerationKey(record.userId), JSON.stringify(record));
    // Retire only this author's pre-upgrade receipt, and only after saving its replacement.
    if (parsePendingGeneration(target.getItem(PENDING_GENERATION_STORAGE_KEY), record.userId)) {
      target.removeItem(PENDING_GENERATION_STORAGE_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

export function clearPendingGeneration(
  userId: string,
  packId: string,
  storage?: Pick<Storage, "getItem" | "removeItem">
): void {
  if (!storage && pageRequests.get(userId)?.packId === packId) pageRequests.delete(userId);
  try {
    const target = storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null);
    if (!target) return;
    // A response can outlive the workspace that sent it.
    for (const key of [pendingGenerationKey(userId), PENDING_GENERATION_STORAGE_KEY]) {
      if (parsePendingGeneration(target.getItem(key), userId)?.packId === packId) target.removeItem(key);
    }
  } catch {
    console.warn("Could not clear the stored pack request");
  }
}
