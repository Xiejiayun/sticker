import { adminJson, requireAdminSession } from "@/lib/admin-auth";
import { listAdminLedger, listAdminOrders } from "@/lib/admin-service";
import type { CreditLedgerType, PaymentOrderStatus } from "@/db";

const ALLOWED_ORDER_STATUSES = new Set(["PENDING", "PAID", "FAILED"]);
const ALLOWED_LEDGER_TYPES = new Set([
  "SIGNUP_BONUS",
  "PURCHASE",
  "HOLD",
  "REFUND",
  "ADJUSTMENT",
]);

export async function GET(request: Request) {
  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;
  const tab = params.get("tab") === "ledger" ? "ledger" : "orders";
  const search = params.get("search")?.trim() ?? "";
  const page = Number(params.get("page") ?? "1");
  const pageSize = Number(params.get("pageSize") ?? (tab === "ledger" ? "30" : "20"));

  try {
    if (tab === "ledger") {
      const typeRaw = params.get("type")?.trim() ?? "";
      const type = ALLOWED_LEDGER_TYPES.has(typeRaw)
        ? (typeRaw as CreditLedgerType)
        : "";
      const data = await listAdminLedger({ type, search, page, pageSize });
      return adminJson({ tab, ...data });
    }

    const statusRaw = params.get("status")?.trim() ?? "";
    const status = ALLOWED_ORDER_STATUSES.has(statusRaw)
      ? (statusRaw as PaymentOrderStatus)
      : "";
    const data = await listAdminOrders({ status, search, page, pageSize });
    return adminJson({ tab, ...data });
  } catch (err) {
    console.error("[admin/billing] Failed to load billing data:", err);
    return adminJson({ error: "Failed to load billing records" }, { status: 500 });
  }
}
