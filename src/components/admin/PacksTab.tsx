"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Eye,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  ADMIN_TEXT,
  formatDateTime,
  type AdminLang,
  type AdminPackRow,
  type PaginationInfo,
} from "./admin-i18n";

export function PacksTab({
  lang,
  refreshKey,
  onSelectUser,
  onFailRefundPack,
  onDeletePack,
}: {
  lang: AdminLang;
  refreshKey: number;
  onSelectUser: (userId: string) => void;
  onFailRefundPack: (packId: string, reason?: string) => Promise<void>;
  onDeletePack: (packId: string) => Promise<void>;
}) {
  const t = ADMIN_TEXT[lang];
  const [status, setStatus] = useState("");
  const [gridSize, setGridSize] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [packs, setPacks] = useState<AdminPackRow[]>([]);
  const [pagination, setPagination] = useState<PaginationInfo>({
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inspectedPack, setInspectedPack] = useState<AdminPackRow | null>(null);

  const loadPacks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: "20",
      });
      if (status) qs.set("status", status);
      if (gridSize) qs.set("gridSize", gridSize);
      if (search) qs.set("search", search);

      const res = await fetch(`/api/admin/packs?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        packs: AdminPackRow[];
        pagination: PaginationInfo;
      };
      setPacks(json.packs);
      setPagination(json.pagination);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.messages.requestFailed);
    } finally {
      setLoading(false);
    }
  }, [gridSize, page, search, status, t.messages.requestFailed]);

  useEffect(() => {
    loadPacks();
  }, [loadPacks, refreshKey]);

  function handleSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  }

  async function handleFailRefund(pack: AdminPackRow) {
    const reason = window.prompt(t.packs.confirmFailTitle, "");
    if (reason === null) return;
    setBusyId(pack.id);
    try {
      await onFailRefundPack(pack.id, reason.trim() || undefined);
      await loadPacks();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(pack: AdminPackRow) {
    if (!window.confirm(t.packs.confirmDelete)) return;
    setBusyId(pack.id);
    try {
      await onDeletePack(pack.id);
      if (inspectedPack?.id === pack.id) setInspectedPack(null);
      await loadPacks();
    } finally {
      setBusyId(null);
    }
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
              placeholder={t.packs.searchPlaceholder}
              className="w-full rounded-xl border-2 border-[#1E1B2E] bg-white py-2 pl-9 pr-3 text-xs font-medium text-[#1E1B2E]"
            />
          </div>
          <button
            type="submit"
            className="cursor-pointer rounded-xl border-2 border-[#1E1B2E] bg-[#FFF3C4] px-4 py-2 text-xs font-extrabold text-[#1E1B2E]"
          >
            {lang === "zh" ? "搜索" : "Search"}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border-2 border-[#1E1B2E] bg-white px-3 py-2 text-xs font-extrabold text-[#1E1B2E]"
          >
            <option value="">{t.packs.allStatus}</option>
            <option value="STUCK">{t.packs.stuckOnly}</option>
            <option value="PENDING">PENDING</option>
            <option value="PROCESSING">PROCESSING</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="FAILED">FAILED</option>
          </select>

          <select
            value={gridSize}
            onChange={(e) => {
              setGridSize(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border-2 border-[#1E1B2E] bg-white px-3 py-2 text-xs font-extrabold text-[#1E1B2E]"
          >
            <option value="">{t.packs.allGrids}</option>
            <option value="3x3">3x3</option>
            <option value="4x4">4x4</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border-2 border-[#E04848] bg-rose-50 px-4 py-3 text-xs font-bold text-[#B91C1C]">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border-2 border-[#1E1B2E] bg-white shadow-[3px_3px_0_#1E1B2E]">
        <table className="w-full min-w-[860px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b-2 border-[#1E1B2E] bg-[#FFFDF7] text-[11px] font-black uppercase text-[#1E1B2E]/70">
              <th className="px-4 py-3">{t.packs.colPack}</th>
              <th className="px-4 py-3">{t.packs.colUser}</th>
              <th className="px-4 py-3">{t.packs.colStatus}</th>
              <th className="px-4 py-3">{t.packs.colCost}</th>
              <th className="px-4 py-3">{t.packs.colTime}</th>
              <th className="px-4 py-3 text-right">{t.packs.colActions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E1B2E]/10">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                  {t.loading}
                </td>
              </tr>
            ) : packs.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-10 text-center font-bold text-[#1E1B2E]/60">
                  {t.noData}
                </td>
              </tr>
            ) : (
              packs.map((pack) => {
                const isActive =
                  pack.status === "PENDING" || pack.status === "PROCESSING";
                return (
                  <tr key={pack.id} className="hover:bg-[#FFFDF7]/80">
                    <td className="px-4 py-3 align-top">
                      <div className="flex items-start gap-3">
                        {pack.masterImageUrl ? (
                          <button
                            type="button"
                            onClick={() => setInspectedPack(pack)}
                            className="h-12 w-12 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 border-[#1E1B2E] bg-[#FFFDF7]"
                          >
                            <img
                              src={pack.masterImageUrl}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          </button>
                        ) : (
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-[#1E1B2E]/30 bg-[#FFFDF7] text-[10px] font-bold text-[#1E1B2E]/40">
                            {pack.gridSize}
                          </div>
                        )}
                        <div className="min-w-0 max-w-xs space-y-0.5">
                          <div className="font-extrabold text-[#1E1B2E]">
                            {pack.gridSize} · {pack.styleId} · {pack.themeId}
                          </div>
                          {pack.userPrompt && (
                            <div className="truncate text-[11px] text-[#1E1B2E]/70">
                              {pack.userPrompt}
                            </div>
                          )}
                          {pack.errorMessage && (
                            <div className="truncate text-[11px] font-semibold text-[#B91C1C]">
                              {pack.errorMessage}
                            </div>
                          )}
                          <div className="font-mono text-[10px] text-[#1E1B2E]/45">
                            {pack.id}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top">
                      <button
                        type="button"
                        onClick={() => onSelectUser(pack.userId)}
                        className="cursor-pointer font-bold text-[#1E1B2E] underline decoration-dotted hover:text-[#E04848]"
                      >
                        {pack.userEmail}
                      </button>
                      <div className="text-[11px] text-[#1E1B2E]/60">
                        {pack.userName}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top">
                      <div className="flex flex-wrap items-center gap-1">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-black ${
                            pack.status === "COMPLETED"
                              ? "bg-emerald-100 text-emerald-800"
                              : pack.status === "FAILED"
                                ? "bg-rose-100 text-rose-800"
                                : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {pack.status}
                        </span>
                        {pack.isStuck && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-[#E04848] px-2 py-0.5 text-[10px] font-black text-white">
                            <AlertTriangle className="h-2.5 w-2.5" />
                            {t.packs.stuckBadge}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top font-extrabold tabular-nums text-[#1E1B2E]">
                      {pack.creditsCost} cr
                    </td>

                    <td className="px-4 py-3 align-top whitespace-nowrap text-[11px] text-[#1E1B2E]/70">
                      <div>{formatDateTime(pack.createdAt, lang)}</div>
                      <div className="text-[10px] text-[#1E1B2E]/50">
                        upd: {formatDateTime(pack.updatedAt, lang)}
                      </div>
                    </td>

                    <td className="px-4 py-3 align-top text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setInspectedPack(pack)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#1E1B2E] bg-white px-2.5 py-1 text-[11px] font-bold hover:bg-[#FFF3C4]"
                        >
                          <Eye className="h-3 w-3" />
                          {t.packs.inspect}
                        </button>
                        {isActive ? (
                          <button
                            type="button"
                            disabled={busyId === pack.id}
                            onClick={() => handleFailRefund(pack)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-full border-2 border-[#1E1B2E] bg-[#FFF3C4] px-2.5 py-1 text-[11px] font-extrabold text-[#1E1B2E] hover:bg-[#FFE891] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            {t.packs.failAndRefund}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyId === pack.id}
                            onClick={() => handleDelete(pack)}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#E04848] bg-rose-50 px-2.5 py-1 text-[11px] font-extrabold text-[#B91C1C] hover:bg-rose-100 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            {t.packs.deletePack}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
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

      {/* Pack Detail Modal */}
      {inspectedPack && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setInspectedPack(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border-2 border-[#1E1B2E] bg-[#FFFDF7] p-5 shadow-[6px_6px_0_#1E1B2E]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b-2 border-[#1E1B2E]/15 pb-3">
              <div>
                <h3 className="text-base font-black text-[#1E1B2E]">
                  {inspectedPack.gridSize} · {inspectedPack.styleId} ·{" "}
                  {inspectedPack.themeId}
                </h3>
                <p className="font-mono text-xs text-[#1E1B2E]/65">
                  {inspectedPack.id} · {inspectedPack.userEmail}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedPack(null)}
                className="cursor-pointer rounded-full border-2 border-[#1E1B2E] bg-white p-1.5 hover:bg-[#FFF3C4]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-xs">
              {inspectedPack.masterImageUrl && (
                <div className="overflow-hidden rounded-xl border-2 border-[#1E1B2E] bg-white">
                  <img
                    src={inspectedPack.masterImageUrl}
                    alt=""
                    className="mx-auto max-h-96 object-contain"
                  />
                </div>
              )}

              {inspectedPack.errorMessage && (
                <div className="rounded-xl border-2 border-[#E04848] bg-rose-50 p-3">
                  <div className="font-black text-[#B91C1C]">
                    {t.packs.errorLabel}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap font-mono text-[#7F1D1D]">
                    {inspectedPack.errorMessage}
                  </p>
                </div>
              )}

              {inspectedPack.userPrompt && (
                <div className="rounded-xl border border-[#1E1B2E]/20 bg-white p-3">
                  <div className="font-black text-[#1E1B2E]">
                    {t.packs.promptLabel}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-[#1E1B2E]/80">
                    {inspectedPack.userPrompt}
                  </p>
                </div>
              )}

              {inspectedPack.finalPrompt && (
                <div className="rounded-xl border border-[#1E1B2E]/20 bg-white p-3">
                  <div className="font-black text-[#1E1B2E]">
                    {t.packs.finalPromptLabel}
                  </div>
                  <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] text-[#1E1B2E]/75">
                    {inspectedPack.finalPrompt}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
