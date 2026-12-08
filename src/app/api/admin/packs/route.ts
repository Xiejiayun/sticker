import { adminJson, requireAdminSession } from "@/lib/admin-auth";
import { listAdminPacks } from "@/lib/admin-service";
import type { GridSize, StickerPackStatus } from "@/db";

const ALLOWED_STATUSES = new Set(["PENDING", "PROCESSING", "COMPLETED", "FAILED", "STUCK"]);
const ALLOWED_GRIDS = new Set(["3x3", "4x4"]);

export async function GET(request: Request) {
  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;
  const statusRaw = params.get("status")?.trim() ?? "";
  const gridRaw = params.get("gridSize")?.trim() ?? "";
  const search = params.get("search")?.trim() ?? "";
  const page = Number(params.get("page") ?? "1");
  const pageSize = Number(params.get("pageSize") ?? "20");

  const status = ALLOWED_STATUSES.has(statusRaw)
    ? (statusRaw as StickerPackStatus | "STUCK")
    : "";
  const gridSize = ALLOWED_GRIDS.has(gridRaw) ? (gridRaw as GridSize) : "";

  try {
    const data = await listAdminPacks({ status, gridSize, search, page, pageSize });
    return adminJson(data);
  } catch (err) {
    console.error("[admin/packs] Failed to list packs:", err);
    return adminJson({ error: "Failed to load sticker packs" }, { status: 500 });
  }
}
