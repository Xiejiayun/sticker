import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as captions from "../src/config/captions.mjs";
import * as markets from "../src/config/markets.ts";
import * as styles from "../src/config/styles.ts";
import * as themes from "../src/config/themes.ts";
import * as media from "../src/lib/storage/media.ts";
import { serveMedia } from "../cloudflare/media.js";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG_B64 = Buffer.from(VALID_PNG).toString("base64");
const WEBP_B64 = Buffer.from(VALID_WEBP).toString("base64");
const JPEG_B64 = Buffer.from(VALID_JPEG).toString("base64");

function loadTsModule(relPath, mocks = {}) {
  const source = fs.readFileSync(new URL(`../${relPath}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  compileFunction(outputText, ["require", "module", "exports"])(
    (id) => {
      if (id in mocks) return mocks[id];
      if (id === "node:buffer") return { Buffer };
      throw new Error(`Unexpected dependency ${id} in ${relPath}`);
    },
    mod,
    mod.exports
  );
  return mod.exports;
}

const openaiRelay = loadTsModule("src/lib/ai/openai-relay.ts", {
  "../storage/media": media,
});
const themePlanner = loadTsModule("src/lib/prompt/theme-planner.ts", {
  "@/config/captions.mjs": captions,
  "@/config/markets": markets,
  "@/config/styles": styles,
  "@/config/themes": themes,
});

function withEnv(overrides, fn) {
  const keys = Object.keys(overrides);
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return Promise.resolve()
    .then(fn)
    .finally(restore);
}

test("OpenAIRelay: classifies HTTP 429/504/503/400/signal-abort as structured AIProviderError while preserving #95 diagnostics and redacting API keys", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://mock-classify.local/v1",
        AI_IMAGE_API_KEY: "sk-secret-key-12345",
        AI_IMAGE_MODEL: "gpt-image-2.5-flare",
        AI_IMAGE_SIZE: "none",
        AI_IMAGE_OUTPUT_FORMAT: undefined,
        AI_IMAGE_BACKGROUND: undefined,
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const provider = new openaiRelay.OpenAIRelayImageProvider();

        // 1. 429 -> UPSTREAM_RATE_LIMITED with diagnostics & API key redacted
        globalThis.fetch = async () =>
          new Response("Rate limit hit for Bearer sk-secret-key-12345", {
            status: 429,
            headers: { "x-request-id": "req-429-abc" },
          });
        await assert.rejects(
          () =>
            provider.generateGrid({
              prompt: "rate limit test",
              aspectRatio: "1:1",
              resolution: "2K",
              gridSize: "3x3",
              referenceImages: [],
            }),
          (err) => {
            assert.equal(err.name, "AIProviderError");
            assert.equal(err.code, "UPSTREAM_RATE_LIMITED");
            assert.equal(err.status, 429);
            assert.match(err.message, /Images endpoint failed \(429\)/);
            assert.match(err.message, /model=gpt-image-2\.5-flare/);
            assert.match(err.message, /size=omitted/);
            assert.match(err.message, /reqId=req-429-abc/);
            assert.ok(!err.message.includes("sk-secret-key-12345"));
            assert.match(err.message, /\[REDACTED\]/);
            return true;
          }
        );

        // 2. 504 -> UPSTREAM_TIMEOUT (single direct request, no retry)
        let timeoutCalls = 0;
        globalThis.fetch = async () => {
          timeoutCalls++;
          return new Response("<html><title>504 Gateway Time-out</title></html>", {
            status: 504,
            headers: { "cf-ray": "ray-504" },
          });
        };
        await assert.rejects(
          () =>
            provider.generateGrid({
              prompt: "gateway timeout test",
              aspectRatio: "1:1",
              resolution: "2K",
              gridSize: "3x3",
              referenceImages: [],
            }),
          (err) => {
            assert.equal(err.name, "AIProviderError");
            assert.equal(err.code, "UPSTREAM_TIMEOUT");
            assert.equal(err.status, 504);
            assert.match(err.message, /reqId=ray-504/);
            assert.match(err.message, /Upstream HTML error: 504 Gateway Time-out/);
            return true;
          }
        );
        assert.equal(timeoutCalls, 1);

        // 3. Outer req.signal abort -> UPSTREAM_TIMEOUT (504)
        const controller = new AbortController();
        globalThis.fetch = async (_url, init) => {
          controller.abort(new DOMException("Timed out", "TimeoutError"));
          init?.signal?.throwIfAborted();
          return Response.json({ data: [{ b64_json: PNG_B64 }] });
        };
        await assert.rejects(
          () =>
            provider.generateGrid({
              signal: controller.signal,
              prompt: "signal abort test",
              aspectRatio: "1:1",
              resolution: "2K",
              gridSize: "3x3",
              referenceImages: [],
            }),
          (err) => {
            assert.equal(err.name, "AIProviderError");
            assert.equal(err.code, "UPSTREAM_TIMEOUT");
            assert.equal(err.status, 504);
            return true;
          }
        );
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("OpenAIRelay: falls back from image[] to singular image on /images/edits and caches useSingularImageField", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://mock-singular.local/v1",
        AI_IMAGE_API_KEY: "sk-test",
        AI_IMAGE_MODEL: "gpt-image-1",
        AI_IMAGE_OUTPUT_FORMAT: "webp",
        AI_IMAGE_BACKGROUND: undefined,
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const seenFields = [];
        globalThis.fetch = async (_url, init) => {
          const form = init?.body;
          assert.ok(form instanceof FormData);
          const hasBracket = form.has("image[]");
          const hasSingular = form.has("image");
          seenFields.push({ hasBracket, hasSingular });
          if (hasBracket) {
            return new Response(
              JSON.stringify({ error: { message: "Unexpected field 'image[]'; missing required field 'image'" } }),
              { status: 400 }
            );
          }
          return Response.json({ data: [{ b64_json: WEBP_B64 }] });
        };

        const provider = new openaiRelay.OpenAIRelayImageProvider();
        const refBlob = new Blob([VALID_PNG], { type: "image/png" });

        // First call tries image[], gets 400, retries with singular image and caches capability.
        const first = await provider.generateGrid({
          prompt: "singular image fallback",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [{ image: refBlob, role: "character" }],
        });
        assert.equal(first.mimeType, "image/webp");
        assert.deepEqual(seenFields, [
          { hasBracket: true, hasSingular: false },
          { hasBracket: false, hasSingular: true },
        ]);

        // Second call uses cached singular image immediately (1 request).
        await provider.generateGrid({
          prompt: "singular image cached",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [{ image: refBlob, role: "character" }],
        });
        assert.equal(seenFields.length, 3);
        assert.deepEqual(seenFields[2], { hasBracket: false, hasSingular: true });
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("OpenAIRelay: strips quality BEFORE background on generic 400 and preserves native transparency", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://mock-order.local/v1",
        AI_IMAGE_API_KEY: "sk-test",
        AI_IMAGE_MODEL: "gpt-image-1.5",
        AI_IMAGE_OUTPUT_FORMAT: "webp",
        AI_IMAGE_BACKGROUND: undefined,
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const bodies = [];
        globalThis.fetch = async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}"));
          bodies.push(body);
          if (body.quality) {
            // Generic 400 that does NOT name "quality"
            return new Response(JSON.stringify({ error: { message: "Invalid request parameters" } }), {
              status: 400,
            });
          }
          return Response.json({ data: [{ b64_json: PNG_B64 }] });
        };

        const provider = new openaiRelay.OpenAIRelayImageProvider();
        await provider.generateGrid({
          prompt: "transparent prompt",
          opaqueFallbackPrompt: "opaque prompt",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        });

        assert.equal(bodies.length, 2);
        assert.equal(bodies[0].quality, "medium");
        assert.equal(bodies[0].background, "transparent");
        assert.equal(bodies[0].output_format, "webp");
        // Second call stripped quality FIRST while preserving background="transparent" and output_format="webp"!
        assert.equal(bodies[1].quality, undefined);
        assert.equal(bodies[1].background, "transparent");
        assert.equal(bodies[1].output_format, "webp");
        assert.equal(bodies[1].prompt, "transparent prompt");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("OpenAIRelay: caches backgroundUnsupported and switches to opaqueFallbackPrompt on subsequent calls", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://mock-bg-cache.local/v1",
        AI_IMAGE_API_KEY: "sk-test",
        AI_IMAGE_MODEL: "gpt-image-1",
        AI_IMAGE_BACKGROUND: undefined,
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const bodies = [];
        globalThis.fetch = async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}"));
          bodies.push(body);
          if (body.background) {
            return new Response(JSON.stringify({ error: { message: "Unknown parameter: background" } }), {
              status: 400,
            });
          }
          return Response.json({ data: [{ b64_json: PNG_B64 }] });
        };

        const provider = new openaiRelay.OpenAIRelayImageProvider();
        await provider.generateGrid({
          prompt: "transparent prompt 1",
          opaqueFallbackPrompt: "opaque prompt 1",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        });
        assert.equal(bodies.length, 2);
        assert.equal(bodies[1].background, undefined);
        assert.equal(bodies[1].prompt, "opaque prompt 1");

        // Second call skips background immediately (1 request) and uses opaqueFallbackPrompt!
        await provider.generateGrid({
          prompt: "transparent prompt 2",
          opaqueFallbackPrompt: "opaque prompt 2",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        });
        assert.equal(bodies.length, 3);
        assert.equal(bodies[2].background, undefined);
        assert.equal(bodies[2].prompt, "opaque prompt 2");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("OpenAIRelay: content policy / moderation 400 aborts immediately and NEVER poisons capability cache", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://mock-policy.local/v1",
        AI_IMAGE_API_KEY: "sk-test",
        AI_IMAGE_MODEL: "custom-hd-relay",
        AI_IMAGE_OUTPUT_FORMAT: "webp",
        AI_IMAGE_BACKGROUND: undefined,
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const bodies = [];
        let blockFirst = true;
        globalThis.fetch = async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}"));
          bodies.push(body);
          if (blockFirst) {
            return new Response(
              JSON.stringify({
                error: {
                  code: "content_policy_violation",
                  message: "Your request was rejected as a result of our safety system.",
                },
              }),
              { status: 400 }
            );
          }
          return Response.json({ data: [{ b64_json: PNG_B64 }] });
        };

        const provider = new openaiRelay.OpenAIRelayImageProvider();
        await assert.rejects(
          () =>
            provider.generateGrid({
              prompt: "blocked content",
              aspectRatio: "1:1",
              resolution: "2K",
              gridSize: "3x3",
              referenceImages: [],
            }),
          (err) => {
            assert.equal(err.name, "AIProviderError");
            assert.equal(err.code, "UPSTREAM_CONTENT_POLICY");
            assert.equal(err.status, 422);
            return true;
          }
        );
        // Must abort on the very first attempt — zero validation fallback retries!
        assert.equal(bodies.length, 1);

        // Next healthy request still sends full 2048x2048, background="transparent", output_format="webp" (cache NOT poisoned).
        blockFirst = false;
        await provider.generateGrid({
          prompt: "safe sticker pack",
          aspectRatio: "1:1",
          resolution: "2K",
          gridSize: "3x3",
          referenceImages: [],
        });
        assert.equal(bodies.length, 2);
        assert.equal(bodies[1].size, "2048x2048");
        assert.equal(bodies[1].background, "transparent");
        assert.equal(bodies[1].output_format, "webp");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("OpenAIRelay: supportsTransparentBackground adapts per fast model and drops transparent for non-alpha fast model", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://api.openai.com/v1",
        AI_IMAGE_API_KEY: "sk-test",
        AI_IMAGE_MODEL: "gpt-image-1.5",
        AI_IMAGE_FAST_MODEL: "dall-e-3",
        AI_IMAGE_BACKGROUND: undefined,
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const provider = new openaiRelay.OpenAIRelayImageProvider();
        assert.equal(provider.supportsTransparentBackground(), true);
        assert.equal(provider.supportsTransparentBackground({ preferFastModel: true }), false);

        const seenBodies = [];
        globalThis.fetch = async (_url, init) => {
          seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
          return Response.json({ data: [{ b64_json: PNG_B64 }] });
        };

        await provider.generateLook({
          mode: "style_grid_2x2",
          prompt: "transparent look prompt",
          opaqueFallbackPrompt: "opaque look prompt",
          background: "transparent",
          aspectRatio: "1:1",
          resolution: "1K",
          referenceImages: [],
        });
        assert.equal(seenBodies.length, 1);
        assert.equal(seenBodies[0].model, "dall-e-3");
        assert.equal(seenBodies[0].background, undefined);
        assert.equal(seenBodies[0].prompt, "opaque look prompt");
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("OpenAIRelay: parses wrapped image/jpg data URLs without regex and rejects HTML/non-image URL and b64 payloads with UPSTREAM_INVALID_IMAGE", async () => {
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        AI_IMAGE_PROVIDER: "openai",
        AI_IMAGE_API_BASE: "https://mock-validate.local/v1",
        AI_IMAGE_API_KEY: "sk-test",
        AI_IMAGE_MODEL: "gpt-image-1",
      },
      async () => {
        openaiRelay.clearRelayCapabilityCache();
        const provider = new openaiRelay.OpenAIRelayImageProvider();

        // 1. Wrapped image/jpg data URL parsed without regex
        const wrappedJpg = `${JPEG_B64.slice(0, 4)}\n${JPEG_B64.slice(4)}`;
        const parsed = openaiRelay.parseDataUrl(`data:image/jpg;base64,${wrappedJpg}`);
        assert.ok(parsed);
        assert.equal(parsed.mimeType, "image/jpeg");
        assert.deepEqual(parsed.bytes, VALID_JPEG);

        // 2. HTML returned from item.url download is strictly rejected with UPSTREAM_INVALID_IMAGE
        globalThis.fetch = async (url) => {
          if (String(url).includes("/images/generations")) {
            return Response.json({ data: [{ url: "https://cdn.example/bad.html" }] });
          }
          return new Response("<!DOCTYPE html><html><body>Error Page</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        };
        await assert.rejects(
          () =>
            provider.generateGrid({
              prompt: "corrupt url test",
              aspectRatio: "1:1",
              resolution: "2K",
              gridSize: "3x3",
              referenceImages: [],
            }),
          (err) => {
            assert.equal(err.name, "AIProviderError");
            assert.equal(err.code, "UPSTREAM_INVALID_IMAGE");
            assert.equal(err.status, 502);
            return true;
          }
        );

        // 3. HTML/JSON inside b64_json is rejected with UPSTREAM_INVALID_IMAGE
        globalThis.fetch = async () =>
          Response.json({
            data: [{ b64_json: Buffer.from("<html>not an image</html>").toString("base64") }],
          });
        await assert.rejects(
          () =>
            provider.generateGrid({
              prompt: "corrupt b64 test",
              aspectRatio: "1:1",
              resolution: "2K",
              gridSize: "3x3",
              referenceImages: [],
            }),
          (err) => {
            assert.equal(err.name, "AIProviderError");
            assert.equal(err.code, "UPSTREAM_INVALID_IMAGE");
            assert.equal(err.status, 502);
            return true;
          }
        );
      }
    );
  } finally {
    globalThis.fetch = origFetch;
    openaiRelay.clearRelayCapabilityCache();
  }
});

test("theme-planner: retries without response_format on 400, retries once on 502, and parses alternate locale caption keys", async () => {
  // 1. Alternate caption key casings for non-zh/en locales (ja, ko, es)
  const makeSlots = (fn) => JSON.stringify({ slots: Array.from({ length: 9 }, (_, i) => fn(i)) });
  const jaSlots = themePlanner.parseThemePlanResponse(
    makeSlots((i) => ({ pose: `pose ${i}`, action: `アクション${i}`, captionJa: `やった${i}` })),
    { gridSize: "3x3", captionMode: "ja", locale: "ja" }
  );
  assert.equal(jaSlots.length, 9);
  assert.equal(jaSlots[0].caption, "やった0");

  const koSlots = themePlanner.parseThemePlanResponse(
    makeSlots((i) => ({ pose: `pose ${i}`, action: `포즈${i}`, caption_ko: `화이팅${i}` })),
    { gridSize: "3x3", captionMode: "ko", locale: "ko" }
  );
  assert.equal(koSlots[2].caption, "화이팅2");

  const textFallbackSlots = themePlanner.parseThemePlanResponse(
    makeSlots((i) => ({ pose: `pose ${i}`, text: `Hola ${i}` })),
    { gridSize: "3x3", captionMode: "es", locale: "es" }
  );
  assert.equal(textFallbackSlots[1].caption, "Hola 1");

  // 2. Retries once without response_format on HTTP 400, then retries once on transient HTTP 502
  const origFetch = globalThis.fetch;
  try {
    await withEnv(
      {
        LLM_THEME_PLAN_ENABLED: "true",
        LLM_THEME_PLAN_API_KEY: "sk-planner-test",
        LLM_THEME_PLAN_API_BASE: "https://mock-planner.local/v1",
        LLM_THEME_PLAN_MODEL: "test-model",
        LLM_THEME_PLAN_RETRY_DELAY_MS: "0",
      },
      async () => {
        const payloads = [];
        globalThis.fetch = async (_url, init) => {
          const body = JSON.parse(String(init?.body ?? "{}"));
          payloads.push(body);
          if (payloads.length === 1) {
            return new Response("response_format unsupported", { status: 400 });
          }
          if (payloads.length === 2) {
            return new Response("Bad Gateway", { status: 502 });
          }
          return Response.json({
            choices: [
              {
                message: {
                  content: makeSlots((i) => ({
                    pose: `coding pose ${i}`,
                    action: `pose ${i}`,
                    caption: `Cap ${i}`,
                  })),
                },
              },
            ],
          });
        };

        const slots = await themePlanner.planCustomThemeSlots({
          idea: "office cat",
          gridSize: "3x3",
          captionMode: "en",
          locale: "en",
        });
        assert.equal(slots.length, 9);
        assert.equal(slots[0].caption, "Cap 0");
        assert.equal(payloads.length, 3);
        assert.deepEqual(payloads[0].response_format, { type: "json_object" });
        assert.equal(payloads[1].response_format, undefined);
        assert.equal(payloads[2].response_format, undefined);
      }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("cloudflare/media.js: normalizes Content-Type, accepts PUT without Content-Length with exact size verification, and sets safe CORS headers", async () => {
  const secret = "test-secret-only-not-for-production-123456789";
  const origin = "https://sticker.example.com";
  const appOrigin = "https://app.sticker.example.com";
  const key = "refs/user-a/12345678-1234-1234-1234-123456789abc.webp";
  const objUrl = media.imageUrl(key, origin);

  const objects = new Map();
  const env = {
    R2_SIGNING_SECRET: secret,
    NEXT_PUBLIC_APP_URL: appOrigin,
    STICKER_IMAGES: {
      async put(k, body, opts) {
        if (opts?.onlyIf?.etagDoesNotMatch === "*" && objects.has(k)) return null;
        const bytes = new Uint8Array(await new Response(body).arrayBuffer());
        objects.set(k, { bytes, metadata: opts.httpMetadata, etag: '"etag-1"' });
        return { key: k };
      },
      async get(k) {
        const stored = objects.get(k);
        if (!stored) return null;
        return {
          size: stored.bytes.length,
          httpEtag: stored.etag,
          body: stored.bytes,
          writeHttpMetadata(headers) {
            headers.set("Content-Type", stored.metadata.contentType);
          },
        };
      },
      async head(k) {
        const stored = objects.get(k);
        if (!stored) return null;
        return {
          size: stored.bytes.length,
          httpEtag: stored.etag,
          writeHttpMetadata(headers) {
            headers.set("Content-Type", stored.metadata.contentType);
          },
        };
      },
    },
  };

  // 1. PUT with charset suffix in Content-Type and NO Content-Length header succeeds when exact byte count matches
  const putUrl = await media.signedImageUrl({
    url: objUrl,
    secret,
    method: "PUT",
    size: VALID_WEBP.byteLength,
    contentType: "image/webp",
    expiresIn: 600,
  });

  const makeStreamingPut = (bytes, headers) =>
    new Request(putUrl, {
      method: "PUT",
      headers,
      duplex: "half",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    });

  // Wrong actual size without Content-Length is rejected with 400 without writing
  const wrongSizeRes = await serveMedia(
    makeStreamingPut(new Uint8Array([1, 2, 3]), { "Content-Type": "image/webp; charset=binary" }),
    env
  );
  assert.equal(wrongSizeRes.status, 400);
  assert.equal(objects.size, 0);

  // Matching size without Content-Length and normalized Content-Type succeeds with 201
  const okPutRes = await serveMedia(
    makeStreamingPut(VALID_WEBP, {
      "Content-Type": "IMAGE/WEBP; charset=binary",
      Origin: appOrigin,
    }),
    env
  );
  assert.equal(okPutRes.status, 201);
  assert.equal(okPutRes.headers.get("Access-Control-Allow-Origin"), appOrigin);
  assert.match(okPutRes.headers.get("Vary") ?? "", /Origin/i);
  assert.deepEqual(objects.get(key).bytes, VALID_WEBP);

  // 2. GET with same-origin or allowed NEXT_PUBLIC_APP_URL origin returns safe CORS headers + Vary: Origin
  const readUrl = await media.signedImageUrl({ url: objUrl, secret, method: "GET" });

  const sameOriginGet = await serveMedia(
    new Request(readUrl, { headers: { Origin: origin } }),
    env
  );
  assert.equal(sameOriginGet.status, 200);
  assert.equal(sameOriginGet.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(sameOriginGet.headers.get("Vary") ?? "", /Origin/i);

  const appOriginGet = await serveMedia(
    new Request(readUrl, { headers: { Origin: appOrigin } }),
    env
  );
  assert.equal(appOriginGet.status, 200);
  assert.equal(appOriginGet.headers.get("Access-Control-Allow-Origin"), appOrigin);

  // Untrusted origin does NOT receive Access-Control-Allow-Origin (still sets Vary: Origin)
  const evilOriginGet = await serveMedia(
    new Request(readUrl, { headers: { Origin: "https://evil.example" } }),
    env
  );
  assert.equal(evilOriginGet.status, 200);
  assert.equal(evilOriginGet.headers.get("Access-Control-Allow-Origin"), null);
  assert.match(evilOriginGet.headers.get("Vary") ?? "", /Origin/i);

  // 3. OPTIONS preflight allows configured origin and rejects untrusted origin
  const okOptions = await serveMedia(
    new Request(readUrl, { method: "OPTIONS", headers: { Origin: appOrigin } }),
    env
  );
  assert.equal(okOptions.status, 204);
  assert.equal(okOptions.headers.get("Access-Control-Allow-Origin"), appOrigin);
  assert.match(okOptions.headers.get("Access-Control-Allow-Methods") ?? "", /GET/);

  const badOptions = await serveMedia(
    new Request(readUrl, { method: "OPTIONS", headers: { Origin: "https://evil.example" } }),
    env
  );
  assert.equal(badOptions.status, 403);
});
