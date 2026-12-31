import { z } from "zod";
import {
  adminJson,
  checkAdminMutation,
  requireAdminSession,
} from "@/lib/admin-auth";
import { adminAdjustUserCredits } from "@/lib/admin-service";

const AdjustCreditsSchema = z.object({
  mode: z.enum(["delta", "set"]),
  amount: z.number().int().min(-1_000_000).max(1_000_000),
  expectedBalance: z.number().int().min(0).max(2_147_483_647).optional(),
  reason: z.string().trim().min(1).max(300),
  requestId: z.string().trim().min(1).max(100).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const mutationError = checkAdminMutation(request, { requireJson: true });
  if (mutationError) return mutationError;

  const guard = await requireAdminSession(request.headers);
  if (!guard.ok) return guard.response;

  const { id } = await context.params;
  if (!id || id.length > 128) {
    return adminJson({ error: "Invalid user ID" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return adminJson({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const parsed = AdjustCreditsSchema.safeParse(body);
  if (!parsed.success) {
    return adminJson(
      { error: "Invalid credit adjustment request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const result = await adminAdjustUserCredits({
      userId: id,
      mode: parsed.data.mode,
      amount: parsed.data.amount,
      expectedBalance: parsed.data.expectedBalance,
      reason: parsed.data.reason,
      adminEmail: guard.session.user.email,
      requestId: parsed.data.requestId,
    });

    if (!result.ok) {
      if (result.error === "USER_NOT_FOUND") {
        return adminJson({ error: "User not found" }, { status: 404 });
      }
      if (result.error === "BALANCE_CHANGED") {
        return adminJson(
          { error: "Balance changed since preview", code: result.error, currentBalance: result.currentBalance },
          { status: 409 }
        );
      }
      if (result.error === "INSUFFICIENT_BALANCE") {
        return adminJson(
          {
            error: "Resulting credit balance cannot be negative",
            code: result.error,
            currentBalance: result.currentBalance,
          },
          { status: 409 }
        );
      }
      return adminJson({ error: "Invalid adjustment amount", code: result.error }, { status: 400 });
    }

    return adminJson(result);
  } catch (err) {
    console.error("[admin/users/:id/credits] Adjustment failed:", err);
    return adminJson({ error: "Failed to adjust user credits" }, { status: 500 });
  }
}
