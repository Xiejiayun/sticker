"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import {
  ADMIN_TEXT,
  formatDateTime,
  formatMoney,
  type AdminLang,
  type AdminLedgerRow,
  type AdminOrderRow,
  type PaginationInfo,
} from "./admin-i18n";

export function BillingTab({
  lang,
  refreshKey,
  onSelectUser,
}: {
  lang: AdminLang;
  refreshKey: number;
  onSelectUser: (userId: string) => void;
}) {
  const t = ADMIN_TEXT[lang];
  const [subTab, setSubTab] = useState<"orders" | "ledger">("ledger");
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [orders, setOrders] = useState<AdminOrderRow[]>([]);
  const [entries, setEntries] = useState<AdminLedgerRow[]>([]);
  const [pagination, setPagination] = useState<PaginationInfo>({
    page: 1,
    pageSize: 30,
    total: 0,
    totalPages: 1,
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        tab: subTab,
        search,
        page: String(page),
      });
      if (subTab === "orders" && status) qs.set("status", status);
      if (subTab === "ledger" && type) qs.set("type", type);

      const res = await fetch(`/api/admin/billing?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        orders?: AdminOrderRow[];
        entries?: AdminLedgerRow[];
        pagination: PaginationInfo;
      };
      if (subTab === "orders") setOrders(json.orders ?? []);
      else setEntries(json.entries ?? []);
      setPagination(json.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.messages.requestFailed);
    } finally {
      setLoading(false);
    }
  }, [page, search, status, subTab, t.messages.requestFailed, type]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshKey]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full border-2 border-[#1E1B2E] bg-white p-1">
          <button
            type="button"
            onClick={() => {
              setSubTab("ledger");
              setPage(1);
            }}
            className={`cursor-pointer rounded-full px-4 py-1 text-xs font-extrabold transition-colors ${
              subTab === "ledger"
                ? "bg-[#1E1B2E] text-white"
                : "text-[#1E1B2E] hover:bg-[#FFF3C4]"
            }`}
          >
            {t.billing.ledgerTab}
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab("orders");
              setPage(1);
            }}
            className={`cursor-pointer rounded-full px-4 py-1 text-xs font-extrabold transition-colors ${
              subTab === "orders"
                ? "bg-[#1E1B2E] text-white"
                : "text-[#1E1B2E] hover:bg-[#FFF3C4]"
            }`}
          >
            {t.billing.ordersTab}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#1E1B2E]/50" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t.billing.searchPlaceholder}
                className="w-64 rounded-xl border-2 border-[#1E1B2E] bg-white py-1.5 pl-9 pr-3 text-xs font-medium text-[#1E1B2E]"
              />
            </div>
            <button
              type="submit"
              className="cursor-pointer rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-3 py-1.5 text-xs font-extrabold text-[#1E1B2E]"
            >
              {lang === "zh" ? "搜索" : "Search"}
            </button>
          </form>

          {subTab === "orders" ? (
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border-2 border-[#1E1B2E] bg-white px-3 py-1.5 text-xs font-extrabold text-[#1E1B2E]"
            >
              <option value="">{t.billing.allStatus}</option>
              <option value="PAID">PAID</option>
              <option value="PENDING">PENDING</option>
              <option value="FAILED">FAILED</option>
            </select>
          ) : (
            <select
              value={type}
              onChange={(e) => {
                setType(e.target.value);
                setPage(1);
              }}
              className="rounded-xl border-2 border-[#1E1B2E] bg-white px-3 py-1.5 text-xs font-extrabold text-[#1E1B2E]"
            >
              <option value="">{t.billing.allTypes}</option>
              <option value="SIGNUP_BONUS">SIGNUP_BONUS</option>
              <option value="PURCHASE">PURCHASE</option>
              <option value="HOLD">HOLD</option>
              <option value="REFUND">REFUND</option>
              <option value="ADJUSTMENT">ADJUSTMENT</option>
            </select>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border-2 border-[#E04848] bg-rose-50 px-4 py-3 text-xs font-bold text-[#B91C1C]">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border-2 border-[#1E1B2E] bg-white shadow-[3px_3px_0_#1E1B2E]">
        {subTab === "orders" ? (
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b-2 border-[#1E1B2E] bg-[#FFFDF7] text-[11px] font-black uppercase text-[#1E1B2E]/70">
                <th className="px-4 py-3">{t.billing.colTime}</th>
                <th className="px-4 py-3">{t.billing.colUser}</th>
                <th className="px-4 py-3">{t.billing.colDetail}</th>
                <th className="px-4 py-3">{t.billing.colAmount}</th>
                <th className="px-4 py-3">{t.billing.colStatus}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E1B2E]/10">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                    {t.loading}
                  </td>
                </tr>
              ) : orders.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                    {t.noData}
                  </td>
                </tr>
              ) : (
                orders.map((o) => (
                  <tr key={o.id} className="hover:bg-[#FFFDF7]/80">
                    <td className="px-4 py-3 whitespace-nowrap text-[#1E1B2E]/75">
                      <div>{formatDateTime(o.createdAt, lang)}</div>
                      {o.paidAt && (
                        <div className="text-[11px] text-emerald-700">
                          Paid: {formatDateTime(o.paidAt, lang)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onSelectUser(o.userId)}
                        className="cursor-pointer font-bold text-[#1E1B2E] underline decoration-dotted hover:text-[#E04848]"
                      >
                        {o.userEmail}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-[#1E1B2E]">
                        {o.packageId} ({o.provider})
                      </div>
                      <div className="font-mono text-[11px] text-[#1E1B2E]/55">
                        {o.externalId || o.id}
                      </div>
                    </td>
                    <td className="px-4 py-3 tabular-nums">
                      <div className="font-extrabold text-[#1E1B2E]">
                        {formatMoney(o.amountCents, o.currency)}
                      </div>
                      <div className="text-[11px] text-[#1E1B2E]/65">
                        +{o.creditsGranted} cr
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-black ${
                          o.status === "PAID"
                            ? "bg-emerald-100 text-emerald-800"
                            : o.status === "FAILED"
                              ? "bg-rose-100 text-rose-800"
                              : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {o.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b-2 border-[#1E1B2E] bg-[#FFFDF7] text-[11px] font-black uppercase text-[#1E1B2E]/70">
                <th className="px-4 py-3">{t.billing.colTime}</th>
                <th className="px-4 py-3">{t.billing.colUser}</th>
                <th className="px-4 py-3">{t.billing.colType}</th>
                <th className="px-4 py-3">{t.billing.colDelta}</th>
                <th className="px-4 py-3">{t.billing.colNote}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E1B2E]/10">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                    {t.loading}
                  </td>
                </tr>
              ) : entries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                    {t.noData}
                  </td>
                </tr>
              ) : (
                entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[#FFFDF7]/80">
                    <td className="px-4 py-2.5 whitespace-nowrap text-[#1E1B2E]/75">
                      {formatDateTime(entry.createdAt, lang)}
                    </td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectUser(entry.userId)}
                        className="cursor-pointer font-bold text-[#1E1B2E] underline decoration-dotted hover:text-[#E04848]"
                      >
                        {entry.userEmail}
                      </button>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                          entry.type === "ADJUSTMENT"
                            ? "bg-purple-100 text-purple-800"
                            : entry.type === "PURCHASE"
                              ? "bg-emerald-100 text-emerald-800"
                              : entry.type === "REFUND"
                                ? "bg-sky-100 text-sky-800"
                                : entry.type === "HOLD"
                                  ? "bg-amber-100 text-amber-800"
                                  : "bg-neutral-100 text-neutral-700"
                        }`}
                      >
                        {entry.type}
                      </span>
                    </td>
                    <td
                      className={`px-4 py-2.5 font-black tabular-nums ${
                        entry.delta >= 0 ? "text-emerald-700" : "text-[#E04848]"
                      }`}
                    >
                      {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                    </td>
                    <td className="px-4 py-2.5 max-w-md">
                      <div className="text-[#1E1B2E] break-words">
                        {entry.note || "—"}
                      </div>
                      {entry.refId && (
                        <div className="font-mono text-[10px] text-[#1E1B2E]/50 break-all">
                          ref: {entry.refId}
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      <div className="flex items-center justify-between text-xs font-bold text-[#1E1B2E]/75">
        <span>
          {t.pageSummary(pagination.page, pagination.totalPages, pagination.total)}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-white px-3 py-1 font-extrabold disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            {t.prevPage}
          </button>
          <button
            type="button"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-white px-3 py-1 font-extrabold disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t.nextPage}
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
