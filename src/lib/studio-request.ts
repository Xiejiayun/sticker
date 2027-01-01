export function isAllowedStudioOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) {
    const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      return false;
    }
    return true;
  }

  const allowed = new Set<string>();
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    // Ignore malformed request URL; configured origins still checked below.
  }
  for (const candidate of [process.env.BETTER_AUTH_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    if (!candidate) continue;
    try {
      allowed.add(new URL(candidate).origin);
    } catch {
      // Ignore invalid configured URL.
    }
  }
  return allowed.has(origin);
}

export function checkStudioOrigin(request: Request): Response | null {
  if (!isAllowedStudioOrigin(request)) {
    return Response.json(
      { error: "Cross-origin request not allowed", code: "ORIGIN_MISMATCH" },
      { status: 403 }
    );
  }
  return null;
}

export function checkStudioMutation(request: Request): Response | null {
  const originFailure = checkStudioOrigin(request);
  if (originFailure) return originFailure;
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    return Response.json({ error: "Expected application/json" }, { status: 415 });
  }
  return null;
}

// A different tab may have changed the session while a paid action was being prepared.
// Older clients omit the account. Always charge the server session, never the supplied ID.
export function checkExpectedUser(userId: string, expectedUserId: string | undefined): Response | null {
  if (expectedUserId !== undefined && expectedUserId !== userId) {
    return Response.json({ error: "Account changed", code: "ACCOUNT_CHANGED" }, { status: 409 });
  }
  return null;
}

export type GenerationErrorCode =
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_RATE_LIMITED"
  | "UPSTREAM_CONTENT_POLICY"
  | "UPSTREAM_UNAVAILABLE"
  | "UPSTREAM_INVALID_IMAGE"
  | "UPSTREAM_BAD_REQUEST"
  | "REFERENCE_MISSING"
  | "GENERATION_FAILED";

const KNOWN_ERROR_CODES = new Set<GenerationErrorCode>([
  "UPSTREAM_TIMEOUT",
  "UPSTREAM_RATE_LIMITED",
  "UPSTREAM_CONTENT_POLICY",
  "UPSTREAM_UNAVAILABLE",
  "UPSTREAM_INVALID_IMAGE",
  "UPSTREAM_BAD_REQUEST",
  "REFERENCE_MISSING",
  "GENERATION_FAILED",
]);

export function sanitizeGenerationErrorMessage(
  raw: string,
  fallback = "Generation failed"
): string {
  const cleaned = (raw ?? "")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, "$1[REDACTED]")
    .split(/\r?\n\s*at\s+/)[0]
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return fallback;
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(cleaned) || /<\/html>\s*$/i.test(cleaned)) {
    const titleMatch = cleaned.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
    if (titleMatch?.[1]) {
      return `Upstream error: ${titleMatch[1].replace(/\s+/g, " ").trim()}`.slice(0, 300);
    }
    return fallback;
  }
  return cleaned.slice(0, 300);
}

export interface ClassifiedGenerationError {
  status: number;
  code: GenerationErrorCode;
  message: string;
}

export function classifyGenerationError(
  err: unknown,
  options: {
    aborted: boolean;
    abortedMessage: string;
    fallbackMessage: string;
  }
): ClassifiedGenerationError {
  if (options.aborted) {
    return {
      status: 504,
      code: "UPSTREAM_TIMEOUT",
      message: options.abortedMessage,
    };
  }

  const errObj = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const rawCode = typeof errObj?.code === "string" ? errObj.code : "";
  const rawName = err instanceof Error ? err.name : typeof errObj?.name === "string" ? errObj.name : "";
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof errObj?.message === "string"
        ? errObj.message
        : "";
  const userMessage = typeof errObj?.userMessage === "string" ? errObj.userMessage : "";
  const safeMessage = sanitizeGenerationErrorMessage(
    userMessage || rawMsg,
    options.fallbackMessage
  );

  if (KNOWN_ERROR_CODES.has(rawCode as GenerationErrorCode)) {
    const code = rawCode as GenerationErrorCode;
    switch (code) {
      case "UPSTREAM_TIMEOUT":
        return { status: 504, code, message: safeMessage };
      case "UPSTREAM_RATE_LIMITED":
        return { status: 429, code, message: safeMessage };
      case "UPSTREAM_CONTENT_POLICY":
        return { status: 422, code, message: safeMessage };
      case "UPSTREAM_UNAVAILABLE":
        return { status: 503, code, message: safeMessage };
      case "UPSTREAM_BAD_REQUEST":
      case "UPSTREAM_INVALID_IMAGE":
        return { status: 502, code, message: safeMessage };
      case "REFERENCE_MISSING":
        return { status: 400, code, message: safeMessage };
      default:
        return { status: 502, code, message: safeMessage };
    }
  }

  const lower = rawMsg.toLowerCase();
  if (
    rawName === "AbortError" ||
    rawName === "TimeoutError" ||
    rawName === "AttemptTimeoutError" ||
    /\b(timed out|timeout|aborted)\b/i.test(lower)
  ) {
    return {
      status: 504,
      code: "UPSTREAM_TIMEOUT",
      message: sanitizeGenerationErrorMessage(rawMsg, options.abortedMessage),
    };
  }

  if (/\b(429|rate[_\s-]?limit|too many requests|quota exceeded)\b/i.test(lower)) {
    return {
      status: 429,
      code: "UPSTREAM_RATE_LIMITED",
      message: safeMessage,
    };
  }

  if (
    /\b(content[_\s-]?policy|safety|moderation|prohibited|image_safety|blocked by safety|policy violation)\b/i.test(
      lower
    )
  ) {
    return {
      status: 422,
      code: "UPSTREAM_CONTENT_POLICY",
      message: safeMessage,
    };
  }

  if (
    /\b(no longer available|does not belong|unsupported type or size)\b/i.test(lower) &&
    /\b(reference|look)\b/i.test(lower)
  ) {
    return {
      status: 400,
      code: "REFERENCE_MISSING",
      message: "Invalid or unavailable reference image",
    };
  }

  if (/\b(invalid image|not a valid image|corrupt image|unreadable image|html error page)\b/i.test(lower)) {
    return {
      status: 502,
      code: "UPSTREAM_INVALID_IMAGE",
      message: safeMessage,
    };
  }

  if (/\b(503|service unavailable|econnrefused|enotfound|fetch failed|network error)\b/i.test(lower)) {
    return {
      status: 503,
      code: "UPSTREAM_UNAVAILABLE",
      message: safeMessage,
    };
  }

  return {
    status: 502,
    code: "UPSTREAM_UNAVAILABLE",
    message: safeMessage,
  };
}

export function generationFailureResponse(
  classified: ClassifiedGenerationError,
  { creditsCost, refundedBalance }: { creditsCost: number; refundedBalance: number | null }
): Response {
  const outcome = refundedBalance === null
    ? {
        error: "Generation failed. We couldn't confirm your credit refund. Check your balance and contact support before trying again.",
        refundPending: true,
      }
    : { error: classified.message, remainingBalance: refundedBalance };
  return Response.json({ code: classified.code, creditsCost, ...outcome }, { status: classified.status });
}

export async function runWithWaitUntil<T>(
  task: () => Promise<T>,
  label: string,
  retries = 1
): Promise<T | null> {
  const exec = (async (): Promise<T | null> => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await task();
      } catch (err) {
        // Keep operation and retry details without logging the query or its arguments.
        const kind = err instanceof Error ? err.name : typeof err;
        if (attempt < retries) {
          console.warn(`[${label}] Attempt ${attempt + 1} failed, retrying`, kind);
          await new Promise((resolve) => setTimeout(resolve, 150));
          continue;
        }
        console.error(`[${label}] Failed after ${attempt + 1} attempt(s)`, kind);
        return null;
      }
    }
    return null;
  })();

  try {
    const mod = await import("@opennextjs/cloudflare");
    const cf = await mod.getCloudflareContext({ async: true });
    if (cf?.ctx && typeof cf.ctx.waitUntil === "function") {
      cf.ctx.waitUntil(exec);
    }
  } catch {
    // Non-Cloudflare runtime (tests / local Node) — simply await below.
  }

  return exec;
}

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface RateLimitBucket {
  timestamps: number[];
  lastSeen: number;
}

const MAX_RATE_LIMIT_BUCKETS = 2048;
const rateLimitBuckets = new Map<string, RateLimitBucket>();

export function clearRateLimitBuckets(): void {
  rateLimitBuckets.clear();
}

function pruneStaleRateLimitBuckets(now: number, maxWindowMs: number): void {
  if (rateLimitBuckets.size < MAX_RATE_LIMIT_BUCKETS) return;
  for (const [key, entry] of rateLimitBuckets.entries()) {
    if (now - entry.lastSeen > maxWindowMs) {
      rateLimitBuckets.delete(key);
    }
    if (rateLimitBuckets.size < MAX_RATE_LIMIT_BUCKETS * 0.75) break;
  }
  while (rateLimitBuckets.size >= MAX_RATE_LIMIT_BUCKETS) {
    const oldestKey = rateLimitBuckets.keys().next().value;
    if (!oldestKey) break;
    rateLimitBuckets.delete(oldestKey);
  }
}

export function consumeRateLimit(
  bucketKey: string,
  rule: RateLimitRule,
  now = Date.now()
): RateLimitDecision {
  if (process.env.DISABLE_RATE_LIMIT === "true" || rule.limit <= 0 || rule.windowMs <= 0) {
    return { allowed: true, remaining: rule.limit, retryAfterSeconds: 0 };
  }
  const cutoff = now - rule.windowMs;
  let entry = rateLimitBuckets.get(bucketKey);
  if (!entry) {
    pruneStaleRateLimitBuckets(now, rule.windowMs);
    entry = { timestamps: [], lastSeen: now };
    rateLimitBuckets.set(bucketKey, entry);
  } else {
    rateLimitBuckets.delete(bucketKey);
    rateLimitBuckets.set(bucketKey, entry);
  }
  const fresh = entry.timestamps.filter((ts) => ts > cutoff);
  entry.timestamps = fresh;
  entry.lastSeen = now;
  if (fresh.length >= rule.limit) {
    const oldestInWindow = fresh[0] ?? now;
    const retryAfterMs = Math.max(1000, oldestInWindow + rule.windowMs - now);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }
  fresh.push(now);
  return {
    allowed: true,
    remaining: Math.max(0, rule.limit - fresh.length),
    retryAfterSeconds: 0,
  };
}

export function checkUserRateLimit(
  scope: string,
  userId: string,
  rule: RateLimitRule
): Response | null {
  const decision = consumeRateLimit(`${scope}:${userId}`, rule);
  if (decision.allowed) return null;
  return Response.json(
    {
      error: "Too many requests. Please slow down and try again shortly.",
      code: "RATE_LIMITED",
      retryAfterSeconds: decision.retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(decision.retryAfterSeconds),
        "Cache-Control": "no-store",
      },
    }
  );
}
