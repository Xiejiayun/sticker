import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createCopy, copyKey } from "../src/i18n/copy.ts";
import { DisplayError, errorCopy } from "../src/i18n/errors.ts";
import { textDirection } from "../src/lib/slicer/text-direction.ts";

const copy = createCopy({ copy: {
  [copyKey("Please sign in to continue.")]: "请登录后继续。",
  [copyKey("Try again")]: "请重试",
  [copyKey("Limit: {bytes}")]: "大小上限：{bytes}",
} });

test("known public API errors are localized without exposing provider diagnostics", () => {
  assert.equal(errorCopy(copy, "Unauthorized", "Try again"), "请登录后继续。");
  assert.equal(errorCopy(copy, new Error("Unauthorized"), "Try again"), "请登录后继续。");
  assert.equal(errorCopy(copy, new Error("Provider failed: private diagnostic text"), "Try again"), "请重试");
  assert.equal(errorCopy(copy, null, "Try again"), "请重试");
  for (const message of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(errorCopy(copy, message, "Try again"), "请重试");
    assert.equal(errorCopy(copy, new Error(message), "Try again"), "请重试");
  }
  assert.equal(errorCopy(copy, new DisplayError("Limit: {bytes}", { bytes: 42 }), "Try again"), "大小上限：42");
});

test("generic generation errors and timeouts do not promise a credit refund", () => {
  for (const locale of ["en", "zh", "zh-TW", "ja", "ko"]) {
    const messages = JSON.parse(readFileSync(new URL(`../src/messages/${locale}.json`, import.meta.url), "utf8"));
    const translate = createCopy(messages);
    const refund = /refund|退还|退還|退回|返金|返還|환불/i;
    for (const fallback of ["Look preview generation failed", "Generation failed", "Failed to generate"]) {
      const message = errorCopy(translate, new TypeError("Failed to fetch"), fallback);
      assert.doesNotMatch(message, refund, `${locale}: ${message}`);
    }
    const timeout = errorCopy(translate, null, "Generation failed", "UPSTREAM_TIMEOUT");
    assert.doesNotMatch(timeout, refund, `${locale}: ${timeout}`);
    const pending = translate("Generation failed. We couldn't confirm your credit refund. Check your balance and contact support before trying again.");
    const confirmed = translate("Generation Failed (Credits Auto-Refunded)");
    assert.match(pending, refund);
    assert.match(confirmed, refund);
    assert.notEqual(pending, confirmed);
  }
});

test("caption direction follows the first letter independently of UI language", () => {
  assert.equal(textDirection("123، مرحباً!"), "rtl");
  assert.equal(textDirection("🎨 שלום"), "rtl");
  assert.equal(textDirection("Sticker مرحباً"), "ltr");
  assert.equal(textDirection("123, Hello!"), "ltr");
  assert.equal(textDirection("你好"), "ltr");
  assert.equal(textDirection("123 🎉"), "ltr");
});
