import { copyKey } from "@/i18n/copy";
import { CAPTION_FONT_PRESETS } from "@/config/fonts";
import { DEFAULT_CREDIT_PACKAGES } from "@/config/pricing";
import { STYLE_PRESETS } from "@/config/styles";
import { THEME_CATEGORIES, THEME_PACKS } from "@/config/themes";
import { STORE_PLATFORM_SPECS } from "@/lib/slicer/platform-specs";

export type MessageCatalog = Record<string, unknown>;
export type RouteMessageScope =
  | "layout"
  | "home"
  | "auth"
  | "pricing"
  | "packs"
  | "packView"
  | "studio"
  | "privacy"
  | "terms";

/**
 * Shared public API error messages rendered through `errorCopy()` (`src/i18n/errors.ts`).
 */
const PUBLIC_ERROR_COPY_MESSAGES: readonly string[] = [
  "Please sign in to continue.",
  "Sticker pack not found",
  "Image storage is not configured",
  "Not enough credits. Please top up and try again.",
  "Please check your settings and try again.",
  "This credit pack is unavailable. Please refresh and try again.",
  "A reference image is unavailable. Please upload it again.",
  "Wait for your sticker pack to finish before generating store assets.",
  "The original sticker sheet is unavailable. Please reload and try again.",
];

/**
 * Copy keys rendered by `Footer` (shared across every route via `[locale]/layout.tsx`).
 */
const LAYOUT_COPY_MESSAGES: readonly string[] = [
  "All rights reserved.",
  "Client-side lossless slicing · Auto credit refund on failure",
  "Contact:",
  "Footer",
  "My Packs",
  "Pricing",
  "Privacy Policy",
  "Studio",
  "Terms of Service",
  "🔒 Photos are only used for your generation—never public or used for model training",
];

/**
 * Copy keys rendered by `AuthForm` and `useTurnstile` on `/auth`.
 */
const AUTH_COPY_MESSAGES: readonly string[] = [
  ".",
  "Access is currently restricted to allowlisted accounts.",
  "Another verification is in progress",
  "By continuing, you agree to our",
  "Cancel verification",
  "Checking your request. No need to submit again.",
  "Continue with Google",
  "Continue with your Google account. New accounts are created automatically.",
  "Google sign in failed",
  "Google sign in failed. Please try again.",
  "Privacy Policy",
  "Redirecting to Google...",
  "Select the checkbox below. We’ll continue automatically.",
  "Sign in to StickerJam",
  "Terms of Service",
  "This email already exists without a linked Google account. Please contact support.",
  "Verification was not completed. Please try again.",
  "Verify you’re human",
  "and",
  "{value0} welcome credits for new accounts",
];

/**
 * Copy keys rendered by `PricingClient` on `/pricing`.
 */
const PRICING_COPY_MESSAGES: readonly string[] = [
  "3×3 packs cost {value0} credits, 4×4 packs cost {value1} credits. Auto-refund on failure.",
  "Auto Refund",
  "Auto-Refund on Failure",
  "Balance Adjustment",
  "Buy Now",
  "Checkout was canceled.",
  "Confirming your payment and verifying credit settlement...",
  "Could not connect to checkout. Please try again.",
  "Create anytime with zero subscriptions",
  "Credits Never Expire",
  "Current Balance: {value0} Credits",
  "Encrypted Stripe Checkout",
  "Failed to start checkout",
  "If you completed checkout, your credits will appear in your balance and ledger once confirmed.",
  "Instant wallet refund if generation fails",
  "One-Time Credit Packs · Never Expire",
  "Pack Generation",
  "Payment confirmed! Your credits have been added to your wallet.",
  "Payment confirmed! {value0} credits have been added to your wallet.",
  "Payment settlement is still processing and credits have not posted yet. Recheck in a moment or check the ledger below.",
  "Please sign in before purchasing credits",
  "Popular",
  "Purchase",
  "Questions about billing, credits, or your account? Contact ",
  "Recent Credit History",
  "Recheck",
  "Redirecting to Stripe...",
  "Sign In to Buy",
  "Signup Bonus",
  "Store assets",
  "This order did not settle. Contact support if you were charged.",
  "Trusted checkout · Photo privacy protected",
  "credits",
  "{value0}× (3×3) or {value1}× (4×4) HD sticker packs. Never expires.",
  "~{value0} / 3×3 pack",
  "~{value0} / pack · Save {value1}",
];

/**
 * Copy keys rendered by `PacksGallery` on `/packs`.
 */
const PACKS_COPY_MESSAGES: readonly string[] = [
  "All your expressions, in one place. Open a finished sheet to save individual PNGs or download the full ZIP.",
  "Cancel",
  "Cloud storage cleanup failed. The pack was kept so you can retry deletion.",
  "Completed",
  "Confirm",
  "Could not load your packs. The service may have reached its resource limit. Please retry later.",
  "Custom",
  "Delete",
  "Delete pack",
  "Dismiss",
  "Failed",
  "Failed to delete pack. Please try again.",
  "Failed to load more packs. Please retry.",
  "Generating",
  "In Progress / Failed",
  "Keep character & captions, generate with fresh poses",
  "Load more ({value0} of {value1})",
  "Loading...",
  "My Sticker Packs",
  "New Sticker Pack",
  "No matching sticker packs found.",
  "No sticker packs yet. Create your first one!",
  "Open Studio",
  "Queued",
  "Reference photo pack",
  "Remix",
  "Retry",
  "Search prompt, style, or theme...",
  "Sign In",
  "Sign in to view your Sticker Packs",
  "Slice",
  "This pack is still generating. Wait for it to finish before deleting.",
  "Your finished sticker sheet",
];

/**
 * Copy keys rendered by `PackFromQuery`, `PackExporter`, `StickerPolishModal`,
 * `StoreAssetWorkshop`, `platform-specs.ts`, `store-assets.ts`, and `asset-builder.ts`.
 */
const PACK_EXPORTER_COPY_MESSAGES: readonly string[] = [
  "#{value0}",
  "1. Target Platform",
  "1:1 icon",
  "2. Companion Store Assets",
  "AI Banner",
  "All WeChat companion assets included ({value0})",
  "Auto Center Subject",
  "Auto Match",
  "Back to My Packs",
  "Black",
  "Blue",
  "Bottom",
  "Byte-limit check failed ({value0} oversized file(s) — not submission-ready)",
  "Caption for #{value0}",
  "Caption style",
  "Chat",
  "Chat Preview",
  "Chat Preview · Sticker #{value0}",
  "Chat sticker preview",
  "Choose native PNG for chat or archiving. Store files use fixed platform sizes; enlarging them adds no detail.",
  "Click any sticker below to edit its text.",
  "Click to polish",
  "Clipboard image copy is not supported in this browser; please download instead.",
  "Close",
  "Companion assets included: {value0}",
  "Compressing & Packaging...",
  "Copied",
  "Copy",
  "Copy PNG",
  "Could not save this sticker. Please try again.",
  "Cozy & Warm",
  "Cream Stage",
  "Create Another",
  "Crop",
  "Crop & Position Nudge",
  "Custom",
  "Cut from the sheet with transparency, without store downsizing",
  "Cutout",
  "Cutout settings",
  "Dark",
  "Dark Mode",
  "Download Draft ZIP Anyway",
  "Download native PNG ZIP ({value0})",
  "Drag to reorder",
  "Each cell ≈",
  "Emoji (128×128)",
  "Enable",
  "Enable Caption Overlay",
  "Encoded file",
  "Export {value0} Bundle",
  "Exported {value0} files · Max {value1}KB · All within platform byte limits ✅",
  "Failed to copy image",
  "Failed to generate",
  "Failed to load pack. Please reload and try again.",
  "Festive Party",
  "File backdrop",
  "File size",
  "Font",
  "Full Center",
  "Generate AI Banner ({value0} cr)",
  "Generate AI Cover ({value0} cr)",
  "Generate AI Icon ({value0} cr)",
  "Generating banner...",
  "Generating your HD 1:1 sticker sheet...",
  "Generating...",
  "Generation Failed (Credits Auto-Refunded)",
  "Generation failed. Please try again; your credits have been refunded.",
  "Grid",
  "Head Focus",
  "Icon preview",
  "Inherits global cutout settings. Enable override if this specific sticker needs a different tolerance.",
  "Inspect encoded file (1:1)",
  "Insufficient credits (needs {value0}).",
  "Keep this page open; results appear automatically.",
  "Light",
  "Light Mode",
  "Loading sticker pack...",
  "Mint Breeze",
  "Missing pack ID",
  "Move sticker earlier",
  "Move sticker later",
  "Native PNG",
  "Native PNG (Recommended)",
  "Next sticker",
  "No-text template",
  "Optional note (e.g. front face close-up)",
  "Optional note (e.g. waving half-body)",
  "Optional scene direction (e.g. picnic in a sunny park; no text will be drawn)",
  "Over byte limit: {value0} file(s) exceed budget — not ready for submission (see list below)",
  "Override",
  "Pack not found",
  "Packaging ZIP...",
  "Panel Icon ✓",
  "Per-Sticker Cutout Override",
  "Pill",
  "Playful Meme",
  "Please sign in to generate AI store assets",
  "Polish",
  "Polish sticker #{value0}",
  "Polished",
  "Pop",
  "Position",
  "Preserves original artwork details",
  "Previous sticker",
  "Protect pale materials on white (off: classic)",
  "Quick Chat",
  "Regenerate ({value0} cr)",
  "Regenerate AI Banner ({value0} cr)",
  "Remove Solid Background",
  "Rendering preview...",
  "Requires {value0}–{value1} stickers",
  "Reset",
  "Reset order",
  "Save Sheet",
  "Save native PNG instead",
  "Save sticker",
  "Saved",
  "Saved native PNG",
  "Send over one of your new stickers!",
  "Send that sticker!",
  "Share",
  "Share / Save",
  "Share failed",
  "Sheet",
  "Sheet sliced & ready! Copy any sticker, click to polish, or switch to Store Submission Pack.",
  "Shift X",
  "Shift Y",
  "Slice, polish, and share anywhere.",
  "Slicing failed. Please reload the sheet and try again.",
  "Slicing stickers...",
  "Smart Seam Slicing",
  "Soft matte (off: classic)",
  "Sticker",
  "Sticker (320×320)",
  "Sticker Quick Polish",
  "Sticker Text Overlay",
  "Sticker {value0}",
  "StickerJam Sticker",
  "Store Cover ✓",
  "Store Pack",
  "Store banner preview",
  "Store cover preview",
  "Style",
  "Submission Checklist",
  "Sunny & Upbeat",
  "Sunny Pop",
  "Sweet Berry",
  "Target spec: {value0}×{value1} {value2}, limit ≤{value3}KB (verified after encoding)",
  "Template",
  "Text",
  "This sticker exceeds the platform file limit ({value0} / {value1} bytes). Reduce the border or save a native PNG instead.",
  "Tip: Click Copy on any card to paste straight into chat.",
  "Tolerance",
  "Top",
  "Top up credits →",
  "Transparent Cutout",
  "Transparent background enabled (no hard white box)",
  "Transparent background recommended to avoid rectangular box rejection",
  "Try reducing the white border, simplifying overlays, or adjusting single-cell cutout settings, or download the draft ZIP below.",
  "Use as Cover",
  "Use as Icon",
  "Verified compliant: all files meet {value0}×{value1} {value2} and byte limits",
  "Vertical",
  "White",
  "White Border",
  "Work & Coffee",
  "Yellow",
  "ZIP export failed. Please try again.",
  "Zoom",
  "{value0} credits / AI",
  "{value0} stickers",
  "{value0} stickers (KakaoTalk static sets need 24 or 32; combine two 4×4 packs for 32)",
  "{value0} stickers (WeChat albums require 16 or 24; 9 works for individual singles)",
  "{value0} stickers (matches KakaoTalk 24/32-pack rule)",
  "{value0} stickers (matches LINE tier)",
  "{value0} stickers (matches WeChat 16/24-pack rule)",
  "{value0} stickers (select 8 of them when submitting an 8-pack on LINE)",
  "{value0} stickers (within {value1}–{value2})",
  "{value0} stickers · Click any image to polish crop or text",
  "{value0} stickers · Drag to reorder · Click to polish",
];

/**
 * Copy keys rendered by `StudioWorkspace`, `SlotActionPickerModal`, and `GenerationComplete`
 * (note: `StudioWorkspace` also dynamically mounts `PackExporter` when a generation completes).
 */
const STUDIO_COPY_MESSAGES: readonly string[] = [
  "3D & Craft",
  "A cheerful girl with a brown bob haircut, yellow bow clip, and cozy cream sweater",
  "A chubby orange-and-white tabby cat wearing a cozy red knit scarf and round glasses",
  "A cute Shiba Inu wearing a blue striped shirt, tie, and glasses holding iced coffee",
  "A fluffy cream-colored Corgi puppy with big ears wearing a tiny strawberry bowtie",
  "AI One-Liner Planner ({value0} slots)",
  "AI Plan {value0} Slots",
  "AI theme planning endpoint is wired up, but no text LLM key (LLM_ENHANCE_API_KEY / LLM_THEME_PLAN_API_KEY) is configured yet. Use Bulk Paste, Auto-Fill Blanks, or edit slots directly below.",
  "Act out the caption “{value0}”",
  "Add Photo",
  "Add a pose or caption to preview",
  "All ({value0})",
  "Also update caption",
  "Apply to Slots",
  "Auto",
  "Auto-Fill Blanks{value0}",
  "Browse {value0} curated poses across all {value1} themes",
  "Bulk Paste Lines",
  "Cancel",
  "Caption Font",
  "Caption for #{value0}",
  "Character",
  "Character / Pet Description (hair, outfit, accessories, colors)",
  "Choose Curated Art Style",
  "Choose a lettering style for sticker text",
  "Clear All",
  "Close action library",
  "Connection lost ({value0}). Retrying or reloading will check your original request first without charging twice.",
  "Create another pack",
  "Credits: ",
  "Custom",
  "Cute",
  "Cycle pose for slot {value0}",
  "Describe any theme, e.g., software engineer debugging day, chaotic house cat, cafe shop mascot...",
  "Describe custom pose or reaction...",
  "Dismiss",
  "Draft saved. Please sign in to upload reference photos and generate.",
  "Edit any pose directly, cycle single slots, or swap from the full library",
  "Enter 1 pose description per line (fills slots 1..9 or 1..16):",
  "Failed to generate theme plan.",
  "Failed to prepare reference image",
  "Failed to start generation",
  "Failed to upload reference image",
  "Funny",
  "Generate HD Pack ({value0} Credits)",
  "Generating ({value0}s)...",
  "Generating your HD 1:1 sticker sheet...",
  "Generating your HD sticker sheet...",
  "Generation Failed (Credits Auto-Refunded)",
  "Grid Layout & Caption Mode",
  "HD 1:1",
  "HD 1:1 Grid Size",
  "Illustration",
  "Image storage is not configured",
  "Imported custom lines into slots. Fill remaining blanks or click Auto-Fill Blanks.",
  "Keep this page open; the exporter will open automatically once finished.",
  "Low Credits ({value0}/{value1}) · Top Up",
  "Matched: {value0}",
  "Mix & Match",
  "My Packs",
  "Network error",
  "No Text",
  "No matching poses found. Try another keyword.",
  "No text",
  "Not enough credits (needs {value0}). Please top up on Pricing.",
  "One slot per line. Use \"Pose description | Short caption\" to set both:",
  "Or type directly in any slot below, or pick from the library",
  "Outfit",
  "Pet",
  "Pet photo detected · Try Cute Pet",
  "Pick library action for slot {value0}",
  "Planning...",
  "Please enter a character description or upload at least 1 reference photo",
  "Please enter a theme idea (at least 2 characters).",
  "Please sign in before uploading photos",
  "Please sign in to generate (your draft is saved)",
  "Polite",
  "Pop & Meme",
  "Preparing references and HD prompt...",
  "Preview every expression from your finished sheet. Save individual PNGs or take the whole pack as a ZIP.",
  "Previews show art style only—your subject comes from Step 1",
  "Prop",
  "Queued, preparing prompt...",
  "Recovered your original submission without charging twice.",
  "Reference Photos (Click or drag & drop)",
  "Reference photo",
  "Reference photos are still uploading...",
  "Refining details and saving full-resolution sheet...",
  "Replace Slot #{value0} from Action Library",
  "Replace from library",
  "Reset Defaults",
  "Reset slot {value0}",
  "Reset this slot",
  "Rough style & font preview — final stickers are freshly drawn by AI",
  "Search poses, captions, or themes (e.g., coffee, hug, meme...)",
  "Selected",
  "Short text",
  "Shuffle Poses ({value0}/{value1})",
  "Sign In",
  "Sign In to Create",
  "Sign in to use AI theme planning, or use bulk paste / manual editing below.",
  "Slice & Download",
  "Slicing and downloads are free. Your sheet is saved in My Packs.",
  "Slot {value0} action pose",
  "Sticker Captions",
  "Sticker Pack Studio",
  "Style category filter",
  "Style preview",
  "Subject & Reference Photos (0–4)",
  "Theme Pack & Per-Slot Editor",
  "Theme category filter",
  "Tip: Art style and pure-white grid layout are locked by presets below—just describe your subject here.",
  "Try an example:",
  "Try another pose",
  "Try:",
  "Type pose for #{value0} or pick from library...",
  "Upload reference photos or describe your character → Pick a curated style & theme → Generate an HD 1:1 sticker sheet",
  "Witty",
  "Yawning with a coffee mug\nWearing sunglasses giving peace sign\nStaring at screen in shock...",
  "Yawning with a coffee mug | Need coffee\nWearing sunglasses peace sign | Done!\nStaring at screen in shock | SOS",
  "Your custom theme still has {value0} empty slot(s). Fill them in, use AI Plan, or click Auto-Fill Blanks.",
  "Your expressions are ready to go.",
  "Your finished sticker sheet",
  "Your sheet is ready · Next, slice & download",
  "credits",
  "e.g., A chubby orange-and-white tabby cat wearing a cozy red knit scarf and round glasses...",
  "pcs",
  "{value0} credits",
  "{value0} expressions",
  "{value0} style preview",
  "{value0}s",
  "·Current",
  "☕ Cozy cafe owner customer chat stickers",
  "✨ Kept your character, captions & slot order, and switched to pose take {value0}/{value1}!",
  "✨ Planned {value0} custom poses! Tweak any slot before generating.",
  "🍊 Chubby Tabby Cat",
  "🏃 Gym motivation & skipping workout",
  "🐕 Office Shiba",
  "🐱 Mischievous cat causing chaos at home",
  "🐾 Cream Corgi",
  "👧 Bob-Hair Girl",
  "💻 Programmer debugging & deploy day",
  "🔒 Photos are private and only used for your generation",
];

// Dynamically derived catalog strings from curated config modules.
const CAPTION_FONT_NAME_MESSAGES = CAPTION_FONT_PRESETS.map((font) => font.nameEn);
const CAPTION_FONT_TAGLINE_MESSAGES = CAPTION_FONT_PRESETS.map((font) => font.taglineEn);
const STYLE_NAME_MESSAGES = STYLE_PRESETS.map((style) => style.nameEn);
const STYLE_TAGLINE_MESSAGES = STYLE_PRESETS.map((style) => style.taglineEn);
const CREDIT_PACKAGE_MESSAGES = DEFAULT_CREDIT_PACKAGES.map((pkg) => pkg.nameEn);
const THEME_NAME_MESSAGES = THEME_PACKS.map((theme) => theme.nameEn);
const THEME_CATEGORY_MESSAGES = THEME_CATEGORIES.map((category) => category.nameEn);
const THEME_DESCRIPTION_MESSAGES = THEME_PACKS.map((theme) => theme.descriptionEn);
const THEME_POSE_AND_CAPTION_MESSAGES = THEME_PACKS.flatMap((theme) =>
  theme.slots.flatMap((slot) => [
    slot.captionEn,
    slot.pose,
    ...slot.variants.map((variant) => variant.pose),
  ])
);
const PLATFORM_SPEC_MESSAGES = Object.values(STORE_PLATFORM_SPECS).flatMap((spec) =>
  [
    spec.nameEn,
    spec.badgeEn,
    spec.summaryEn,
    spec.thumbnails?.labelEn,
    spec.cover?.labelEn,
    spec.icon?.labelEn,
    spec.banner?.labelEn,
  ].filter((value): value is string => typeof value === "string")
);

function uniqueKeys(messages: readonly string[]): readonly string[] {
  return [...new Set(messages.map(copyKey))];
}

interface RouteMessageSpec {
  namespaces: readonly string[];
  copyKeys: readonly string[];
}

export const ROUTE_MESSAGE_SCOPES: Record<RouteMessageScope, RouteMessageSpec> = {
  layout: {
    namespaces: ["brand", "nav"],
    copyKeys: uniqueKeys(LAYOUT_COPY_MESSAGES),
  },
  home: {
    namespaces: ["common"],
    copyKeys: [],
  },
  auth: {
    namespaces: ["brand"],
    copyKeys: uniqueKeys(AUTH_COPY_MESSAGES),
  },
  pricing: {
    namespaces: [],
    copyKeys: uniqueKeys([
      ...PRICING_COPY_MESSAGES,
      ...PUBLIC_ERROR_COPY_MESSAGES,
      ...CREDIT_PACKAGE_MESSAGES,
      ...STYLE_NAME_MESSAGES,
    ]),
  },
  packs: {
    namespaces: [],
    copyKeys: uniqueKeys([
      ...PACKS_COPY_MESSAGES,
      ...STYLE_NAME_MESSAGES,
      ...THEME_NAME_MESSAGES,
    ]),
  },
  packView: {
    namespaces: [],
    copyKeys: uniqueKeys([
      ...PACK_EXPORTER_COPY_MESSAGES,
      ...PUBLIC_ERROR_COPY_MESSAGES,
      ...CAPTION_FONT_NAME_MESSAGES,
      ...STYLE_NAME_MESSAGES,
      ...THEME_NAME_MESSAGES,
      ...PLATFORM_SPEC_MESSAGES,
    ]),
  },
  studio: {
    namespaces: [],
    copyKeys: uniqueKeys([
      ...STUDIO_COPY_MESSAGES,
      ...PACK_EXPORTER_COPY_MESSAGES,
      ...PUBLIC_ERROR_COPY_MESSAGES,
      ...CAPTION_FONT_NAME_MESSAGES,
      ...CAPTION_FONT_TAGLINE_MESSAGES,
      ...STYLE_NAME_MESSAGES,
      ...STYLE_TAGLINE_MESSAGES,
      ...THEME_CATEGORY_MESSAGES,
      ...THEME_NAME_MESSAGES,
      ...THEME_DESCRIPTION_MESSAGES,
      ...THEME_POSE_AND_CAPTION_MESSAGES,
      ...PLATFORM_SPEC_MESSAGES,
    ]),
  },
  privacy: {
    namespaces: [],
    copyKeys: [],
  },
  terms: {
    namespaces: [],
    copyKeys: [],
  },
};

export function pickRouteMessages(
  allMessages: MessageCatalog,
  route: RouteMessageScope,
  locale?: string
): MessageCatalog {
  const spec = ROUTE_MESSAGE_SCOPES[route];
  const picked: MessageCatalog = {};

  for (const namespace of spec.namespaces) {
    if (Object.hasOwn(allMessages, namespace)) {
      picked[namespace] = allMessages[namespace];
    }
  }

  // `createCopy()` returns the English source string verbatim when a key is absent from `messages.copy`,
  // and every entry in `en.json`'s `copy` object equals its own source string (verified by tests).
  // Omitting `copy` for English saves ~92 KB on `/studio` and 100% of `copy` bytes on every route.
  if (
    locale !== "en" &&
    spec.copyKeys.length > 0 &&
    allMessages.copy &&
    typeof allMessages.copy === "object"
  ) {
    const sourceCopy = allMessages.copy as Record<string, string>;
    const subset: Record<string, string> = {};
    for (const key of spec.copyKeys) {
      if (Object.hasOwn(sourceCopy, key)) {
        subset[key] = sourceCopy[key];
      }
    }
    if (Object.keys(subset).length > 0) {
      picked.copy = subset;
    }
  }

  return picked;
}
