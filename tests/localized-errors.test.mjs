import assert from "node:assert/strict";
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

test("caption direction follows the first letter independently of UI language", () => {
  assert.equal(textDirection("123، مرحباً!"), "rtl");
  assert.equal(textDirection("🎨 שלום"), "rtl");
  assert.equal(textDirection("Sticker مرحباً"), "ltr");
  assert.equal(textDirection("123, Hello!"), "ltr");
  assert.equal(textDirection("你好"), "ltr");
  assert.equal(textDirection("123 🎉"), "ltr");
});
