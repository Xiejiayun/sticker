import type { GridSize } from "@/db/schema";

export interface CreditPackageConfig {
  id: string;
  nameZh: string;
  nameEn: string;
  descriptionZh: string;
  descriptionEn: string;
  credits: number;
  priceCents: number;
  currency: "usd";
  popular?: boolean;
}

export const DEFAULT_SIGNUP_BONUS_CREDITS = 50;

export function getSignupBonusCredits(): number {
  const raw = process.env.CREDITS_SIGNUP_BONUS?.trim();
  if (!raw) return DEFAULT_SIGNUP_BONUS_CREDITS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_SIGNUP_BONUS_CREDITS;
}

export function getAdvertisedSignupBonusCredits(): number | null {
  const value = process.env.CREDITS_SIGNUP_BONUS?.trim();
  if (!value) return DEFAULT_SIGNUP_BONUS_CREDITS;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function isBillingPageEnabled(): boolean {
  const raw = process.env.NEXT_PUBLIC_BILLING_ENABLED?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export function getGridCreditCost(gridSize: GridSize): number {
  if (gridSize === "4x4") {
    const parsed = Number(process.env.CREDITS_COST_4X4 ?? "15");
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 15;
  }
  const parsed = Number(process.env.CREDITS_COST_3X3 ?? "10");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10;
}

export function getStoreAssetCreditCost(): number {
  const parsed = Number(process.env.CREDITS_COST_STORE_ASSET ?? "5");
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 5;
}

export function getLookExploreCreditCost(): number {
  const parsed = Number(process.env.CREDITS_COST_LOOK_EXPLORE ?? "2");
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 2;
}

export const DEFAULT_CREDIT_PACKAGES: CreditPackageConfig[] = [
  {
    id: "pack-starter",
    nameZh: "尝鲜积分包",
    nameEn: "Starter Pack",
    descriptionZh: "可生成 5 套 3×3 或 3 套 4×4 高清表情包，永不过期",
    descriptionEn: "5× (3×3) or 3× (4×4) HD sticker packs. Never expires.",
    credits: 50,
    priceCents: 499,
    currency: "usd",
  },
  {
    id: "pack-creator",
    nameZh: "创作者积分包",
    nameEn: "Creator Pack",
    descriptionZh: "最受欢迎，可生成 15 套 3×3 或 10 套 4×4 高清表情包",
    descriptionEn: "Most popular. 15× (3×3) or 10× (4×4) HD sticker packs.",
    credits: 150,
    priceCents: 1299,
    currency: "usd",
    popular: true,
  },
  {
    id: "pack-studio",
    nameZh: "工作室大礼包",
    nameEn: "Studio Pack",
    descriptionZh: "高性价比批量创作，可生成 40 套 3×3 高清表情包",
    descriptionEn: "Best value for power creators. 40× (3×3) HD packs.",
    credits: 400,
    priceCents: 2999,
    currency: "usd",
  },
];

export function getCreditPackageById(id: string): CreditPackageConfig | undefined {
  return DEFAULT_CREDIT_PACKAGES.find((pkg) => pkg.id === id);
}

export interface CreditPackageSummary {
  packs3x3: number;
  packs4x4: number;
  perPack3x3Usd: string;
  savingsPercent: number;
  descriptionZh: string;
  descriptionEn: string;
}

export function formatCreditPackageSummary(
  pkg: CreditPackageConfig,
  cost3x3: number,
  cost4x4: number
): CreditPackageSummary {
  const safe3x3 = Number.isFinite(cost3x3) && cost3x3 > 0 ? cost3x3 : 10;
  const safe4x4 = Number.isFinite(cost4x4) && cost4x4 > 0 ? cost4x4 : 15;
  const packs3x3 = Math.floor(pkg.credits / safe3x3);
  const packs4x4 = Math.floor(pkg.credits / safe4x4);
  const perPack3x3Usd = (((pkg.priceCents / 100) * safe3x3) / pkg.credits).toFixed(2);

  const starter = DEFAULT_CREDIT_PACKAGES[0];
  const basePerCredit = starter.priceCents / starter.credits;
  const thisPerCredit = pkg.priceCents / pkg.credits;
  const savingsPercent = Math.max(0, Math.round((1 - thisPerCredit / basePerCredit) * 100));

  const prefixZh =
    pkg.id === "pack-creator"
      ? "最受欢迎，"
      : pkg.id === "pack-studio"
        ? "高性价比批量创作，"
        : "";
  const suffixZh = pkg.id === "pack-starter" ? "，永不过期" : "";
  const descriptionZh = `${prefixZh}可生成 ${packs3x3} 套 3×3 或 ${packs4x4} 套 4×4 高清表情包${suffixZh}`;

  const prefixEn =
    pkg.id === "pack-creator"
      ? "Most popular. "
      : pkg.id === "pack-studio"
        ? "Best value for power creators. "
        : "";
  const suffixEn = pkg.id === "pack-starter" ? ". Never expires." : ".";
  const descriptionEn = `${prefixEn}${packs3x3}× (3×3) or ${packs4x4}× (4×4) HD sticker packs${suffixEn}`;

  return {
    packs3x3,
    packs4x4,
    perPack3x3Usd,
    savingsPercent,
    descriptionZh,
    descriptionEn,
  };
}
