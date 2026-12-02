"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLocale } from "next-intl";
import { Coins, Loader2, CheckCircle2, AlertCircle, Sparkles, ShieldCheck, RefreshCw, Infinity as InfinityIcon, Mail } from "lucide-react";
import { BRAND } from "@/config/brand";
import { DEFAULT_CREDIT_PACKAGES, formatCreditPackageSummary } from "@/config/pricing";
import { useSession } from "@/lib/auth-client";

interface LedgerEntry {
  id: string;
  delta: number;
  type: "SIGNUP_BONUS" | "PURCHASE" | "HOLD" | "REFUND" | "ADJUSTMENT";
  note: string | null;
  createdAt: string;
}

interface OrderStatusPayload {
  id: string;
  status: "PENDING" | "PAID" | "FAILED";
  creditsGranted: number;
  paidAt: string | null;
  credited: boolean;
}

interface CreditsResponse {
  balance?: number;
  ledger?: LedgerEntry[];
  gridCosts?: { "3x3"?: number; "4x4"?: number };
  order?: OrderStatusPayload;
}

type CheckoutConfirmState = "idle" | "confirming" | "confirmed" | "delayed" | "failed" | "unverified";

const LEDGER_LABELS: Record<
  LedgerEntry["type"],
  { zh: string; en: string; badgeClass: string }
> = {
  SIGNUP_BONUS: {
    zh: "注册赠送",
    en: "Signup Bonus",
    badgeClass: "bg-[#FFF3C4] text-[#1E1B2E]",
  },
  PURCHASE: {
    zh: "积分充值",
    en: "Purchase",
    badgeClass: "bg-[#E8FAF8] text-[#178875]",
  },
  HOLD: {
    zh: "生成消费",
    en: "Pack Generation",
    badgeClass: "bg-[#FFF0F0] text-[#EE5253]",
  },
  REFUND: {
    zh: "失败退还",
    en: "Auto Refund",
    badgeClass: "bg-[#E8F4FD] text-[#1D4ED8]",
  },
  ADJUSTMENT: {
    zh: "积分调整",
    en: "Balance Adjustment",
    badgeClass: "bg-[#F4EFE6] text-[#1E1B2E]",
  },
};

export function PricingClient({
  checkoutStatus,
  checkoutOrderId,
  cost3x3 = 10,
  cost4x4 = 15,
}: {
  checkoutStatus?: string;
  checkoutOrderId?: string;
  cost3x3?: number;
  cost4x4?: number;
}) {
  const locale = useLocale();
  const isZh = locale === "zh";
  const { data: session } = useSession();

  const [balance, setBalance] = useState<number | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [activeCost3x3, setActiveCost3x3] = useState(cost3x3);
  const [activeCost4x4, setActiveCost4x4] = useState(cost4x4);
  const [confirmState, setConfirmState] = useState<CheckoutConfirmState>(
    checkoutStatus === "success" ? (checkoutOrderId ? "confirming" : "unverified") : "idle"
  );
  const [confirmedCredits, setConfirmedCredits] = useState<number | null>(null);
  const [confirmAttempt, setConfirmAttempt] = useState(0);
  const [buyingId, setBuyingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setActiveCost3x3(cost3x3);
    setActiveCost4x4(cost4x4);
  }, [cost3x3, cost4x4]);

  useEffect(() => {
    if (!session?.user) {
      if (checkoutStatus === "success") {
        setConfirmState("unverified");
      }
      return;
    }

    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const verifyingOrder = checkoutStatus === "success" && Boolean(checkoutOrderId);
    if (verifyingOrder) {
      setConfirmState("confirming");
    } else if (checkoutStatus === "success") {
      setConfirmState("unverified");
    } else {
      setConfirmState("idle");
    }

    const endpoint = verifyingOrder
      ? `/api/credits?orderId=${encodeURIComponent(checkoutOrderId!)}`
      : "/api/credits";

    let polls = 0;
    const MAX_POLLS = 15;

    async function loadCredits() {
      try {
        const res = await fetch(endpoint);
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as CreditsResponse;
        if (cancelled) return;

        if (typeof data.balance === "number") setBalance(data.balance);
        if (Array.isArray(data.ledger)) setLedger(data.ledger);
        if (typeof data.gridCosts?.["3x3"] === "number" && data.gridCosts["3x3"] > 0) {
          setActiveCost3x3(data.gridCosts["3x3"]);
        }
        if (typeof data.gridCosts?.["4x4"] === "number" && data.gridCosts["4x4"] > 0) {
          setActiveCost4x4(data.gridCosts["4x4"]);
        }

        if (verifyingOrder) {
          if (data.order?.credited) {
            setConfirmedCredits(data.order.creditsGranted);
            setConfirmState("confirmed");
            return;
          }
          if (data.order?.status === "FAILED") {
            setConfirmState("failed");
            return;
          }
          polls++;
          if (polls < MAX_POLLS) {
            pollTimer = setTimeout(loadCredits, 2000);
          } else {
            setConfirmState("delayed");
          }
        }
      } catch {
        if (!cancelled && verifyingOrder) {
          setConfirmState("delayed");
        }
      }
    }

    loadCredits();
    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [session?.user, checkoutStatus, checkoutOrderId, confirmAttempt]);

  async function handleBuy(packageId: string) {
    setError(null);
    if (!session?.user) {
      setError(isZh ? "请先登录后再购买积分包" : "Please sign in before purchasing credits");
      return;
    }

    setBuyingId(packageId);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageId, locale }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        error?: string;
      };

      if (!res.ok || !data.checkoutUrl) {
        setError(data.error || (isZh ? "创建支付链接失败（请检查 Stripe 配置）" : "Failed to start checkout"));
        return;
      }

      window.location.href = data.checkoutUrl;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Checkout failed");
    } finally {
      setBuyingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 space-y-10">
      {/* Checkout feedback banners (verified against owner's settled order & ledger) */}
      {checkoutStatus === "success" && confirmState === "confirming" && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-5 py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#FB5607]" />
          <span>
            {isZh
              ? "正在确认支付结果并核对积分入账，请稍候..."
              : "Confirming your payment and verifying credit settlement..."}
          </span>
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "confirmed" && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#2EC4B6] bg-[#E8FAF8] px-5 py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <span>
            {isZh
              ? `支付已确认！${confirmedCredits ? `+${confirmedCredits} 积分` : "积分"}已安全到账。`
              : `Payment confirmed! ${confirmedCredits ? `+${confirmedCredits} credits` : "Your credits"} have been added to your wallet.`}
          </span>
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "delayed" && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#FB5607] bg-[#FFF4EE] px-5 py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <span className="flex items-center gap-2.5">
            <AlertCircle className="h-5 w-5 shrink-0 text-[#FB5607]" />
            <span>
              {isZh
                ? "支付回调仍在确认中，暂未检测到积分入账。请稍后点击重新核对或查看下方明细。"
                : "Payment settlement is still processing and credits have not posted yet. Recheck in a moment or check the ledger below."}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setConfirmAttempt((n) => n + 1)}
            className="sticker-btn bg-white px-3.5 py-1.5 text-xs font-extrabold text-[#1E1B2E] cursor-pointer"
          >
            {isZh ? "重新核对" : "Recheck"}
          </button>
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "failed" && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#EE5253] bg-[#FFF0F0] px-5 py-3.5 text-sm font-extrabold text-[#EE5253]"
        >
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>
            {isZh
              ? "该订单未完成入账，如有疑问请联系支持邮箱核对。"
              : "This order did not settle. Contact support if you were charged."}
          </span>
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "unverified" && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#1E1B2E]/30 bg-[#FFFDF7] px-5 py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <ShieldCheck className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <span>
            {isZh
              ? "如已完成支付，积分到账后会自动显示在您的余额与下方积分明细中。"
              : "If you completed checkout, your credits will appear in your balance and ledger once confirmed."}
          </span>
        </div>
      )}

      {checkoutStatus === "canceled" && (
        <div className="flex items-center gap-2.5 rounded-2xl border-2 border-[#FB5607] bg-[#FFF4EE] px-5 py-3.5 text-sm font-extrabold text-[#1E1B2E]">
          <AlertCircle className="h-5 w-5 text-[#FB5607]" />
          <span>{isZh ? "已取消本次支付。" : "Checkout was canceled."}</span>
        </div>
      )}

      <div className="text-center space-y-2">
        <h1 className="text-3xl sm:text-4xl font-black">
          {isZh ? "按需购买积分包 · 永不过期" : "One-Time Credit Packs · Never Expire"}
        </h1>
        <p className="text-sm sm:text-base font-medium text-[#645E78]">
          {isZh
            ? `3×3 表情包消耗 ${activeCost3x3} 积分，4×4 表情包消耗 ${activeCost4x4} 积分，生成失败自动全额退还。`
            : `3×3 packs cost ${activeCost3x3} credits, 4×4 packs cost ${activeCost4x4} credits. Auto-refund on failure.`}
        </p>

        {session?.user && balance !== null && (
          <div className="pt-2">
            <span className="inline-flex items-center gap-2 rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-5 py-1.5 text-sm font-black">
              <Coins className="h-4 w-4 text-[#FB5607]" />
              <span>
                {isZh ? `当前可用余额：${balance} 积分` : `Current Balance: ${balance} Credits`}
              </span>
            </span>
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border-2 border-[#EE5253] bg-[#FFF0F0] px-4 py-3 text-sm font-bold text-[#EE5253]">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Package Cards */}
      <div className="grid gap-6 md:grid-cols-3">
        {DEFAULT_CREDIT_PACKAGES.map((pkg) => {
          const summary = formatCreditPackageSummary(pkg, activeCost3x3, activeCost4x4);
          const discountBadge =
            summary.savingsPercent > 0
              ? isZh
                ? `${pkg.id === "pack-studio" ? "低至" : "约"} $${summary.perPack3x3Usd} / 套 · 立省 ${summary.savingsPercent}%`
                : `~$${summary.perPack3x3Usd} / pack · Save ${summary.savingsPercent}%`
              : isZh
                ? `约 $${summary.perPack3x3Usd} / 套 (3×3)`
                : `~$${summary.perPack3x3Usd} / 3×3 pack`;

          return (
          <div
            key={pkg.id}
            className={`sticker-card p-6 flex flex-col justify-between space-y-6 ${
              pkg.popular ? "bg-[#FFF3C4]" : "bg-white"
            }`}
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xl font-black">
                  {isZh ? pkg.nameZh : pkg.nameEn}
                </h2>
                {pkg.popular && (
                  <span className="rounded-full border-2 border-[#1E1B2E] bg-[#E04848] px-2.5 py-0.5 text-xs font-extrabold text-white">
                    {isZh ? "推荐" : "Popular"}
                  </span>
                )}
              </div>
              <p className="text-xs font-medium text-[#645E78]">
                {isZh ? summary.descriptionZh : summary.descriptionEn}
              </p>
              <span className="inline-block rounded-full bg-[#E8FAF8] px-2.5 py-0.5 text-[11px] font-extrabold text-[#0F766E]">
                {discountBadge}
              </span>
            </div>

            <div className="space-y-4">
              <div className="flex items-baseline gap-1">
                <span className="text-4xl font-black tabular-nums">
                  ${(pkg.priceCents / 100).toFixed(2)}
                </span>
                <span className="text-xs font-bold text-[#645E78]">
                  / {pkg.credits} {isZh ? "积分" : "credits"}
                </span>
              </div>

              {session?.user ? (
                <button
                  type="button"
                  onClick={() => handleBuy(pkg.id)}
                  disabled={buyingId !== null}
                  className="sticker-btn flex w-full items-center justify-center gap-2 bg-[#1E1B2E] py-2.5 text-sm font-extrabold text-white cursor-pointer disabled:opacity-60"
                >
                  {buyingId === pkg.id ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{isZh ? "跳转 Stripe 支付..." : "Redirecting to Stripe..."}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      <span>{isZh ? "立即购买" : "Buy Now"}</span>
                    </>
                  )}
                </button>
              ) : (
                <Link
                  href="/auth"
                  className="sticker-btn flex w-full items-center justify-center bg-[#E04848] py-2.5 text-sm font-extrabold text-white"
                >
                  {isZh ? "登录后购买" : "Sign In to Buy"}
                </Link>
              )}
            </div>
          </div>
          );
        })}
      </div>

      {/* Trust Guarantee Strip */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sticker-panel flex items-center gap-3 p-4">
          <InfinityIcon className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <div className="text-xs">
            <div className="font-black text-[#1E1B2E]">{isZh ? "积分永久有效" : "Credits Never Expire"}</div>
            <div className="text-[#645E78]">{isZh ? "随时按需创作，无月费捆绑" : "Create anytime with zero subscriptions"}</div>
          </div>
        </div>
        <div className="sticker-panel flex items-center gap-3 p-4">
          <RefreshCw className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <div className="text-xs">
            <div className="font-black text-[#1E1B2E]">{isZh ? "失败自动全额退还" : "Auto-Refund on Failure"}</div>
            <div className="text-[#645E78]">{isZh ? "超时或生成异常秒退原账户" : "Instant wallet refund if generation fails"}</div>
          </div>
        </div>
        <div className="sticker-panel flex items-center gap-3 p-4">
          <ShieldCheck className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <div className="text-xs">
            <div className="font-black text-[#1E1B2E]">{isZh ? "Stripe 安全加密结账" : "Encrypted Stripe Checkout"}</div>
            <div className="text-[#645E78]">{isZh ? "支持国际信用卡与隐私保护" : "Trusted checkout · Photo privacy protected"}</div>
          </div>
        </div>
      </div>

      <p className="flex flex-wrap items-center justify-center gap-1.5 text-center text-xs font-semibold text-[#645E78]">
        <Mail className="h-3.5 w-3.5 shrink-0 text-[#1E1B2E]" />
        <span>
          {isZh ? "遇到支付、积分或账号问题？请联系我们：" : "Questions about billing, credits, or your account? Contact "}
        </span>
        <a
          href={`mailto:${BRAND.contactEmail}`}
          className="font-bold text-[#1E1B2E] underline decoration-[#1E1B2E]/30 underline-offset-2 transition-colors hover:text-[#E04848] hover:decoration-[#E04848]"
        >
          {BRAND.contactEmail}
        </a>
      </p>

      {/* Credit Ledger History */}
      {session?.user && ledger.length > 0 && (
        <section className="sticker-card p-6 space-y-4">
          <h2 className="text-lg font-black">{isZh ? "近期积分明细" : "Recent Credit History"}</h2>
          <div className="divide-y divide-[#1E1B2E]/10">
            {ledger.map((item) => {
              const meta = LEDGER_LABELS[item.type];
              return (
                <div key={item.id} className="flex items-center justify-between py-2.5 text-xs">
                  <div className="space-y-1">
                    <span
                      className={`inline-flex rounded-full border border-[#1E1B2E]/20 px-2.5 py-0.5 text-[11px] font-extrabold ${
                        meta ? meta.badgeClass : "bg-neutral-100 text-[#1E1B2E]"
                      }`}
                    >
                      {meta ? (isZh ? meta.zh : meta.en) : item.type}
                    </span>
                    {item.note && <div className="text-[#645E78]">{item.note}</div>}
                  </div>
                  <div className="text-right">
                    <div
                      className={`font-black text-sm tabular-nums ${
                        item.delta >= 0 ? "text-[#0F766E]" : "text-[#C93636]"
                      }`}
                    >
                      {item.delta >= 0 ? `+${item.delta}` : item.delta}
                    </div>
                    <div className="text-[11px] text-[#645E78]">
                      {new Date(item.createdAt).toLocaleString()}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
