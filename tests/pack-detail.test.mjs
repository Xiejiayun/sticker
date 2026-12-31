import assert from "node:assert/strict";
import test from "node:test";
import { parsePackDetail } from "../src/lib/pack-detail.ts";

const id = "aaaaaaaa-2222-4333-8444-555555555555";
const owner = "fixture";
const slots = length => Array.from({ length }, (_, index) => ({ index, pose: "wave", caption: "" }));
const sheet = `/media/packs/${owner}/${id}/master.webp`;
const detail = {
  id, status: "COMPLETED", gridSize: "3x3", styleId: "old-style", themeId: "old-theme",
  userPrompt: "", slotsConfig: slots(9), masterImageUrl: sheet, createdAt: "2026-12-01T00:00:00Z",
};
const parse = changes => parsePackDetail({ ...detail, ...changes }, id, owner);

test("pack details preserve older presets, canonical IDs and signed master URLs", () => {
  const signed = `https://sticker.example${sheet}?v=2`;
  const large = parse({ id: id.toUpperCase(), userId: owner, gridSize: "4x4", slotsConfig: slots(16), masterImageUrl: signed });
  assert.equal(large.id, id);
  assert.equal(large.masterImageUrl, signed);
  assert.equal(large.slotsConfig.length, 16);
  assert.deepEqual(parse({ slotsConfig: [] }), { ...detail, slotsConfig: [], errorMessage: null });
  assert.equal(parse({ masterImageUrl: null }).status, "COMPLETED");
  for (const status of ["PENDING", "PROCESSING", "FAILED"]) {
    assert.equal(parse({ status }).masterImageUrl, null);
  }
});

test("pack details reject contradictory identity, status, metadata or sheet", () => {
  assert.equal(parsePackDetail(null, id, owner), null);
  for (const changes of [
    { id: id.replace("a", "b") }, { userId: "other" }, { userId: null }, { status: "UNKNOWN" },
    { gridSize: "6x3" }, { themeId: " " }, { styleId: {} }, { userPrompt: null },
    { errorMessage: [] }, { createdAt: "invalid" }, { createdAt: undefined },
    { masterImageUrl: undefined }, { masterImageUrl: "" }, { masterImageUrl: {} },
    { masterImageUrl: sheet.replace(owner, "other") }, { masterImageUrl: sheet.replace(id, id.replace("a", "b")) },
    { masterImageUrl: sheet.replace("master.webp", "thumb.webp") }, { masterImageUrl: "data:text/plain,invalid" },
  ]) assert.equal(parse(changes), null, JSON.stringify(changes));
});

test("pack details only map a complete grid of ordered, readable slots", () => {
  for (const slotsConfig of [undefined, {}, slots(8), slots(16), slots(9).reverse()]) {
    assert.equal(parse({ slotsConfig }), null);
  }
  for (const slot of [null, { index: 0 }, { index: 3, pose: 2, caption: "" }, { index: 3, pose: "wave", caption: {} }]) {
    const slotsConfig = slots(9);
    slotsConfig[3] = slot;
    assert.equal(parse({ slotsConfig }), null);
  }
});
