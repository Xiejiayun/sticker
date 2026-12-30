"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  CreditCard,
  Layers,
  RefreshCw,
  Shield,
  Users,
} from "lucide-react";
import { isCreditBalance } from "@/lib/credits-client";
import {
  ADMIN_TEXT,
  resolveAdminLang,
  type AdminNotice,
  type AdminOverviewData,
} from "./admin-i18n";
import { OverviewTab } from "./OverviewTab";
import { UsersTab } from "./UsersTab";
import { PacksTab } from "./PacksTab";
import { BillingTab } from "./BillingTab";
import { UserDetailDrawer } from "./UserDetailDrawer";

type TabId = "overview" | "users" | "packs" | "billing";

export function AdminDashboard({
  locale,
  adminEmail,
}: {
  locale: string;
  adminEmail: string;
  currentSessionId: string | null;
}) {
  const lang = resolveAdminLang(locale);
  const t = ADMIN_TEXT[lang];

  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [refreshKey, setRefreshKey] = useState(0);
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<{ userId: string; notice?: AdminNotice } | null>(null);
  const [toast, setToast] = useState<AdminNotice | null>(null);
  const selectedUserId = drawer?.userId;

  function openUser(userId: string) {
    setToast(null);
    setDrawer({ userId });
  }

  const notify = useCallback(
    (message: string, tone: AdminNotice["tone"] = "success") => {
      if (!selectedUserId) {
        setToast({ message, tone });
        return;
      }
      // A drawer action can finish after the operator has moved to another user.
      setDrawer(current => current?.userId === selectedUserId
        ? { ...current, notice: { message, tone } }
        : current);
    },
    [selectedUserId]
  );

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      const res = await fetch("/api/admin/overview", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { overview: AdminOverviewData };
      setOverview(json.overview);
    } catch (err) {
      setOverviewError(
        err instanceof Error ? err.message : t.messages.requestFailed
      );
    } finally {
      setOverviewLoading(false);
    }
  }, [t.messages.requestFailed]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview, refreshKey]);

  const triggerRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  const handleFailRefundPack = useCallback(
    async (packId: string, reason?: string) => {
      try {
        const res = await fetch(
          `/api/admin/packs/${encodeURIComponent(packId)}/fail-and-refund`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(reason ? { reason } : {}),
          }
        );
        const json = (await res.json()) as {
          ok?: boolean;
          packId?: string;
          refunded?: boolean;
          balance?: number;
          error?: string;
        };
        if (res.status === 409) {
          notify(t.messages.refundConflict, "error");
        } else if (res.ok && json?.ok === true && json.packId === packId &&
          json.refunded === true && isCreditBalance(json.balance)) {
          notify(t.messages.failRefundSuccess(json.balance));
        } else if (res.status >= 400 && res.status < 500 && typeof json?.error === "string") {
          notify(json.error, "error");
        } else {
          notify(t.messages.refundUnconfirmed, "error");
        }
      } catch {
        notify(t.messages.refundUnconfirmed, "error");
      }
      triggerRefresh();
    },
    [notify, t.messages, triggerRefresh]
  );

  const handleDeletePack = useCallback(
    async (packId: string) => {
      try {
        const res = await fetch(`/api/admin/packs/${encodeURIComponent(packId)}`, {
          method: "DELETE",
        });
        const json = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !json.ok) {
          notify(json.error || t.messages.requestFailed, "error");
          return;
        }
        notify(t.messages.deleteSuccess, "success");
        triggerRefresh();
      } catch {
        notify(t.messages.requestFailed, "error");
      }
    },
    [notify, t.messages, triggerRefresh]
  );

  const tabs: Array<{ id: TabId; label: string; icon: typeof BarChart3; badge?: number }> = [
    { id: "overview", label: t.tabs.overview, icon: BarChart3 },
    { id: "users", label: t.tabs.users, icon: Users, badge: overview?.users.total },
    {
      id: "packs",
      label: t.tabs.packs,
      icon: Layers,
      badge: overview?.packs.stuck && overview.packs.stuck > 0 ? overview.packs.stuck : undefined,
    },
    { id: "billing", label: t.tabs.billing, icon: CreditCard },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-[#1E1B2E] pb-5">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1 text-xs font-black text-[#1E1B2E]">
            <Shield className="h-3.5 w-3.5 text-[#E04848]" />
            <span>
              {t.signedInAs}: {adminEmail}
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-black tracking-tight text-[#1E1B2E] sm:text-3xl">
            {t.title}
          </h1>
          <p className="mt-1 text-sm font-medium text-[#1E1B2E]/70">
            {t.subtitle}
          </p>
        </div>

        <button
          type="button"
          onClick={triggerRefresh}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border-2 border-[#1E1B2E] bg-white px-4 py-2 text-xs font-extrabold text-[#1E1B2E] shadow-[2px_2px_0_#1E1B2E] hover:bg-[#FFF3C4]"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${overviewLoading ? "animate-spin" : ""}`}
          />
          {t.refresh}
        </button>
      </div>

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className={`mt-4 rounded-xl border-2 px-4 py-3 text-xs font-extrabold ${
            toast.tone === "error"
              ? "border-[#E04848] bg-rose-50 text-[#B91C1C]"
              : "border-emerald-700 bg-emerald-50 text-emerald-900"
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="mt-6 flex flex-wrap gap-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isCurrent = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border-2 border-[#1E1B2E] px-4 py-2 text-xs font-extrabold transition-colors ${
                isCurrent
                  ? "bg-[#1E1B2E] text-white"
                  : "bg-white text-[#1E1B2E] hover:bg-[#FFF3C4]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-black tabular-nums ${
                    tab.id === "packs"
                      ? "bg-[#E04848] text-white"
                      : isCurrent
                        ? "bg-white/20 text-white"
                        : "bg-[#FFF3C4] text-[#1E1B2E]"
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div className="mt-6">
        {activeTab === "overview" && (
          <>
            {overviewError && (
              <div className="rounded-xl border-2 border-[#E04848] bg-rose-50 px-4 py-3 text-xs font-bold text-[#B91C1C]">
                {overviewError}
              </div>
            )}
            {overviewLoading && !overview ? (
              <div className="rounded-2xl border-2 border-[#1E1B2E] bg-white py-16 text-center text-sm font-bold text-[#1E1B2E]/60">
                {t.loading}
              </div>
            ) : (
              overview && (
                <OverviewTab
                  lang={lang}
                  data={overview}
                  onSelectUser={openUser}
                  onFailRefundPack={(packId) => handleFailRefundPack(packId)}
                />
              )
            )}
          </>
        )}

        {activeTab === "users" && (
          <UsersTab
            lang={lang}
            refreshKey={refreshKey}
            onSelectUser={openUser}
          />
        )}

        {activeTab === "packs" && (
          <PacksTab
            lang={lang}
            refreshKey={refreshKey}
            onSelectUser={openUser}
            onFailRefundPack={handleFailRefundPack}
            onDeletePack={handleDeletePack}
          />
        )}

        {activeTab === "billing" && (
          <BillingTab
            lang={lang}
            refreshKey={refreshKey}
            onSelectUser={openUser}
          />
        )}
      </div>

      {/* User Detail Drawer */}
      {drawer && (
        <UserDetailDrawer
          lang={lang}
          userId={drawer.userId}
          notice={drawer.notice}
          adminEmail={adminEmail}
          onClose={() => setDrawer(null)}
          onDataChanged={triggerRefresh}
          onNotify={notify}
          onFailRefundPack={(packId) => handleFailRefundPack(packId)}
          onDeletePack={handleDeletePack}
        />
      )}
    </div>
  );
}
