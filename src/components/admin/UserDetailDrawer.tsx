"use client";

import { useEffect, useRef, useState } from "react";
import {
  Coins,
  LogOut,
  RotateCcw,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { createReceiptBalanceUpdater, isCreditBalance } from "@/lib/credits-client";
import {
  ADMIN_TEXT,
  formatDateTime,
  formatMoney,
  type AdminLang,
  type AdminNotice,
  type AdminUserDetailData,
} from "./admin-i18n";

interface UserDetailDrawerProps {
  lang: AdminLang;
  userId: string;
  notice?: AdminNotice;
  adminEmail: string;
  onClose: () => void;
  onDataChanged: () => void;
  onNotify: (msg: string, tone?: "success" | "error") => void;
  onFailRefundPack: (packId: string) => Promise<void>;
  onDeletePack: (packId: string) => Promise<void>;
}

export function UserDetailDrawer(props: UserDetailDrawerProps) {
  // Remount before rendering a new account so even unsaved edits and retry IDs stay with their owner.
  return <AccountDrawer key={props.userId} {...props} />;
}

function AccountDrawer({
  lang,
  userId,
  notice,
  adminEmail,
  onClose,
  onDataChanged,
  onNotify: notify,
  onFailRefundPack,
  onDeletePack,
}: UserDetailDrawerProps) {
  const t = ADMIN_TEXT[lang];
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetailData | null>(null);

  const [mode, setMode] = useState<"delta" | "set">("delta");
  const [amountInput, setAmountInput] = useState("");
  const [reason, setReason] = useState("");
  const [submittingAdjust, setSubmittingAdjust] = useState(false);
  const adjustmentInFlight = useRef(false);
  const pendingAdjustment = useRef<{ key: string; requestId: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [refreshKey, setRefreshKey] = useState(0);
  const active = useRef(false);

  function refreshDetail() {
    setLoading(true);
    setRefreshKey(key => key + 1);
  }

  function onNotify(message: string, tone: "success" | "error") {
    if (active.current) notify(message, tone);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    active.current = true;
    setError(null);
    async function loadDetail() {
      try {
        const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
          cache: "no-store", signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as AdminUserDetailData;
        if (json?.user?.id !== userId || !isCreditBalance(json.pendingSignupBonus)) {
          throw new Error(t.messages.requestFailed);
        }
        if (!signal.aborted) setDetail(json);
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : t.messages.requestFailed);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void loadDetail();
    return () => {
      active.current = false;
      controller.abort();
    };
  }, [refreshKey, t.messages.requestFailed, userId]);

  const currentBalance = detail?.wallet?.balance ?? 0;
  const adjustmentBalance = currentBalance + (detail?.pendingSignupBonus ?? 0);
  const parsedAmount =
    amountInput.trim() !== "" && /^-?\d+$/.test(amountInput.trim())
      ? Number(amountInput.trim())
      : null;
  const previewNewBalance =
    parsedAmount === null
      ? null
      : mode === "set"
        ? parsedAmount
        : adjustmentBalance + parsedAmount;
  const canAdjust =
    !submittingAdjust && previewNewBalance !== null && previewNewBalance >= 0 &&
    (mode !== "delta" || parsedAmount !== 0) && Boolean(reason.trim());

  async function handleAdjustSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (adjustmentInFlight.current || !canAdjust || parsedAmount === null) return;
    adjustmentInFlight.current = true;
    setSubmittingAdjust(true);
    try {
      const adjustment = { mode, amount: parsedAmount, reason: reason.trim() };
      const key = JSON.stringify([userId, adjustment]);
      // A lost response can follow a committed debit. Keep its ID until the
      // server acknowledges it or the operator submits a different adjustment.
      if (pendingAdjustment.current?.key !== key) {
        pendingAdjustment.current = { key, requestId: crypto.randomUUID() };
      }
      const applyBalance = createReceiptBalanceUpdater(userId);
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(userId)}/credits`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...adjustment, expectedBalance: adjustmentBalance, requestId: pendingAdjustment.current.requestId,
          }),
        }
      );
      const json = (await res.json()) as {
        ok?: boolean;
        changed?: boolean;
        oldBalance?: number;
        newBalance?: number;
        delta?: number;
        code?: string;
        error?: string;
      };
      if (!res.ok) {
        if (res.status === 409 && json?.code === "BALANCE_CHANGED") {
          // Refresh both the posted balance and any pending bonus. Keep the form and request ID.
          onNotify(t.messages.adjustBalanceChanged, "error");
          refreshDetail();
          return;
        }
        const message = typeof json?.error === "string" && json.error ? json.error : t.messages.requestFailed;
        onNotify(res.status >= 500 ? t.messages.adjustUnconfirmed : message, "error");
        return;
      }
      // Replays can report a later wallet balance, but must not apply a second delta.
      if (
        json?.ok !== true ||
        !isCreditBalance(json.oldBalance) || !isCreditBalance(json.newBalance) ||
        json.delta !== json.newBalance - json.oldBalance ||
        json.changed !== (json.delta !== 0) ||
        (json.changed && (json.oldBalance !== adjustmentBalance || json.newBalance !== previewNewBalance))
      ) {
        onNotify(t.messages.adjustUnconfirmed, "error");
        return;
      }
      pendingAdjustment.current = null;
      if (json.changed) {
        onNotify(t.messages.adjustSuccess(json.oldBalance, json.newBalance), "success");
      } else {
        onNotify(t.messages.adjustNoChange(json.newBalance), "success");
      }
      if (detail && detail.user.email.toLowerCase() === adminEmail.toLowerCase()) {
        applyBalance(json.newBalance);
      }
      setAmountInput("");
      setReason("");
      refreshDetail();
      onDataChanged();
    } catch {
      onNotify(t.messages.adjustUnconfirmed, "error");
    } finally {
      adjustmentInFlight.current = false;
      setSubmittingAdjust(false);
    }
  }

  async function handleRevokeSession(sessionId?: string) {
    const confirmMsg = sessionId
      ? t.drawer.confirmRevokeOne
      : t.drawer.confirmRevokeAll;
    if (!window.confirm(confirmMsg)) return;

    setBusyAction(sessionId ?? "revoke-all");
    try {
      const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(userId)}/sessions${qs}`,
        { method: "DELETE" }
      );
      const json = (await res.json()) as {
        ok?: boolean;
        revokedCount?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        onNotify(json.error || t.messages.requestFailed, "error");
        return;
      }
      onNotify(t.messages.revokeSuccess(json.revokedCount ?? 0), "success");
      refreshDetail();
      onDataChanged();
    } catch {
      onNotify(t.messages.requestFailed, "error");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-2xl flex-col border-l-2 border-[#1E1B2E] bg-[#FFFDF7] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b-2 border-[#1E1B2E] bg-white px-5 py-4">
          <h2 className="text-base font-black text-[#1E1B2E]">{t.drawer.title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.drawer.close}
            className="cursor-pointer rounded-full border-2 border-[#1E1B2E] bg-white p-1.5 hover:bg-[#FFF3C4]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {notice && (
          <div
            role={notice.tone === "error" ? "alert" : "status"}
            className={`max-h-[30dvh] shrink-0 overflow-y-auto border-b-2 px-5 py-3 text-sm font-bold [overflow-wrap:anywhere] ${
              notice.tone === "error"
                ? "border-rose-600 bg-rose-50 text-rose-800"
                : "border-emerald-700 bg-emerald-50 text-emerald-900"
            }`}
          >
            {notice.message}
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {loading ? (
            <div className="py-16 text-center text-sm font-bold text-[#1E1B2E]/60">
              {t.loading}
            </div>
          ) : error || !detail ? (
            <div className="rounded-xl border-2 border-[#E04848] bg-rose-50 p-4 text-xs font-bold text-[#B91C1C]">
              {error || t.messages.requestFailed}
            </div>
          ) : (
            <>
              {/* Profile Summary */}
              <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    {detail.user.image ? (
                      <img
                        src={detail.user.image}
                        alt=""
                        className="h-11 w-11 rounded-full border-2 border-[#1E1B2E]"
                      />
                    ) : (
                      <div className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] text-base font-black">
                        {(detail.user.name || detail.user.email).slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-black text-[#1E1B2E]">
                          {detail.user.name}
                        </span>
                        {detail.user.isAdmin && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-black text-[#B91C1C]">
                            <Shield className="h-2.5 w-2.5" />
                            ADMIN
                          </span>
                        )}
                        {detail.user.isVip && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-black text-amber-800">
                            VIP
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-xs text-[#1E1B2E]/80">
                        {detail.user.email}
                      </div>
                    </div>
                  </div>
                  <div className="rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1.5 text-right">
                    <div className="text-[10px] font-bold text-[#1E1B2E]/70">
                      {t.drawer.creditBalance}
                    </div>
                    <div className="text-lg font-black tabular-nums text-[#1E1B2E]">
                      {currentBalance.toLocaleString()} cr
                    </div>
                  </div>
                </div>

                <dl className="mt-3 grid grid-cols-1 gap-2 border-t border-[#1E1B2E]/10 pt-3 text-xs sm:grid-cols-3">
                  <div>
                    <dt className="font-bold text-[#1E1B2E]/60">{t.drawer.userId}</dt>
                    <dd className="mt-0.5 font-mono text-[11px] break-all">
                      {detail.user.id}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#1E1B2E]/60">
                      {t.drawer.registeredAt}
                    </dt>
                    <dd className="mt-0.5 font-semibold">
                      {formatDateTime(detail.user.createdAt, lang)}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#1E1B2E]/60">
                      {t.drawer.providers}
                    </dt>
                    <dd className="mt-0.5 font-semibold uppercase">
                      {detail.accounts.map((a) => a.providerId).join(", ") || "—"}
                    </dd>
                  </div>
                </dl>
              </div>

              {/* Adjust Credits Form */}
              <form
                onSubmit={handleAdjustSubmit}
                className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 space-y-3"
              >
                <div className="flex items-center gap-2 text-xs font-black text-[#1E1B2E]">
                  <Coins className="h-4 w-4 text-[#FB5607]" />
                  <span>{t.drawer.adjustCreditsTitle}</span>
                </div>
                {detail.pendingSignupBonus > 0 && (
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
                    {t.drawer.pendingSignupBonus(detail.pendingSignupBonus, adjustmentBalance)}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setMode("delta")}
                    disabled={submittingAdjust}
                    className={`cursor-pointer rounded-full border-2 px-3 py-1 text-xs font-extrabold ${
                      mode === "delta"
                        ? "border-[#1E1B2E] bg-[#1E1B2E] text-white"
                        : "border-[#1E1B2E]/30 bg-white text-[#1E1B2E]"
                    }`}
                  >
                    {t.drawer.modeDelta}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode("set")}
                    disabled={submittingAdjust}
                    className={`cursor-pointer rounded-full border-2 px-3 py-1 text-xs font-extrabold ${
                      mode === "set"
                        ? "border-[#1E1B2E] bg-[#1E1B2E] text-white"
                        : "border-[#1E1B2E]/30 bg-white text-[#1E1B2E]"
                    }`}
                  >
                    {t.drawer.modeSet}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="number"
                    step={1}
                    disabled={submittingAdjust}
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    placeholder={t.drawer.amountPlaceholder}
                    className="rounded-xl border-2 border-[#1E1B2E] bg-[#FFFDF7] px-3 py-2 text-xs font-bold text-[#1E1B2E]"
                    required
                  />
                  <input
                    type="text"
                    value={reason}
                    disabled={submittingAdjust}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={t.drawer.reasonPlaceholder}
                    maxLength={300}
                    className="rounded-xl border-2 border-[#1E1B2E] bg-[#FFFDF7] px-3 py-2 text-xs font-medium text-[#1E1B2E]"
                    required
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`text-xs font-bold tabular-nums ${
                      previewNewBalance !== null && previewNewBalance < 0
                        ? "text-[#B91C1C]"
                        : "text-[#1E1B2E]/70"
                    }`}
                  >
                    {previewNewBalance !== null
                      ? t.drawer.previewBalance(adjustmentBalance, previewNewBalance)
                      : " "}
                  </span>
                  <button
                    type="submit"
                    disabled={!canAdjust}
                    className="cursor-pointer rounded-full border-2 border-[#1E1B2E] bg-[#E04848] px-4 py-1.5 text-xs font-extrabold text-white hover:bg-[#c83c3c] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t.drawer.submitAdjust}
                  </button>
                </div>
              </form>

              {/* Sessions */}
              <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-black text-[#1E1B2E]">
                    {t.drawer.sessionsTitle} ({detail.sessions.length})
                  </h3>
                  {detail.sessions.length > 0 && (
                    <button
                      type="button"
                      disabled={busyAction === "revoke-all"}
                      onClick={() => handleRevokeSession()}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#E04848] bg-rose-50 px-3 py-1 text-[11px] font-extrabold text-[#B91C1C] hover:bg-rose-100 disabled:opacity-50"
                    >
                      <LogOut className="h-3 w-3" />
                      {t.drawer.revokeAll}
                    </button>
                  )}
                </div>

                {detail.sessions.length === 0 ? (
                  <p className="text-xs text-[#1E1B2E]/60">{t.noData}</p>
                ) : (
                  <div className="space-y-2">
                    {detail.sessions.map((s) => {
                      const isCurrent = s.id === detail.currentAdminSessionId;
                      return (
                        <div
                          key={s.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E1B2E]/15 bg-[#FFFDF7] p-3 text-xs"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                                  s.isActive
                                    ? "bg-emerald-100 text-emerald-800"
                                    : "bg-neutral-200 text-neutral-600"
                                }`}
                              >
                                {s.isActive ? t.drawer.active : t.drawer.expired}
                              </span>
                              {isCurrent && (
                                <span className="rounded-full bg-[#FFF3C4] px-2 py-0.5 text-[10px] font-black text-[#1E1B2E]">
                                  {t.drawer.currentSession}
                                </span>
                              )}
                              <span className="font-mono font-bold text-[#1E1B2E]">
                                {t.drawer.ip}: {s.ipAddress || "—"}
                              </span>
                            </div>
                            <div
                              className="text-[11px] text-[#1E1B2E]/75"
                              title={s.userAgent ?? undefined}
                            >
                              {t.drawer.device}: {s.deviceSummary}
                            </div>
                            <div className="text-[10px] text-[#1E1B2E]/55">
                              {t.drawer.created}: {formatDateTime(s.createdAt, lang)} ·{" "}
                              {t.drawer.expires}: {formatDateTime(s.expiresAt, lang)}
                            </div>
                          </div>

                          {!isCurrent && (
                            <button
                              type="button"
                              disabled={busyAction === s.id}
                              onClick={() => handleRevokeSession(s.id)}
                              className="cursor-pointer rounded-full border border-[#1E1B2E] bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-rose-50 hover:text-[#B91C1C] disabled:opacity-50"
                            >
                              {t.drawer.revokeOne}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recent Packs */}
              <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 space-y-2.5">
                <h3 className="text-xs font-black text-[#1E1B2E]">
                  {t.drawer.packsTitle} ({detail.packs.length})
                </h3>
                {detail.packs.length === 0 ? (
                  <p className="text-xs text-[#1E1B2E]/60">{t.noData}</p>
                ) : (
                  <div className="space-y-2">
                    {detail.packs.map((p) => {
                      const isActive =
                        p.status === "PENDING" || p.status === "PROCESSING";
                      return (
                        <div
                          key={p.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E1B2E]/15 bg-[#FFFDF7] p-2.5 text-xs"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {p.masterImageUrl ? (
                              <img
                                src={p.masterImageUrl}
                                alt=""
                                className="h-10 w-10 shrink-0 rounded-lg border border-[#1E1B2E] object-cover"
                              />
                            ) : (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-dashed border-[#1E1B2E]/30 text-[10px] font-bold text-[#1E1B2E]/40">
                                {p.gridSize}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-bold">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-black ${
                                    p.status === "COMPLETED"
                                      ? "bg-emerald-100 text-emerald-800"
                                      : p.status === "FAILED"
                                        ? "bg-rose-100 text-rose-800"
                                        : "bg-amber-100 text-amber-800"
                                  }`}
                                >
                                  {p.status}
                                </span>
                                <span className="truncate">
                                  {p.gridSize} · {p.styleId}
                                </span>
                                <span className="tabular-nums text-[#1E1B2E]/65">
                                  ({p.creditsCost}c)
                                </span>
                              </div>
                              <div className="text-[10px] text-[#1E1B2E]/55">
                                {formatDateTime(p.createdAt, lang)}
                              </div>
                              {p.errorMessage && (
                                <div className="truncate text-[10px] font-semibold text-[#B91C1C]">
                                  {p.errorMessage}
                                </div>
                              )}
                            </div>
                          </div>

                          <div>
                            {isActive ? (
                              <button
                                type="button"
                                onClick={async () => {
                                  await onFailRefundPack(p.id);
                                  refreshDetail();
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#1E1B2E] bg-[#FFF3C4] px-2.5 py-1 text-[11px] font-extrabold"
                              >
                                <RotateCcw className="h-3 w-3" />
                                {t.packs.failAndRefund}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!window.confirm(t.packs.confirmDelete)) return;
                                  await onDeletePack(p.id);
                                  refreshDetail();
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#E04848] bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-[#B91C1C]"
                              >
                                <Trash2 className="h-3 w-3" />
                                {t.packs.deletePack}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recent Ledger */}
              <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 space-y-2.5">
                <h3 className="text-xs font-black text-[#1E1B2E]">
                  {t.drawer.ledgerTitle} ({detail.ledger.length})
                </h3>
                {detail.ledger.length === 0 ? (
                  <p className="text-xs text-[#1E1B2E]/60">{t.noData}</p>
                ) : (
                  <div className="divide-y divide-[#1E1B2E]/10 text-xs">
                    {detail.ledger.map((l) => (
                      <div key={l.id} className="flex items-start justify-between gap-3 py-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-black text-[#1E1B2E]">
                              {l.type}
                            </span>
                            <span className="text-[10px] text-[#1E1B2E]/55">
                              {formatDateTime(l.createdAt, lang)}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#1E1B2E]/80 break-words">
                            {l.note || "—"}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 font-black tabular-nums ${
                            l.delta >= 0 ? "text-emerald-700" : "text-[#E04848]"
                          }`}
                        >
                          {l.delta > 0 ? `+${l.delta}` : l.delta}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent Orders */}
              {detail.orders.length > 0 && (
                <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white p-4 space-y-2">
                  <h3 className="text-xs font-black text-[#1E1B2E]">
                    {t.drawer.ordersTitle} ({detail.orders.length})
                  </h3>
                  <div className="divide-y divide-[#1E1B2E]/10 text-xs">
                    {detail.orders.map((o) => (
                      <div key={o.id} className="flex items-center justify-between gap-2 py-2">
                        <div>
                          <div className="font-bold">
                            {o.packageId} · {o.status}
                          </div>
                          <div className="text-[10px] text-[#1E1B2E]/55">
                            {formatDateTime(o.createdAt, lang)}
                          </div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="font-extrabold">
                            {formatMoney(o.amountCents, o.currency)}
                          </div>
                          <div className="text-[10px] text-[#1E1B2E]/60">
                            +{o.creditsGranted} cr
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
