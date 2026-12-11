"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Search, Shield, Sparkles } from "lucide-react";
import {
  ADMIN_TEXT,
  formatDateTime,
  formatMoney,
  type AdminLang,
  type AdminUserRow,
  type PaginationInfo,
} from "./admin-i18n";

export function UsersTab({
  lang,
  refreshKey,
  onSelectUser,
}: {
  lang: AdminLang;
  refreshKey: number;
  onSelectUser: (userId: string) => void;
}) {
  const t = ADMIN_TEXT[lang];
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [pagination, setPagination] = useState<PaginationInfo>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        search,
        sort,
        page: String(page),
        pageSize: "20",
      });
      const res = await fetch(`/api/admin/users?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        users: AdminUserRow[];
        pagination: PaginationInfo;
      };
      setUsers(json.users);
      setPagination(json.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.messages.requestFailed);
    } finally {
      setLoading(false);
    }
  }, [page, search, sort, t.messages.requestFailed]);

  useEffect(() => {
    loadUsers();
  }, [loadUsers, refreshKey]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="flex flex-1 items-center gap-2 min-w-[240px]">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#1E1B2E]/50" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t.users.searchPlaceholder}
              className="w-full rounded-xl border-2 border-[#1E1B2E] bg-white py-2 pl-9 pr-3 text-sm font-medium text-[#1E1B2E] placeholder:text-[#1E1B2E]/45 focus:outline-none focus:ring-2 focus:ring-[#FB5607]"
            />
          </div>
          <button
            type="submit"
            className="cursor-pointer rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-4 py-2 text-xs font-extrabold text-[#1E1B2E] hover:bg-[#FFE891]"
          >
            {lang === "zh" ? "搜索" : "Search"}
          </button>
        </form>

        <select
          value={sort}
          onChange={(e) => {
            setSort(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border-2 border-[#1E1B2E] bg-white px-3 py-2 text-xs font-extrabold text-[#1E1B2E]"
        >
          <option value="newest">{t.users.sortNewest}</option>
          <option value="lastLogin">{t.users.sortLastLogin}</option>
          <option value="balance">{t.users.sortBalance}</option>
          <option value="packs">{t.users.sortPacks}</option>
          <option value="spent">{t.users.sortSpent}</option>
        </select>
      </div>

      {error && (
        <div className="rounded-xl border-2 border-[#E04848] bg-rose-50 px-4 py-3 text-xs font-bold text-[#B91C1C]">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border-2 border-[#1E1B2E] bg-white shadow-[3px_3px_0_#1E1B2E]">
        <table className="w-full min-w-[820px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b-2 border-[#1E1B2E] bg-[#FFFDF7] text-[11px] font-black uppercase tracking-wide text-[#1E1B2E]/70">
              <th className="px-4 py-3">{t.users.colUser}</th>
              <th className="px-4 py-3">{t.users.colLogin}</th>
              <th className="px-4 py-3">{t.users.colUsage}</th>
              <th className="px-4 py-3">{t.users.colOrders}</th>
              <th className="px-4 py-3 text-right">{t.users.colAction}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E1B2E]/10">
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                  {t.loading}
                </td>
              </tr>
            ) : users.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                  {t.noData}
                </td>
              </tr>
            ) : (
              users.map((u) => (
                <tr key={u.id} className="hover:bg-[#FFFDF7]/80">
                  <td className="px-4 py-3 align-top">
                    <div className="flex items-start gap-2.5">
                      {u.image ? (
                        <img
                          src={u.image}
                          alt=""
                          className="h-8 w-8 shrink-0 rounded-full border border-[#1E1B2E]"
                        />
                      ) : (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#1E1B2E] bg-[#FFF3C4] font-black text-[#1E1B2E]">
                          {(u.name || u.email).slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-extrabold text-[#1E1B2E] truncate max-w-[180px]">
                            {u.name || "—"}
                          </span>
                          {u.isAdmin && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-black text-[#B91C1C]">
                              <Shield className="h-2.5 w-2.5" />
                              ADMIN
                            </span>
                          )}
                          {u.isVip && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-black text-amber-800">
                              <Sparkles className="h-2.5 w-2.5" />
                              VIP
                            </span>
                          )}
                          {!u.isAllowlisted && (
                            <span className="rounded-full bg-neutral-200 px-1.5 py-0.5 text-[10px] font-bold text-neutral-700">
                              {t.users.notInAllowlist}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-[#1E1B2E]/80 break-all">
                          {u.email}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#1E1B2E]/50">
                          {formatDateTime(u.createdAt, lang)} ·{" "}
                          {u.emailVerified ? t.users.verified : t.users.unverified}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                            u.activeSessionsCount > 0
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-neutral-100 text-neutral-600"
                          }`}
                        >
                          {u.activeSessionsCount > 0
                            ? t.users.activeSess(u.activeSessionsCount)
                            : t.users.noSess}
                        </span>
                        <span className="rounded-full bg-[#FFF3C4] px-2 py-0.5 text-[10px] font-bold tabular-nums text-[#1E1B2E]">
                          {t.users.loginTimes(u.totalSessionsCount)}
                        </span>
                        {u.providers.map((p) => (
                          <span
                            key={p}
                            className="rounded-full border border-[#1E1B2E]/20 bg-[#FFFDF7] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#1E1B2E]/75"
                          >
                            {p}
                          </span>
                        ))}
                      </div>
                      <div className="text-[11px] text-[#1E1B2E]/75">
                        {t.users.lastLogin}: {formatDateTime(u.lastLoginAt, lang)}
                      </div>
                      <div
                        className="font-mono text-[11px] text-[#1E1B2E]/60"
                        title={u.lastUserAgent ?? undefined}
                      >
                        {u.lastIpAddress || "—"} · {u.lastDeviceSummary}
                      </div>
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top tabular-nums">
                    <div className="space-y-0.5">
                      <div className="font-extrabold text-[#1E1B2E]">
                        {t.users.balance}: {u.balance ?? 0} cr
                      </div>
                      <div className="text-[11px] text-[#1E1B2E]/70">
                        {t.users.spent}: {u.creditsSpent} cr
                      </div>
                      <div className="text-[11px] text-[#1E1B2E]/70">
                        {t.users.packs}: {u.packsTotal} (✓ {u.packsCompleted} / ✕{" "}
                        {u.packsFailed})
                      </div>
                      {(u.lookbookExplores > 0 || u.storeAssetGenerations > 0) && (
                        <div className="text-[10px] text-[#1E1B2E]/55">
                          {t.users.extras(u.lookbookExplores, u.storeAssetGenerations)}
                        </div>
                      )}
                      {u.lastPackAt && (
                        <div className="text-[10px] text-[#1E1B2E]/50">
                          {t.users.lastPack}: {formatDateTime(u.lastPackAt, lang)}
                        </div>
                      )}
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top tabular-nums">
                    <div className="font-extrabold text-[#1E1B2E]">
                      {formatMoney(u.paidAmountCents)}
                    </div>
                    <div className="text-[11px] text-[#1E1B2E]/60">
                      {u.paidOrdersCount} {lang === "zh" ? "笔" : "paid"}
                    </div>
                  </td>

                  <td className="px-4 py-3 align-top text-right">
                    <button
                      type="button"
                      onClick={() => onSelectUser(u.id)}
                      className="cursor-pointer rounded-full border-2 border-[#1E1B2E] bg-white px-3 py-1 text-xs font-extrabold text-[#1E1B2E] hover:bg-[#FFF3C4]"
                    >
                      {t.users.details}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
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
