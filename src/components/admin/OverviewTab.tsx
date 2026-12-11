"use client";

import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  Coins,
  CreditCard,
  Layers,
  RotateCcw,
  Settings2,
  Users,
} from "lucide-react";
import {
  ADMIN_TEXT,
  formatDateTime,
  formatMoney,
  type AdminLang,
  type AdminOverviewData,
} from "./admin-i18n";

export function OverviewTab({
  lang,
  data,
  onSelectUser,
  onFailRefundPack,
}: {
  lang: AdminLang;
  data: AdminOverviewData;
  onSelectUser: (userId: string) => void;
  onFailRefundPack: (packId: string) => Promise<void>;
}) {
  const t = ADMIN_TEXT[lang];
  const [busyPackId, setBusyPackId] = useState<string | null>(null);

  const revenueText =
    data.billing.revenueByCurrency.length > 0
      ? data.billing.revenueByCurrency
          .map((r) => formatMoney(r.amountCents, r.currency))
          .join(" · ")
      : formatMoney(0, "usd");

  const maxPacksDay = Math.max(1, ...data.dailyTrends.map((d) => d.packsTotal));
  const maxStyleCount = Math.max(1, ...data.topStyles.map((s) => s.count));
  const maxThemeCount = Math.max(1, ...data.topThemes.map((s) => s.count));

  async function handleFailRefund(packId: string) {
    setBusyPackId(packId);
    try {
      await onFailRefundPack(packId);
    } finally {
      setBusyPackId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 shadow-[3px_3px_0_#1E1B2E]">
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B2E]/70">
            <span>{t.kpi.totalUsers}</span>
            <Users className="h-4 w-4 text-[#FB5607]" />
          </div>
          <div className="mt-2 text-2xl font-black tabular-nums text-[#1E1B2E]">
            {data.users.total.toLocaleString()}
          </div>
          <div className="mt-1 text-xs font-semibold text-[#1E1B2E]/65">
            {t.kpi.new24h7d(data.users.new24h, data.users.new7d)}
          </div>
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 shadow-[3px_3px_0_#1E1B2E]">
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B2E]/70">
            <span>{t.kpi.activeUsers}</span>
            <Activity className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-black tabular-nums text-[#1E1B2E]">
            {data.users.active24h} / {data.users.active7d}
          </div>
          <div className="mt-1 text-xs font-semibold text-[#1E1B2E]/65">
            {t.kpi.activeSessions(data.sessions.active, data.sessions.logins24h, data.sessions.logins7d)}
          </div>
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 shadow-[3px_3px_0_#1E1B2E]">
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B2E]/70">
            <span>{t.kpi.totalPacks}</span>
            <Layers className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 text-2xl font-black tabular-nums text-[#1E1B2E]">
            {data.packs.total.toLocaleString()}
          </div>
          <div className="mt-1 text-xs font-semibold text-[#1E1B2E]/65">
            {t.kpi.packBreakdown(
              data.packs.completed,
              data.packs.failed,
              data.packs.stuck,
              data.packs.successRate
            )}
          </div>
          <div className="mt-0.5 text-[11px] font-medium text-[#1E1B2E]/55">
            {t.kpi.packActivity(
              data.packs.last24h,
              data.packs.last7d,
              data.users.withPacks,
              data.packs.avgPerUser
            )}
          </div>
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 shadow-[3px_3px_0_#1E1B2E]">
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B2E]/70">
            <span>{t.kpi.creditsConsumed}</span>
            <Coins className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-2 text-2xl font-black tabular-nums text-[#1E1B2E]">
            {data.credits.netConsumed.toLocaleString()}
          </div>
          <div className="mt-1 text-xs font-semibold text-[#1E1B2E]/65">
            {t.kpi.creditsSub(
              data.credits.totalBalance,
              data.credits.lookbookExplores,
              data.credits.storeAssetGenerations
            )}
          </div>
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 shadow-[3px_3px_0_#1E1B2E]">
          <div className="flex items-center justify-between text-xs font-bold text-[#1E1B2E]/70">
            <span>{t.kpi.paidOrders}</span>
            <CreditCard className="h-4 w-4 text-[#E04848]" />
          </div>
          <div className="mt-2 text-2xl font-black tabular-nums text-[#1E1B2E]">
            {data.billing.paidOrders}{" "}
            <span className="text-sm font-extrabold text-emerald-700">
              {revenueText}
            </span>
          </div>
          <div className="mt-1 text-xs font-semibold text-[#1E1B2E]/65">
            {t.kpi.ordersSub(data.billing.pendingOrders, data.billing.failedOrders)}
          </div>
        </div>
      </div>

      {/* Stuck Packs Alert */}
      {data.stuckPacks.length > 0 && (
        <div className="rounded-2xl border-2 border-[#E04848] bg-rose-50 p-4">
          <div className="flex items-center gap-2 text-sm font-extrabold text-[#B91C1C]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              {t.overview.stuckAlertTitle} ({data.stuckPacks.length})
            </span>
          </div>
          <p className="mt-1 text-xs font-medium text-[#7F1D1D]">
            {t.overview.stuckAlertHint}
          </p>
          <div className="mt-3 space-y-2">
            {data.stuckPacks.map((pack) => (
              <div
                key={pack.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 font-extrabold text-amber-800">
                      {pack.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectUser(pack.userId)}
                      className="cursor-pointer font-bold text-[#1E1B2E] underline decoration-dotted hover:text-[#E04848]"
                    >
                      {pack.userEmail}
                    </button>
                    <span className="text-[#1E1B2E]/60">
                      {pack.gridSize} · {pack.styleId} · {pack.creditsCost} cr
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-[#1E1B2E]/55">
                    {pack.id} · {formatDateTime(pack.updatedAt, lang)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyPackId === pack.id}
                  onClick={() => handleFailRefund(pack.id)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1 text-xs font-extrabold text-[#1E1B2E] hover:bg-[#FFE891] disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t.packs.failAndRefund}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 14-day Trend Bar Chart */}
      <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-5 shadow-[3px_3px_0_#1E1B2E]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-black text-[#1E1B2E]">
              {t.overview.dailyTrends}
            </h2>
            <p className="mt-0.5 text-[11px] font-medium text-[#1E1B2E]/60">
              {t.overview.trendLegend}
            </p>
          </div>
          <div className="text-xs font-semibold text-[#1E1B2E]/65">
            {t.overview.gridSplit}: 3x3 ({data.packs.grid3x3}) · 4x4 ({data.packs.grid4x4})
          </div>
        </div>

        <div className="mt-4 grid grid-cols-7 gap-2 sm:grid-cols-14">
          {data.dailyTrends.map((d) => {
            const heightPct = Math.max(6, Math.round((d.packsTotal / maxPacksDay) * 100));
            return (
              <div
                key={d.day}
                title={`${d.day}\nPacks: ${d.packsTotal} (${d.packsCompleted} ok / ${d.packsFailed} failed)\nNew users: ${d.newUsers}\nLogins: ${d.logins} (${d.activeUsers} users)\nNet credits: ${d.creditsNetSpent}`}
                className="flex flex-col items-center gap-1"
              >
                <span className="text-[11px] font-extrabold tabular-nums text-[#1E1B2E]">
                  {d.packsTotal}
                </span>
                <div className="flex h-24 w-full items-end justify-center rounded-lg bg-[#FFFDF7] p-1 border border-[#1E1B2E]/15">
                  <div
                    className="w-full rounded-sm bg-[#1E1B2E] transition-all"
                    style={{ height: `${d.packsTotal === 0 ? 4 : heightPct}%` }}
                  />
                </div>
                <span className="text-[10px] font-semibold text-[#1E1B2E]/60">
                  {d.day.slice(5)}
                </span>
                <span className="text-[10px] font-bold tabular-nums text-emerald-700">
                  +{d.newUsers}u · {d.logins}in
                </span>
                <span className="text-[10px] font-bold tabular-nums text-amber-700">
                  {d.creditsNetSpent}c
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Recent Logins + Top Creators */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-5 shadow-[3px_3px_0_#1E1B2E]">
          <h3 className="text-sm font-black text-[#1E1B2E]">{t.overview.recentLogins}</h3>
          {data.recentLogins.length === 0 ? (
            <p className="mt-3 text-xs text-[#1E1B2E]/60">{t.noData}</p>
          ) : (
            <div className="mt-3 divide-y divide-[#1E1B2E]/10 text-xs">
              {data.recentLogins.map((item) => (
                <div key={item.sessionId} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onSelectUser(item.userId)}
                        className="cursor-pointer truncate font-extrabold text-[#1E1B2E] underline decoration-dotted hover:text-[#E04848]"
                      >
                        {item.userEmail}
                      </button>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-black ${
                          item.isActive
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-neutral-200 text-neutral-600"
                        }`}
                      >
                        {item.isActive ? t.drawer.active : t.drawer.expired}
                      </span>
                    </div>
                    <div
                      className="mt-0.5 font-mono text-[11px] text-[#1E1B2E]/60"
                      title={item.userAgent ?? undefined}
                    >
                      {item.ipAddress || "—"} · {item.deviceSummary}
                    </div>
                  </div>
                  <div className="shrink-0 text-right text-[11px] font-semibold text-[#1E1B2E]/70 tabular-nums">
                    {formatDateTime(item.createdAt, lang)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-5 shadow-[3px_3px_0_#1E1B2E]">
          <h3 className="text-sm font-black text-[#1E1B2E]">{t.overview.topCreators}</h3>
          {data.topCreators.length === 0 ? (
            <p className="mt-3 text-xs text-[#1E1B2E]/60">{t.noData}</p>
          ) : (
            <div className="mt-3 divide-y divide-[#1E1B2E]/10 text-xs">
              {data.topCreators.map((creator, idx) => (
                <div key={creator.userId} className="flex items-start justify-between gap-3 py-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#1E1B2E] bg-[#FFF3C4] text-[10px] font-black tabular-nums">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectUser(creator.userId)}
                        className="cursor-pointer truncate font-extrabold text-[#1E1B2E] underline decoration-dotted hover:text-[#E04848]"
                      >
                        {creator.userEmail}
                      </button>
                      <div className="mt-0.5 text-[11px] text-[#1E1B2E]/60">
                        {t.overview.creatorLogins(creator.loginCount)} · {t.users.balance}:{" "}
                        {creator.balance ?? 0} cr
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <div className="font-extrabold text-[#1E1B2E]">
                      {t.overview.creatorPacks(
                        creator.packsTotal,
                        creator.packsCompleted,
                        creator.packsFailed
                      )}
                    </div>
                    <div className="text-[10px] text-[#1E1B2E]/55">
                      {formatDateTime(creator.lastPackAt, lang)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top Styles + Top Themes + Runtime Config */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-5 shadow-[3px_3px_0_#1E1B2E]">
          <h3 className="text-sm font-black text-[#1E1B2E]">{t.overview.topStyles}</h3>
          {data.topStyles.length === 0 ? (
            <p className="mt-3 text-xs text-[#1E1B2E]/60">{t.noData}</p>
          ) : (
            <div className="mt-3 space-y-2">
              {data.topStyles.map((item) => (
                <div key={item.styleId} className="space-y-1">
                  <div className="flex justify-between text-xs font-bold text-[#1E1B2E]">
                    <span className="truncate">{item.styleId}</span>
                    <span className="tabular-nums">{item.count}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#FFF3C4]">
                    <div
                      className="h-full rounded-full bg-[#E04848]"
                      style={{
                        width: `${Math.max(8, Math.round((item.count / maxStyleCount) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-5 shadow-[3px_3px_0_#1E1B2E]">
          <h3 className="text-sm font-black text-[#1E1B2E]">{t.overview.topThemes}</h3>
          {data.topThemes.length === 0 ? (
            <p className="mt-3 text-xs text-[#1E1B2E]/60">{t.noData}</p>
          ) : (
            <div className="mt-3 space-y-2">
              {data.topThemes.map((item) => (
                <div key={item.themeId} className="space-y-1">
                  <div className="flex justify-between text-xs font-bold text-[#1E1B2E]">
                    <span className="truncate">{item.themeId}</span>
                    <span className="tabular-nums">{item.count}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-indigo-100">
                    <div
                      className="h-full rounded-full bg-indigo-600"
                      style={{
                        width: `${Math.max(8, Math.round((item.count / maxThemeCount) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-5 shadow-[3px_3px_0_#1E1B2E]">
          <div className="flex items-center gap-2">
            <Settings2 className="h-4 w-4 text-[#1E1B2E]" />
            <h3 className="text-sm font-black text-[#1E1B2E]">
              {t.overview.runtimeConfig}
            </h3>
          </div>
          <dl className="mt-3 space-y-2 text-xs">
            <div className="flex justify-between gap-2 border-b border-[#1E1B2E]/10 pb-1.5">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.adminAccount}</dt>
              <dd className="font-mono font-extrabold text-[#1E1B2E]">
                {data.runtimeConfig.adminEmail} ({data.runtimeConfig.adminCount})
              </dd>
            </div>
            <div className="flex justify-between gap-2 border-b border-[#1E1B2E]/10 pb-1.5">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.billingPage}</dt>
              <dd className="font-extrabold text-[#1E1B2E]">
                {data.runtimeConfig.billingPageEnabled
                  ? t.overview.billingPageOn
                  : t.overview.billingPageOff}
              </dd>
            </div>
            <div className="flex justify-between gap-2 border-b border-[#1E1B2E]/10 pb-1.5">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.allowlist}</dt>
              <dd className="font-extrabold text-[#1E1B2E]">
                {data.runtimeConfig.allowlistEnabled
                  ? t.overview.allowlistOn(data.runtimeConfig.allowlistCount ?? 0)
                  : t.overview.allowlistOff}
              </dd>
            </div>
            {data.runtimeConfig.allowlistEnabled &&
              data.runtimeConfig.allowlistEmails.length > 0 && (
                <div className="rounded-lg bg-[#FFFDF7] p-2 font-mono text-[11px] text-[#1E1B2E]/80 break-all border border-[#1E1B2E]/10">
                  {data.runtimeConfig.allowlistEmails.join(", ")}
                </div>
              )}
            <div className="flex justify-between gap-2 border-b border-[#1E1B2E]/10 pb-1.5">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.vipRule}</dt>
              <dd className="font-extrabold tabular-nums text-[#1E1B2E]">
                {data.runtimeConfig.vipSignupBonus} cr ({data.runtimeConfig.vipEmailsCount})
              </dd>
            </div>
            <div className="flex justify-between gap-2 border-b border-[#1E1B2E]/10 pb-1.5">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.defaultBonus}</dt>
              <dd className="font-extrabold tabular-nums text-[#1E1B2E]">
                {data.runtimeConfig.defaultSignupBonus} cr
              </dd>
            </div>
            <div className="flex justify-between gap-2 border-b border-[#1E1B2E]/10 pb-1.5">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.packPricing}</dt>
              <dd className="font-extrabold tabular-nums text-[#1E1B2E]">
                3x3: {data.runtimeConfig.gridCosts["3x3"]} · 4x4:{" "}
                {data.runtimeConfig.gridCosts["4x4"]} · Look:{" "}
                {data.runtimeConfig.lookExploreCost}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="font-bold text-[#1E1B2E]/70">{t.overview.r2Status}</dt>
              <dd
                className={`font-extrabold ${
                  data.runtimeConfig.r2Configured ? "text-emerald-700" : "text-amber-700"
                }`}
              >
                {data.runtimeConfig.r2Configured
                  ? t.overview.r2Ready
                  : t.overview.r2NotReady}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  );
}
