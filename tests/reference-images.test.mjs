import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import ts from "typescript";
import * as media from "../src/lib/storage/media.ts";

const { readReferenceImage, MAX_REFERENCE_BYTES } = media;
const require = createRequire(import.meta.url);

function loadTsModule(relPath, deps) {
  const source = fs.readFileSync(new URL(relPath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  compileFunction(compiled, ["require", "module", "exports"])(
    (id) => (id in deps ? deps[id] : require(id)),
    mod,
    mod.exports
  );
  return mod.exports;
}

const { OpenAIRelayImageProvider } = loadTsModule("../src/lib/ai/openai-relay.ts", {
  "../storage/media": media,
});
const { GeminiRelayImageProvider } = loadTsModule("../src/lib/ai/gemini-relay.ts", {
  "../storage/media": media,
});

const origin = "https://sticker.example.com";
const key = "refs/user-a/12345678-1234-1234-1234-123456789abc.png";
const url = `${origin}/media/${key}`;
const bytes = new Uint8Array([0, 1, 127, 128, 254, 255]);
const request = {
  prompt: "Reference regression fixture", aspectRatio: "1:1", resolution: "4K", gridSize: "3x3",
  referenceImages: [{ image: new Blob([bytes], { type: "image/png" }), role: "character" }],
};

function configure(t, provider = "openai", overrides = {}) {
  const vars = {
    AI_IMAGE_PROVIDER: provider, AI_IMAGE_API_BASE: "https://relay.example/v1",
    AI_IMAGE_API_KEY: "test-key-only", AI_IMAGE_MODEL: "gpt-image-test",
    AI_IMAGE_SIZE: "1024x1024", AI_IMAGE_QUALITY: "auto",
    AI_IMAGE_BACKGROUND: undefined,
    AI_IMAGE_OUTPUT_FORMAT: undefined, AI_IMAGE_OUTPUT_COMPRESSION: undefined,
    ...overrides,
  };
  const old = Object.fromEntries(Object.keys(vars).map(k => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  t.after(() => {
    for (const [k,v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
}

test("private reference is read from R2 with byte and MIME preservation, without HTTP", async t => {
  t.mock.method(globalThis, "fetch", () => { throw Error("No HTTP reference fetch is allowed"); });
  let reads = 0;
  const image = await readReferenceImage({ get: async requestedKey => {
    reads++;
    assert.equal(requestedKey, key);
    return { size: bytes.length, httpMetadata: { contentType: "image/png" }, blob: async () => new Blob([bytes]) };
  } }, url, "user-a", origin);
  assert.equal(reads, 1);
  assert.equal(image.type, "image/png");
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), bytes);
});

test("invalid ownership and URLs never read the bucket", async () => {
  const bucket = { get: async () => { assert.fail("Invalid reference reached R2"); } };
  for (const bad of [url.replace("user-a", "user-b"), url.replace("sticker.example.com", "attacker.example"), `${url}?signature=secret`, `${origin}/media/packs/user-a/1234/master.png`]) {
    await assert.rejects(readReferenceImage(bucket, bad, "user-a", origin), /does not belong/);
  }
});

test("missing, oversized, empty or non-image references fail before buffering", async () => {
  await assert.rejects(readReferenceImage({ get: async () => null }, url, "user-a", origin), /no longer available/);
  for (const [size, type] of [[MAX_REFERENCE_BYTES + 1, "image/png"], [0, "image/png"], [1, "text/html"], [1, undefined]]) {
    let cancelled = false;
    const bucket = { get: async () => ({ size, httpMetadata: { contentType: type }, body: { cancel: async () => { cancelled = true; } }, blob: async () => assert.fail("Invalid image was buffered") }) };
    await assert.rejects(readReferenceImage(bucket, url, "user-a", origin), /unsupported type or size/);
    assert.equal(cancelled, true);
  }
});

test("OpenAI edits sends R2 image bytes as multipart without fetching a reference URL", async t => {
  configure(t);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    calls++;
    assert.equal(target, "https://relay.example/v1/images/edits");
    assert.equal(options.method, "POST");
    // Round-trip multipart encoding as an upstream server would receive it.
    const form = await new Request(target, options).formData();
    const [image] = form.getAll("image[]");
    assert.equal(image.name, "ref_1.png");
    assert.equal(image.type, "image/png");
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), bytes);
    assert.equal(form.get("prompt"), request.prompt);
    return Response.json({ data: [{ b64_json: Buffer.from(bytes).toString("base64") }] });
  });
  const result = await new OpenAIRelayImageProvider().generateGrid(request);
  assert.equal(calls, 1);
  assert.deepEqual(result.imageBytes, bytes);
});

test("unsupported OpenAI edits falls back to chat with the same inline reference bytes", async t => {
  configure(t);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    calls.push(target);
    if (target === "https://relay.example/v1/images/edits") return new Response("Unsupported endpoint", { status: 404 });
    assert.equal(target, "https://relay.example/v1/chat/completions");
    const body = JSON.parse(options.body);
    assert.equal(body.messages[0].content[1].image_url.url, `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`);
    return Response.json({ choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}` } }] } }] });
  });
  assert.deepEqual((await new OpenAIRelayImageProvider().generateGrid(request)).imageBytes, bytes);
  assert.equal(calls.length, 2);
});

test("Gemini sends every reference inline without fetching or silently omitting images", async t => {
  configure(t, "gemini-relay");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (target, options) => {
    calls++;
    assert.ok(target.startsWith("https://relay.example/v1/models/gpt-image-test:generateContent?"));
    const parts = JSON.parse(options.body).contents[0].parts;
    assert.equal(parts.length, 3);
    assert.deepEqual(parts.slice(1).map(p => p.inlineData), [
      { mimeType: "image/png", data: Buffer.from(bytes).toString("base64") },
      { mimeType: "image/webp", data: Buffer.from(bytes).toString("base64") },
    ]);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from(bytes).toString("base64") } }] } }] });
  });
  const refs = [...request.referenceImages, { image: new Blob([bytes], { type: "image/webp" }), role: "pet" }];
  assert.deepEqual((await new GeminiRelayImageProvider().generateGrid({ ...request, referenceImages: refs })).imageBytes, bytes);
  assert.equal(calls, 1);
});

test("text-only OpenAI generation still uses the generations endpoint and defaults to transparent background", async t => {
  configure(t);
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(target, "https://relay.example/v1/images/generations");
    const body = JSON.parse(options.body);
    assert.equal(body.prompt, request.prompt);
    assert.equal(body.background, "transparent");
    assert.equal(body.output_format, "webp");
    assert.equal(body.output_compression, 88);
    return Response.json({ data: [{ b64_json: Buffer.from(bytes).toString("base64") }] });
  });
  assert.deepEqual((await new OpenAIRelayImageProvider().generateGrid({ ...request, referenceImages: [] })).imageBytes, bytes);
});

const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

test("OpenAI relay retries once at the same size without output_format when rejected with 400/422, and uses 2K size candidates by default", async t => {
  configure(t, "openai", { AI_IMAGE_SIZE: undefined, AI_IMAGE_BACKGROUND: "opaque" });
  const seen = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(target, "https://relay.example/v1/images/generations");
    const body = JSON.parse(options.body);
    seen.push({ size: body.size, output_format: body.output_format, output_compression: body.output_compression });
    // First attempt with output_format gets 400; retry at same size without output_format succeeds with WebP bytes
    if (body.output_format) {
      return new Response("Unknown parameter: output_format", { status: 400 });
    }
    return Response.json({ data: [{ b64_json: Buffer.from(WEBP_BYTES).toString("base64") }] });
  });

  const result = await new OpenAIRelayImageProvider().generateGrid({
    ...request,
    resolution: "2K",
    referenceImages: [],
  });
  assert.deepEqual(seen, [
    { size: "2048x2048", output_format: "webp", output_compression: 88 },
    { size: "2048x2048", output_format: undefined, output_compression: undefined },
  ]);
  assert.equal(result.mimeType, "image/webp");
  assert.deepEqual(result.imageBytes, WEBP_BYTES);
});

test("OpenAI relay honors AI_IMAGE_OUTPUT_FORMAT=none, 4K vs 2K size candidates, and magic-byte sniffing across b64/data/URL", async t => {
  configure(t, "openai", { AI_IMAGE_SIZE: undefined, AI_IMAGE_OUTPUT_FORMAT: "none", AI_IMAGE_BACKGROUND: "opaque" });
  const sizes4K = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    if (target === "https://cdn.example/out.bin") {
      // Mislabeled header as image/png, actual bytes are JPEG
      return new Response(JPEG_BYTES, { status: 200, headers: { "Content-Type": "image/png" } });
    }
    const body = JSON.parse(options.body);
    assert.equal("output_format" in body, false);
    assert.equal("output_compression" in body, false);
    sizes4K.push(body.size);
    if (body.size !== "2048x2048") return new Response("bad size", { status: 422 });
    return Response.json({ data: [{ url: "https://cdn.example/out.bin" }] });
  });

  const result = await new OpenAIRelayImageProvider().generateGrid({
    ...request,
    resolution: "4K",
    referenceImages: [],
  });
  assert.deepEqual(sizes4K, ["3840x3840", "4096x4096", "2048x2048"]);
  assert.equal(result.mimeType, "image/jpeg");
  assert.deepEqual(result.imageBytes, JPEG_BYTES);
});

test("OpenAI edits sends output_format/output_compression in FormData and sniffs real bytes on data URLs", async t => {
  configure(t, "openai", { AI_IMAGE_OUTPUT_FORMAT: "jpeg", AI_IMAGE_OUTPUT_COMPRESSION: "82", AI_IMAGE_BACKGROUND: "opaque" });
  t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(target, "https://relay.example/v1/images/edits");
    const form = await new Request(target, options).formData();
    assert.equal(form.get("output_format"), "jpeg");
    assert.equal(form.get("output_compression"), "82");
    // Data URL claims image/png, but payload magic bytes are WebP
    return Response.json({
      data: [{ url: `data:image/png;base64,${Buffer.from(WEBP_BYTES).toString("base64")}` }],
    });
  });

  const result = await new OpenAIRelayImageProvider().generateGrid(request);
  assert.equal(result.mimeType, "image/webp");
  assert.deepEqual(result.imageBytes, WEBP_BYTES);
});

test("Gemini relay sniffs JPEG/WebP/PNG magic bytes instead of coercing JPEG to PNG", async t => {
  configure(t, "gemini-relay");
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      candidates: [{
        content: {
          parts: [{
            inlineData: {
              mimeType: "image/png",
              data: Buffer.from(JPEG_BYTES).toString("base64"),
            },
          }],
        },
      }],
    })
  );
  const jpegResult = await new GeminiRelayImageProvider().generateGrid({ ...request, referenceImages: [] });
  assert.equal(jpegResult.mimeType, "image/jpeg");
  assert.deepEqual(jpegResult.imageBytes, JPEG_BYTES);

  // When bytes have no magic header, falls back to inlineData.mimeType (including image/jpeg)
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      candidates: [{
        content: {
          parts: [{
            inlineData: {
              mimeType: "image/jpeg",
              data: Buffer.from(bytes).toString("base64"),
            },
          }],
        },
      }],
    })
  );
  const fallbackResult = await new GeminiRelayImageProvider().generateGrid({ ...request, referenceImages: [] });
  assert.equal(fallbackResult.mimeType, "image/jpeg");

  // True PNG bytes still resolve as image/png
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      candidates: [{
        content: {
          parts: [{
            inlineData: {
              mimeType: "application/octet-stream",
              data: Buffer.from(PNG_BYTES).toString("base64"),
            },
          }],
        },
      }],
    })
  );
  const pngResult = await new GeminiRelayImageProvider().generateGrid({ ...request, referenceImages: [] });
  assert.equal(pngResult.mimeType, "image/png");
});
