"use client";
import { useCopy } from "@/i18n/useCopy";
import { errorCopy } from "@/i18n/errors";


import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { NavigationLink as Link } from "@/components/NavigationLink";
import { useLocale } from "next-intl";
import { Coins, Loader2, CheckCircle2, AlertCircle, Sparkles, ShieldCheck, RefreshCw, Infinity as InfinityIcon, Mail } from "lucide-react";
import { BRAND } from "@/config/brand";
import { DEFAULT_CREDIT_PACKAGES, formatCreditPackageSummary } from "@/config/pricing";
import { getStylePresetById } from "@/config/styles";
import { useSession } from "@/lib/auth-client";
import { UUID_RE } from "@/lib/pack-request-id";
import {
  createCreditsSnapshotUpdater,
  getCachedCreditsBalance,
  getCachedStudioCosts,
  getWalletSessionIssue,
  isCreditCost,
  markWalletAccountChanged,
  type CreditSnapshot,
  subscribeCreditsBalance,
} from "@/lib/credits-client";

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

interface CreditsResponse extends CreditSnapshot {
  ledger?: unknown;
  order?: OrderStatusPayload;
}

type CheckoutConfirmState = "idle" | "confirming" | "delayed" | "failed" | "unverified" | { credited: number };

function orderConfirmation(order: OrderStatusPayload | undefined, orderId: string): CheckoutConfirmState {
  if (order?.id !== orderId || !isCreditCost(order.creditsGranted)) return "unverified";
  if (order.status === "PAID" && order.credited === true) return { credited: order.creditsGranted };
  if (order.status === "FAILED" && order.credited === false) return "failed";
  if (order.status === "PENDING" && order.credited === false) return "confirming";
  return "unverified";
}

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

function isLedgerEntry(value: unknown): value is LedgerEntry {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<LedgerEntry>;
  return typeof item.id === "string" && item.id.trim().length > 0 &&
    typeof item.type === "string" && Object.hasOwn(LEDGER_LABELS, item.type) &&
    typeof item.delta === "number" && Number.isInteger(item.delta) &&
    item.delta >= -2_147_483_648 && item.delta <= 2_147_483_647 &&
    (item.note === null || typeof item.note === "string") &&
    typeof item.createdAt === "string" && Number.isFinite(Date.parse(item.createdAt));
}

function readLedger(value: unknown) {
  const entries: LedgerEntry[] = [];
  if (!Array.isArray(value)) return { entries, incomplete: true };
  const seen = new Set<string>();
  let incomplete = false;
  for (const item of value) {
    if (!isLedgerEntry(item) || seen.has(item.id)) {
      incomplete = true;
      continue;
    }
    seen.add(item.id);
    // Zero-value adjustments mark redeemed lookbook rebates without changing the balance.
    if (item.type !== "ADJUSTMENT" || item.delta !== 0) entries.push(item);
  }
  return { entries, incomplete };
}

interface PricingClientProps {
  checkoutStatus?: string;
  checkoutOrderId?: string;
  cost3x3?: number;
  cost4x4?: number;
}

function checkoutError(packageId: string, message: string) {
  // A focused link may shift when the card grows. Only keep it in view if it was visible.
  const focused = document.activeElement;
  const rect = focused && focused !== document.body ? focused.getBoundingClientRect() : null;
  const reveal = !rect || (rect.bottom > 0 && rect.top < window.innerHeight);
  return { packageId, message, reveal };
}

function revealCheckoutError(actions: HTMLDivElement | null) {
  const button = actions?.querySelector("button");
  if (!actions || !button) return;
  // Disabling the button can drop focus to the body. Respect a buyer who moved on.
  const focused = document.activeElement;
  if (focused && focused !== document.body && focused !== button) {
    focused.scrollIntoView({ block: "nearest", inline: "nearest" });
    return;
  }
  // A newly inserted alert can enter the viewport even when the button is behind the header.
  const { left, top, width, height } = button.getBoundingClientRect();
  if (!button.contains(document.elementFromPoint(left + width / 2, top + height / 2))) return;
  button.focus({ preventScroll: true });
  actions.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function PricingClient(props: PricingClientProps) {
  const { data: session } = useSession();
  const userId = session?.user?.id ?? null;
  const sessionIssue = useSyncExternalStore(subscribeCreditsBalance, () => getWalletSessionIssue(userId), () => null);
  const copy = useCopy();
  useLayoutEffect(() => {
    // The footer can keep the old scroll offset after the wallet disappears.
    if (sessionIssue && document.activeElement === document.body) window.scrollTo({ top: 0, behavior: "instant" });
  }, [sessionIssue]);
  if (sessionIssue) {
    const signedOut = sessionIssue === "signed-out";
    const actionClass = "sticker-btn inline-flex min-h-11 max-w-full cursor-pointer items-center justify-center bg-[#FFF3C4] px-[min(1.5rem,5vw)] py-2 text-sm font-extrabold";
    return (
      <div className="mx-auto max-w-xl space-y-4 px-[min(1rem,5vw)] py-[min(3rem,8vh)] text-center wrap-anywhere">
        <p role="alert" className="text-balance text-base font-bold text-[#1E1B2E]">
          {signedOut
            ? copy("Please sign in to continue.")
            : copy("Your account has changed. Reload the page to continue.")}
        </p>
        {signedOut ? (
          <Link href="/auth" className={actionClass}>{copy("Sign In")}</Link>
        ) : (
          <button type="button" className={actionClass} onClick={() => window.location.reload()}>
            {copy("Reload page")}
          </button>
        )}
      </div>
    );
  }
  // Clear the previous receipt and history before the next buyer's first render.
  const key = JSON.stringify([userId, props.checkoutStatus, props.checkoutOrderId]);
  return <AccountPricing key={key} {...props} userId={userId} />;
}

function AccountPricing({
  userId,
  checkoutStatus,
  checkoutOrderId,
  cost3x3 = 10,
  cost4x4 = 15,
}: PricingClientProps & { userId: string | null }) {
  const copy = useCopy();
  const locale = useLocale();
  const numbers = new Intl.NumberFormat(locale);
  const currency = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", currencyDisplay: "code" });
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });

  function ledgerNote(item: LedgerEntry) {
    const note = item.note;
    if (!note || item.type === "ADJUSTMENT") return note;
    if (note === "Welcome signup bonus credits") return copy("Signup Bonus");
    if (note === "Sticker pack generation hold") return copy("Pack Generation");
    const purchase = note.match(/^Stripe credit pack purchase \(([^)]+)\)$/);
    if (purchase) {
      const pack = DEFAULT_CREDIT_PACKAGES.find(value => value.id === purchase[1]);
      return `${copy("Purchase")} · ${pack ? copy(pack.nameEn) : purchase[1]}`;
    }
    const generation = note.match(/^Generate (3x3|4x4) sticker pack \(([^)]+)\)(?: \(lookbook rebate -(\d+)\))?$/);
    if (generation) {
      const style = getStylePresetById(generation[2]);
      const baseLabel = `${copy("Pack Generation")} · ${generation[1]} · ${style ? copy(style.nameEn) : generation[2]}`;
      return generation[3] ? `${baseLabel} (-${generation[3]})` : baseLabel;
    }
    if (note.startsWith("Character lookbook ")) return copy("Pack Generation");
    const refund = note.match(/^Auto refund for failed (?:pack|character look) ([\w-]+)$/);
    if (refund) return <>{copy("Auto Refund")} · <bdi dir="ltr">{refund[1]}</bdi></>;
    if (/^Generate store (cover|icon|banner|reward_guide|reward_thanks) \([\w-]+\) for pack [\w-]+$/.test(note)) return copy("Store assets");
    if (/^Auto refund for failed store (cover|icon|banner|reward_guide|reward_thanks) generation$/.test(note)) return `${copy("Auto Refund")} · ${copy("Store assets")}`;
    // Historical or manually authored notes retain their original wording.
    return note;
  }

  const balance = useSyncExternalStore(subscribeCreditsBalance, () => getCachedCreditsBalance(userId), () => null);
  const [ledger, setLedger] = useState(() => readLedger([]));
  const costs = useSyncExternalStore(subscribeCreditsBalance, () => getCachedStudioCosts(userId), () => null);
  const [gridCost3x3, setGridCost3x3] = useState(cost3x3);
  const [gridCost4x4, setGridCost4x4] = useState(cost4x4);
  const activeCost3x3 = costs?.cost3x3 ?? gridCost3x3;
  const activeCost4x4 = costs?.cost4x4 ?? gridCost4x4;
  const id = checkoutOrderId?.trim().toLowerCase();
  const orderId = checkoutStatus === "success" && id && UUID_RE.test(id) ? id : null;
  const [confirmState, setConfirmState] = useState<CheckoutConfirmState>(
    checkoutStatus === "success" ? (userId && orderId ? "confirming" : "unverified") : "idle"
  );
  const [confirmAttempt, setConfirmAttempt] = useState(0);
  const [buyingId, setBuyingId] = useState<string | null>(null);
  const [error, setError] = useState<ReturnType<typeof checkoutError> | null>(null);
  const errorId = useId();
  const checkout = useRef<AbortController | null>(null);

  useLayoutEffect(() => () => checkout.current?.abort(), []);

  useEffect(() => {
    setGridCost3x3(cost3x3);
    setGridCost4x4(cost4x4);
  }, [cost3x3, cost4x4]);

  useEffect(() => {
    if (!userId) return;

    const controller = new AbortController();
    const { signal } = controller;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const endpoint = orderId ? `/api/credits?orderId=${orderId}` : "/api/credits";

    let polls = 0;
    const MAX_POLLS = 15;

    const loadCredits = async () => {
      const publish = createCreditsSnapshotUpdater(userId);
      try {
        const request = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
        const res = await fetch(endpoint, { signal: request, cache: "no-store" });
        request.throwIfAborted();
        if (res.status === 401) return markWalletAccountChanged(userId, "signed-out");
        if (!res.ok) throw new Error(`Wallet request failed (${res.status})`);
        const data = (await res.json()) as CreditsResponse;
        request.throwIfAborted();

        if (publish(data) !== null) {
          // Partial responses can quote a grid without all three Studio costs.
          if (isCreditCost(data.gridCosts?.["3x3"])) setGridCost3x3(data.gridCosts["3x3"]);
          if (isCreditCost(data.gridCosts?.["4x4"])) setGridCost4x4(data.gridCosts["4x4"]);
        }
        if (data.userId !== undefined && data.userId !== userId) return;
        setLedger(readLedger(data.ledger));

        if (orderId) {
          const result = orderConfirmation(data.order, orderId);
          if (result !== "confirming") {
            setConfirmState(result);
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
        if (signal.aborted) return;
        setLedger(previous => ({ ...previous, incomplete: true }));
        // Only a matching pending order can tell us that credits haven't posted.
        if (orderId) setConfirmState("unverified");
      }
    };

    loadCredits();
    return () => {
      controller.abort();
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [userId, orderId, confirmAttempt]);

  async function handleBuy(packageId: string) {
    if (checkout.current) return;
    setError(null);
    if (!userId) {
      setError(checkoutError(packageId, copy("Please sign in before purchasing credits")));
      return;
    }

    const controller = new AbortController();
    checkout.current = controller;
    setBuyingId(packageId);
    const connectionError = copy("Could not connect to checkout. Please try again.");
    function finish(message: string | null) {
      if (controller.signal.aborted) return;
      controller.abort();
      checkout.current = null;
      setBuyingId(null);
      setError(message ? checkoutError(packageId, message) : null);
    }

    window.addEventListener("pagehide", () => finish(null), { signal: controller.signal });
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageId, locale, expectedUserId: userId }),
      });

      signal.throwIfAborted();
      if (res.status === 401) {
        markWalletAccountChanged(userId, "signed-out");
        return finish(null);
      }
      const data = (await res.json().catch(() => ({}))) as {
        checkoutUrl?: string;
        code?: string;
        error?: string;
      };

      signal.throwIfAborted();
      if (res.status === 409 && data?.code === "ACCOUNT_CHANGED") {
        markWalletAccountChanged(userId);
        return finish(null);
      }
      if (!res.ok || !data.checkoutUrl) {
        return finish(errorCopy(copy, data.error, "Failed to start checkout"));
      }

      // The buyer can still click while the payment page is loading. If navigation
      // is canceled, pagehide may never fire, so give the redirect its own deadline.
      const options = { signal: controller.signal };
      AbortSignal.timeout(30_000).addEventListener("abort", () => finish(connectionError), options);
      window.addEventListener("pageshow", event => {
        if (event.persisted) finish(null);
      }, options);
      window.location.href = data.checkoutUrl;
    } catch {
      finish(connectionError);
    }
  }

  const recheck = userId && orderId && (
    <button
      type="button"
      onClick={() => {
        setConfirmState("confirming");
        setConfirmAttempt((n) => n + 1);
      }}
      className="sticker-btn max-w-full bg-white px-3.5 py-1.5 text-xs font-extrabold text-[#1E1B2E] cursor-pointer"
    >
      {copy("Recheck")}
    </button>
  );

  return (
    <div className="@container mx-auto max-w-5xl space-y-10 px-[min(1rem,5vw)] py-12 wrap-anywhere sm:px-6">
      {/* Checkout feedback banners (verified against owner's settled order & ledger) */}
      {checkoutStatus === "success" && confirmState === "confirming" && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-[min(1.25rem,4vw)] py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#FB5607]" />
          <span>
            {copy("Confirming your payment and verifying credit settlement...")}
          </span>
        </div>
      )}

      {typeof confirmState === "object" && (
        <div
          role="status"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#2EC4B6] bg-[#E8FAF8] px-[min(1.25rem,4vw)] py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <CheckCircle2 className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <span>
            {copy("Payment confirmed! {value0} credits have been added to your wallet.", { value0: numbers.format(confirmState.credited) })}
          </span>
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "delayed" && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[#FB5607] bg-[#FFF4EE] px-[min(1.25rem,4vw)] py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <span className="flex items-center gap-2.5">
            <AlertCircle className="h-5 w-5 shrink-0 text-[#FB5607]" />
            <span>
              {copy("Payment settlement is still processing and credits have not posted yet. Recheck in a moment or check the ledger below.")}
            </span>
          </span>
          {recheck}
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "failed" && (
        <div
          role="alert"
          className="flex items-center gap-2.5 rounded-2xl border-2 border-[#EE5253] bg-[#FFF0F0] px-[min(1.25rem,4vw)] py-3.5 text-sm font-extrabold text-[#EE5253]"
        >
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>
            {copy("This order did not settle. Contact support if you were charged.")}
          </span>
        </div>
      )}

      {checkoutStatus === "success" && confirmState === "unverified" && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2.5 rounded-2xl border-2 border-[#1E1B2E]/30 bg-[#FFFDF7] px-[min(1.25rem,4vw)] py-3.5 text-sm font-extrabold text-[#1E1B2E]"
        >
          <ShieldCheck className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <span className="min-w-0 flex-1 basis-52">
            {copy("If you completed checkout, your credits will appear in your balance and ledger once confirmed.")}
          </span>
          {recheck}
        </div>
      )}

      {checkoutStatus === "canceled" && (
        <div className="flex items-center gap-2.5 rounded-2xl border-2 border-[#FB5607] bg-[#FFF4EE] px-[min(1.25rem,4vw)] py-3.5 text-sm font-extrabold text-[#1E1B2E]">
          <AlertCircle className="h-5 w-5 shrink-0 text-[#FB5607]" />
          <span>{copy("Checkout was canceled.")}</span>
        </div>
      )}

      <div className="text-center space-y-2">
        <h1 className="text-3xl sm:text-4xl font-black">
          {copy("One-Time Credit Packs · Never Expire")}
        </h1>
        <p className="text-sm sm:text-base font-medium text-[#645E78]">
          {copy("3×3 packs cost {value0} credits, 4×4 packs cost {value1} credits. Auto-refund on failure.", { value0: numbers.format(activeCost3x3), value1: numbers.format(activeCost4x4) })}
        </p>

        {userId && balance !== null && (
          <div className="pt-2">
            <span className="inline-flex max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-[min(1.25rem,4vw)] py-1.5 text-sm font-black @max-[10rem]:text-xs @min-[22rem]:rounded-full">
              <Coins className="h-4 w-4 shrink-0 text-[#FB5607]" />
              <span>
                {copy("Current Balance: {value0} Credits", { value0: numbers.format(balance) })}
              </span>
            </span>
          </div>
        )}
      </div>

      {/* Package Cards */}
      <div className="grid grid-cols-1 gap-6 @min-[42rem]:grid-cols-3">
        {DEFAULT_CREDIT_PACKAGES.map((pkg) => {
          const failed = error?.packageId === pkg.id;
          const summary = formatCreditPackageSummary(pkg, activeCost3x3, activeCost4x4);
          const discountBadge =
            summary.savingsPercent > 0
              ? copy("~{value0} / pack · Save {value1}", { value0: currency.format(Number(summary.perPack3x3Usd)), value1: percent.format(summary.savingsPercent / 100) })
              : copy("~{value0} / 3×3 pack", { value0: currency.format(Number(summary.perPack3x3Usd)) });

          return (
          <div
            key={pkg.id}
            className={`sticker-card grid gap-6 @min-[42rem]:row-span-2 @min-[42rem]:grid-rows-subgrid px-[min(1rem,4vw)] py-5 @min-[54rem]:p-6 ${
              pkg.popular ? "bg-[#FFF3C4]" : "bg-white"
            }`}
          >
            <div className="@container space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xl font-black @max-[11rem]:text-base">
                  {copy(pkg.nameEn)}
                </h2>
                {pkg.popular && (
                  <span className="rounded-full border-2 border-[#1E1B2E] bg-[#E04848] px-2.5 py-0.5 text-xs font-extrabold text-white">
                    {copy("Popular")}
                  </span>
                )}
              </div>
              <p className="text-xs font-medium text-[#645E78]">
                {copy("{value0}× (3×3) or {value1}× (4×4) HD sticker packs. Never expires.", { value0: numbers.format(summary.packs3x3), value1: numbers.format(summary.packs4x4) })}
              </p>
              <span className="inline-block max-w-full rounded-xl bg-[#E8FAF8] px-2.5 py-0.5 text-[0.6875rem] font-extrabold text-[#0F766E]">
                {discountBadge}
              </span>
            </div>

            <div className="@container space-y-4">
              <div className="flex flex-col gap-1">
                <span className="text-3xl font-black tabular-nums @min-[16rem]:text-4xl">
                  {/* Allow a line break between the USD code and the localized amount. */}
                  <bdi>{currency.format(pkg.priceCents / 100).replace("\u00a0", " ")}</bdi>
                </span>
                <span className="text-xs font-bold text-[#645E78]">
                  {numbers.format(pkg.credits)} {copy("credits")}
                </span>
              </div>

              {userId ? (
                <div ref={failed && error.reveal ? revealCheckoutError : undefined} className="scroll-mt-20 scroll-mb-2 space-y-2">
                  <button
                    type="button"
                    onClick={() => handleBuy(pkg.id)}
                    disabled={buyingId !== null}
                    aria-describedby={failed ? errorId : undefined}
                    className="sticker-btn flex w-full items-center justify-center gap-[6px] bg-[#1E1B2E] px-[6px] py-2.5 text-sm font-extrabold text-white cursor-pointer disabled:opacity-60"
                  >
                    {buyingId === pkg.id ? (
                      <>
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span>{copy("Redirecting to Stripe...")}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4 shrink-0" />
                        <span>{copy("Buy Now")}</span>
                      </>
                    )}
                  </button>
                  {failed && (
                    <p id={errorId} role="alert" className="rounded-xl border-2 border-[#EE5253] bg-[#FFF0F0] p-2 text-xs font-bold text-[#991B1B]">
                      {error.message}
                    </p>
                  )}
                </div>
              ) : (
                <Link
                  href="/auth"
                  className="sticker-btn flex w-full items-center justify-center bg-[#E04848] px-[6px] py-2.5 text-center text-sm font-extrabold text-white"
                >
                  {copy("Sign In to Buy")}
                </Link>
              )}
            </div>
          </div>
          );
        })}
      </div>

      {/* Trust Guarantee Strip */}
      <div className="grid grid-cols-1 gap-4 @min-[42rem]:grid-cols-3">
        <div className="sticker-panel flex items-center gap-3 p-[min(1rem,4vw)]">
          <InfinityIcon className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <div className="text-xs">
            <div className="font-black text-[#1E1B2E]">{copy("Credits Never Expire")}</div>
            <div className="text-[#645E78]">{copy("Create anytime with zero subscriptions")}</div>
          </div>
        </div>
        <div className="sticker-panel flex items-center gap-3 p-[min(1rem,4vw)]">
          <RefreshCw className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <div className="text-xs">
            <div className="font-black text-[#1E1B2E]">{copy("Auto-Refund on Failure")}</div>
            <div className="text-[#645E78]">{copy("Instant wallet refund if generation fails")}</div>
          </div>
        </div>
        <div className="sticker-panel flex items-center gap-3 p-[min(1rem,4vw)]">
          <ShieldCheck className="h-5 w-5 shrink-0 text-[#0F766E]" />
          <div className="text-xs">
            <div className="font-black text-[#1E1B2E]">{copy("Encrypted Stripe Checkout")}</div>
            <div className="text-[#645E78]">{copy("Trusted checkout · Photo privacy protected")}</div>
          </div>
        </div>
      </div>

      <p className="flex flex-wrap items-center justify-center gap-1.5 text-center text-xs font-semibold text-[#645E78]">
        <Mail className="h-3.5 w-3.5 shrink-0 text-[#1E1B2E]" />
        <span>
          {copy("Questions about billing, credits, or your account? Contact ")}
        </span>
        <a
          href={`mailto:${BRAND.contactEmail}`}
          className="scroll-mb-2 font-bold text-[#1E1B2E] underline decoration-[#1E1B2E]/30 underline-offset-2 transition-colors hover:text-[#E04848] hover:decoration-[#E04848]"
        >
          {BRAND.contactEmail}
        </a>
      </p>

      {/* Credit Ledger History */}
      {userId && ledger.incomplete && (
        <p aria-live="polite" className="rounded-xl border-2 border-[#FB5607] bg-[#FFF4EE] p-3 text-sm font-bold text-[#1E1B2E]">
          {copy("Your credit history could not be loaded in full. Refresh the page to try again.")}
        </p>
      )}
      {userId && ledger.entries.length > 0 && (
        <section className="sticker-card space-y-4 p-[min(1.5rem,4vw)]">
          <h2 className="text-lg font-black">{copy("Recent Credit History")}</h2>
          <div className="divide-y divide-[#1E1B2E]/10">
            {ledger.entries.map((item) => {
              const meta = LEDGER_LABELS[item.type];
              return (
                <div key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-xs">
                  <div className="min-w-0 flex-1 basis-48 space-y-1">
                    <span
                      className={`inline-flex max-w-full rounded-xl border border-[#1E1B2E]/20 px-2.5 py-0.5 text-[0.6875rem] font-extrabold ${meta.badgeClass}`}
                    >
                      {copy(meta.en)}
                    </span>
                    {item.note && <div className="text-[#645E78]" dir="auto">{ledgerNote(item)}</div>}
                  </div>
                  <div className="ms-auto max-w-full text-end">
                    <div
                      className={`font-black text-sm tabular-nums @max-[10rem]:text-xs ${
                        item.delta >= 0 ? "text-[#0F766E]" : "text-[#C93636]"
                      }`}
                    >
                      <bdi>{new Intl.NumberFormat(locale, { signDisplay: "exceptZero" }).format(item.delta)}</bdi>
                    </div>
                    <div className="text-[0.6875rem] text-[#645E78]">
                      {new Date(item.createdAt).toLocaleString(locale)}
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
