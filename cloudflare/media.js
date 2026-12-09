import {
  MEDIA_PREFIX,
  MAX_REFERENCE_BYTES,
  REFERENCE_TYPES,
  detectImageMimeType,
  mediaCacheControlForKey,
  validObjectKey,
  verifyImageUrl,
} from "../src/lib/storage/media.ts";

function normalizeContentType(headerValue) {
  if (!headerValue) return "";
  return headerValue.split(";")[0].trim().toLowerCase();
}

function resolveAllowedOrigin(request, requestUrl, env) {
  const origin = request.headers.get("origin");
  if (!origin) return null;
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin).origin;
  } catch {
    return null;
  }
  if (parsedOrigin === requestUrl.origin) {
    return parsedOrigin;
  }
  for (const candidate of [env?.NEXT_PUBLIC_APP_URL, env?.BETTER_AUTH_URL]) {
    if (!candidate) continue;
    try {
      if (new URL(candidate).origin === parsedOrigin) {
        return parsedOrigin;
      }
    } catch {
      // Ignore malformed env URL
    }
  }
  return null;
}

function applyCorsHeaders(headers, request, requestUrl, env, methods = "GET, HEAD") {
  const allowedOrigin = resolveAllowedOrigin(request, requestUrl, env);
  if (allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Methods", methods);
  }
  headers.append("Vary", "Origin");
}

function applyCommonHeaders(headers, etag, cacheControl) {
  headers.set("ETag", etag);
  headers.set("Cache-Control", cacheControl);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox; default-src 'none'");
  headers.set("Referrer-Policy", "no-referrer");
}

export async function serveMedia(request, env) {
  if (!env.STICKER_IMAGES || !env.R2_SIGNING_SECRET) {
    return new Response("Image storage unavailable", { status: 503 });
  }
  const url = new URL(request.url);
  const key = url.pathname.slice(MEDIA_PREFIX.length);
  if (!validObjectKey(key)) {
    return new Response("Invalid image path", { status: 400 });
  }

  if (request.method === "OPTIONS") {
    const allowedOrigin = resolveAllowedOrigin(request, url, env);
    if (!allowedOrigin) {
      return new Response(null, { status: 403, headers: { Vary: "Origin" } });
    }
    const headers = new Headers();
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Methods", "GET, HEAD, PUT, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type, Content-Length, If-None-Match");
    headers.set("Access-Control-Max-Age", "600");
    headers.set("Vary", "Origin");
    return new Response(null, { status: 204, headers });
  }

  if (!["GET", "HEAD", "PUT"].includes(request.method)) {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD, PUT, OPTIONS" },
    });
  }
  const method = request.method === "HEAD" ? "GET" : request.method;
  if (!(await verifyImageUrl(url, method, env.R2_SIGNING_SECRET))) {
    return new Response("Invalid or expired image permission", { status: 403 });
  }

  const cacheControl = mediaCacheControlForKey(key);

  if (method === "PUT") {
    const size = Number(url.searchParams.get("size"));
    const contentType = url.searchParams.get("type");
    if (
      !key.startsWith("refs/") ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > MAX_REFERENCE_BYTES ||
      !REFERENCE_TYPES.includes(contentType)
    ) {
      return new Response("Invalid upload permission", { status: 400 });
    }

    const requestContentType = normalizeContentType(request.headers.get("content-type"));
    const headerLength = request.headers.get("content-length");
    if (requestContentType !== contentType || !request.body) {
      return new Response("Upload type or size mismatch", { status: 400 });
    }
    if (headerLength !== null && headerLength.trim() !== String(size)) {
      return new Response("Upload type or size mismatch", { status: 400 });
    }

    // Buffer with strict size bounds and verify real image magic bytes before writing to R2.
    const reader = request.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_REFERENCE_BYTES || totalBytes > size) {
          await reader.cancel().catch(() => {});
          return new Response("Upload type or size mismatch", { status: 400 });
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (totalBytes !== size) {
      return new Response("Upload type or size mismatch", { status: 400 });
    }
    const uploadBody = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      uploadBody.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (detectImageMimeType(uploadBody) !== contentType) {
      return new Response("Invalid image file content", { status: 400 });
    }

    const stored = await env.STICKER_IMAGES.put(key, uploadBody, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType, cacheControl },
    });
    const resHeaders = new Headers({ "Cache-Control": "no-store" });
    applyCorsHeaders(resHeaders, request, url, env, "PUT");
    return new Response(null, { status: stored ? 201 : 409, headers: resHeaders });
  }

  if (request.method === "HEAD") {
    const head = await env.STICKER_IMAGES.head(key);
    if (!head) return new Response("Image not found", { status: 404 });
    const headers = new Headers();
    head.writeHttpMetadata(headers);
    headers.set("Content-Length", String(head.size));
    applyCommonHeaders(headers, head.httpEtag, cacheControl);
    applyCorsHeaders(headers, request, url, env, "GET, HEAD");
    return new Response(null, { headers });
  }

  const object = await env.STICKER_IMAGES.get(key, { onlyIf: request.headers });
  if (!object) return new Response("Image not found", { status: 404 });
  if (!("body" in object) || !object.body) {
    const headers = new Headers();
    applyCommonHeaders(headers, object.httpEtag, cacheControl);
    applyCorsHeaders(headers, request, url, env, "GET, HEAD");
    return new Response(null, { status: 304, headers });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("Content-Length", String(object.size));
  applyCommonHeaders(headers, object.httpEtag, cacheControl);
  applyCorsHeaders(headers, request, url, env, "GET, HEAD");
  return new Response(object.body, { headers });
}
