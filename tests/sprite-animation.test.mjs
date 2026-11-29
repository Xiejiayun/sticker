import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { STYLE_PRESETS, getStylePresetById } from "../src/config/styles.ts";
import {
  ANIMATED_ACTION_PRESETS,
  ANIMATED_THEME_PACKS,
  ANIM_SPRITE_DUAL_THEME_ID,
  ANIM_SPRITE_QUAD_THEME_ID,
  ANIM_SPRITE_SINGLE_16_THEME_ID,
  ANIM_SPRITE_SINGLE_THEME_ID,
  buildAnimatedSlots,
  buildAnimatedThemeClips,
  buildDefaultAnimatedSlots,
  extractAnimatedClipGroups,
  getRecommendedFpsForFrameCount,
  isAnimatedSpriteThemeId,
  planAnimatedBatchJobs,
  resolveAnimatedSlotsForGeneration,
} from "../src/config/animations.ts";
import {
  computeClipStabilization,
  computeFrameAlphaMetrics,
  computeRhythmFrameDelays,
  computeUniformPlacement,
  expandPlaybackSequence,
  gifPlaybackTiming,
  normalizeLineApngTiming,
} from "../src/lib/slicer/sprite-math.ts";

const builderSrc = fs.readFileSync(new URL("../src/lib/prompt/builder.ts", import.meta.url), "utf8");
const builderCompiled = ts.transpileModule(builderSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const builderMod = { exports: {} };
compileFunction(builderCompiled, ["require", "module", "exports"])(
  (id) => {
    assert.equal(id, "@/config/styles");
    return { STYLE_PRESETS, getStylePresetById };
  },
  builderMod,
  builderMod.exports
);
const { buildAnimatedSpritePrompt } = builderMod.exports;

function makeDiscFrame(w, h, cx, cy, r) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r * r) {
        const o = (y * w + x) * 4;
        rgba[o] = 240;
        rgba[o + 1] = 150;
        rgba[o + 2] = 60;
        rgba[o + 3] = 255;
      }
    }
  }
  return rgba;
}

test("curated animated action catalog has valid 4-frame and 9-frame beats", () => {
  assert.ok(ANIMATED_ACTION_PRESETS.length >= 16);
  const ids = new Set();
  for (const preset of ANIMATED_ACTION_PRESETS) {
    assert.equal(ids.has(preset.id), false, `Duplicate preset id ${preset.id}`);
    ids.add(preset.id);
    assert.equal(preset.frames4.length, 4);
    assert.equal(preset.frames9.length, 9);
    assert.ok(preset.defaultFps >= 4 && preset.defaultFps <= 16);
    assert.ok(preset.captionZh.length > 0 && preset.captionEn.length <= 12);
  }
  assert.equal(isAnimatedSpriteThemeId(ANIM_SPRITE_SINGLE_THEME_ID), true);
  assert.equal(isAnimatedSpriteThemeId(ANIM_SPRITE_QUAD_THEME_ID), true);
  assert.equal(isAnimatedSpriteThemeId("daily-essentials"), false);
});

test("buildAnimatedSpritePrompt produces locked-camera text-free prompts for single (3x3) and quad (4x4)", () => {
  const singleSlots = buildDefaultAnimatedSlots(ANIM_SPRITE_SINGLE_THEME_ID, "zh");
  const singlePrompt = buildAnimatedSpritePrompt({
    styleId: "chibi-handdrawn",
    gridSize: "3x3",
    layoutKind: "single",
    subjectDescription: "orange tabby cat",
    slots: singleSlots,
    referenceRoles: ["pet"],
  });
  assert.match(singlePrompt, /STRICTLY LOCKED CAMERA/);
  assert.match(singlePrompt, /NO TEXT/);
  assert.match(singlePrompt, /#FFFFFF/);
  assert.equal((singlePrompt.match(/Frame \d+\/9/g) || []).length, 9);

  const quadSlots = buildDefaultAnimatedSlots(ANIM_SPRITE_QUAD_THEME_ID, "zh");
  const quadPrompt = buildAnimatedSpritePrompt({
    styleId: "3d-blindbox",
    gridSize: "4x4",
    layoutKind: "quad",
    subjectDescription: "office shiba",
    slots: quadSlots,
    referenceRoles: [],
  });
  assert.match(quadPrompt, /4 independent looping sticker animations/);
  assert.equal((quadPrompt.match(/Frame \d+\/4/g) || []).length, 16);
  const groups = extractAnimatedClipGroups(ANIM_SPRITE_QUAD_THEME_ID, "4x4", quadSlots);
  assert.equal(groups.length, 4);
  assert.deepEqual(groups[1].cellIndices, [4, 5, 6, 7]);
});

test("custom animated actions sanitize input and expand into 4 or 9 beats", () => {
  const slots = buildAnimatedSlots({
    themeId: ANIM_SPRITE_SINGLE_THEME_ID,
    captionMode: "zh",
    clips: [{ actionId: "custom", customAction: '`"抱着奶茶蹦迪"\n<script>', caption: "干杯" }],
  });
  assert.equal(slots.length, 9);
  assert.equal(slots[0].customPose, "抱着奶茶蹦迪 script");
  assert.equal(slots[0].caption, "干杯");
  assert.match(slots[4].pose, /peak climax/i);

  const resolved = resolveAnimatedSlotsForGeneration({
    themeId: ANIM_SPRITE_SINGLE_THEME_ID,
    captionMode: "none",
    slots,
  });
  assert.equal(resolved.length, 9);
  assert.equal(resolved[0].caption, "");
  assert.equal(resolved[0].customPose, "抱着奶茶蹦迪 script");
});

test("cross-frame stabilization recovers synthetic pixel drift under centroid, bottom-center, and NCC modes", () => {
  const w = 128;
  const h = 128;
  // Frame 0 centered at (64, 68); Frame 1 drifted +10px X, -8px Y
  const f0 = makeDiscFrame(w, h, 64, 68, 26);
  const f1 = makeDiscFrame(w, h, 74, 60, 26);
  const metrics = [computeFrameAlphaMetrics(f0, w, h), computeFrameAlphaMetrics(f1, w, h)];

  const centroidPlan = computeClipStabilization(metrics, "centroid");
  assert.deepEqual(centroidPlan.transforms[0], { dx: 0, dy: 0 });
  assert.ok(Math.abs(centroidPlan.transforms[1].dx - -10) <= 1);
  assert.ok(Math.abs(centroidPlan.transforms[1].dy - 8) <= 1);

  const bottomPlan = computeClipStabilization(metrics, "bottom-center");
  assert.ok(Math.abs(bottomPlan.transforms[1].dx - -10) <= 1);
  assert.ok(Math.abs(bottomPlan.transforms[1].dy - 8) <= 1);

  const nccPlan = computeClipStabilization(metrics, "ncc");
  assert.ok(Math.abs(nccPlan.transforms[1].dx - -10) <= 3, `Expected NCC dx ~ -10, got ${nccPlan.transforms[1].dx}`);
  assert.ok(Math.abs(nccPlan.transforms[1].dy - 8) <= 3, `Expected NCC dy ~ 8, got ${nccPlan.transforms[1].dy}`);

  const placement = computeUniformPlacement(nccPlan.unionBounds, 240, 240, 14);
  assert.ok(placement.scale > 1);
});

test('body anchors correct camera jitter without erasing wrist travel or a vertical jump', () => {
  const mask = (dx, dy, hand) => {
    const rgba = new Uint8ClampedArray(128*128*4);
    for (let row=20; row<95; row++) for (let col=10; col<115; col++) {
      const body = col>=45 && col<80 && row>=44;
      const wrist = row>=28 && row<48 && col>=hand && col<hand+12;
      if (body || wrist) rgba[((row+dy)*128+col+dx)*4+3]=255;
    }
    return computeFrameAlphaMetrics(rgba,128,128);
  };
  const jitter = [[0,0],[4,-3],[-5,4],[2,1],[0,0]], hands=[24,36,55,72,24];
  const plan = computeClipStabilization(jitter.map(([dx,dy],id) => mask(dx,dy,hands[id])), 'torso');
  plan.transforms.forEach(({dx,dy},id) => {
    assert.ok(Math.abs(dx+jitter[id][0]) <= 2 && Math.abs(dy+jitter[id][1]) <= 2, `Shoulder jumped at ${id}: ${dx},${dy}`);
  });
  assert.ok(hands[3]+jitter[3][0]+plan.transforms[3].dx - hands[0] >= 46);
  const offsets=[0,-4,-8,-12,-16,-12,-8,-4,0];
  const jump=computeClipStabilization(offsets.map(dy => computeFrameAlphaMetrics(makeDiscFrame(128,128,64,68+dy,23),128,128)), 'horizontal');
  assert.ok(16-jump.transforms[4].dy >= 14);
  const group = extractAnimatedClipGroups(ANIM_SPRITE_SINGLE_THEME_ID,'3x3',buildAnimatedSlots({themeId:ANIM_SPRITE_SINGLE_THEME_ID,captionMode:'none',clips:[{actionId:'custom',customAction:'jump in place'}]}))[0];
  assert.equal(group.recommendedAlign,'horizontal');
});

test('opt-in storyboards bind ordered poses, loop direction and the actual peak to each clip', () => {
  const clips = ['wave-hi','nod-ok','jump straight up','throw confetti'].map((action,index) => index < 2 ? {actionId:action,caption:''} : {actionId:'custom',customAction:action,caption:''});
  const opts={themeId:ANIM_SPRITE_QUAD_THEME_ID,captionMode:'none',clips};
  const slots=buildAnimatedSlots({...opts,motionStoryboard:true});
  const groups=extractAnimatedClipGroups(opts.themeId,'4x4',slots);
  assert.deepEqual(groups.map(group => group.defaultLoopMode), ['pingpong','pingpong','loop','loop']);
  assert.deepEqual(groups.slice(0,3).map(group => group.recommendedAlign), ['torso','torso','horizontal']);
  assert.match(slots[3].pose,/wrist to 20 degrees/);
  assert.match(slots[7].pose,/head 16 degrees/);
  assert.match(slots[10].pose,/18%.*apex/);
  assert.deepEqual(groups.slice(0,3).map(group => group.peakFrame), [3,3,2]);
  assert.deepEqual(computeRhythmFrameDelays(4,5,true,{2:230},groups[0].peakFrame),[250,200,230,320]);
  assert.deepEqual(expandPlaybackSequence(4,'pingpong',[true,true,true,false]),[0,1,2,1]);
  const legacy=buildAnimatedSlots(opts);
  assert.ok(legacy.every(slot => slot.animStoryboard === undefined));
  assert.equal(extractAnimatedClipGroups(opts.themeId,'4x4',legacy)[3].defaultLoopMode,'pingpong');
  for (const [themeId, grid, count] of [[ANIM_SPRITE_DUAL_THEME_ID,'4x4',8],[ANIM_SPRITE_SINGLE_THEME_ID,'3x3',9],[ANIM_SPRITE_SINGLE_16_THEME_ID,'4x4',16]]) {
    const board=buildAnimatedSlots({themeId,captionMode:'none',clips,motionStoryboard:true});
    const angles=board.slice(0,count).map(slot => Number(slot.pose.match(/wrist to (-?\d+) degrees/)[1]));
    assert.ok(angles[1]>0 && angles.at(-1)<0 && angles.includes(0));
    assert.equal(extractAnimatedClipGroups(themeId,grid,board)[0].peakFrame,Math.round(count/4));
  }
});

test("playback sequence expansion and LINE APNG timing compliance", () => {
  assert.deepEqual(expandPlaybackSequence(2, 'loop', [false, false]), []);
  for (const sequence of [[], [0]]) assert.throws(() => normalizeLineApngTiming(sequence, [100]), /two frames/);
  const sequence = expandPlaybackSequence(16, 'pingpong');
  const cycle = normalizeLineApngTiming(sequence, Array(16).fill(125), [8]);
  assert.ok(cycle.sequence.includes(8) && cycle.sequence.includes(15));
  assert.deepEqual(cycle.sequence.slice(1), cycle.sequence.slice(1).reverse());
  assert.ok(cycle.sequence.every((value, pos) => Math.abs(value - cycle.sequence[(pos + 1) % cycle.sequence.length]) <= 2));
  assert.equal(cycle.delaysMs.reduce((sum, ms) => sum + ms, 0), 3750);
  const rounded = gifPlaybackTiming({ sequence: [0,1,2], delaysMs: [125,125,125], numPlays: 0, reasons: [] });
  assert.deepEqual(rounded.delaysMs, [130,120,130]);
  // 4-frame Ping-Pong -> 6 frames: [0, 1, 2, 3, 2, 1]
  assert.deepEqual(expandPlaybackSequence(4, "pingpong"), [0, 1, 2, 3, 2, 1]);
  // 9-frame Ping-Pong -> 16 frames
  assert.equal(expandPlaybackSequence(9, "pingpong").length, 16);
  // Skipping disabled frame #2
  assert.deepEqual(expandPlaybackSequence(4, "loop", [true, true, false, true]), [0, 1, 3]);

  // LINE APNG requires 5..20 frames and <= 4000ms total
  const lineFrom4 = normalizeLineApngTiming([0, 1, 2, 3], [120, 120, 120, 120]);
  assert.ok(lineFrom4.sequence.length >= 5 && lineFrom4.sequence.length <= 20);
  assert.ok(lineFrom4.numPlays >= 1 && lineFrom4.numPlays <= 4);
  assert.ok(lineFrom4.totalDurationMs <= 4000);

  // Extremely slow 24-frame sequence gets capped to <= 20 frames and <= 4000ms
  const longSeq = Array.from({ length: 24 }, (_, i) => i);
  const longDelays = Array.from({ length: 24 }, () => 350);
  const lineLong = normalizeLineApngTiming(longSeq, longDelays);
  assert.equal(lineLong.sequence.length, 20);
  assert.ok(lineLong.totalDurationMs <= 4000);
});

test("dual 2x8 and single 16-frame animated modes build proper prompts, comfortable FPS, and climax hold rhythm", () => {
  assert.equal(isAnimatedSpriteThemeId(ANIM_SPRITE_DUAL_THEME_ID), true);
  assert.equal(isAnimatedSpriteThemeId(ANIM_SPRITE_SINGLE_16_THEME_ID), true);

  // Dual 2x8
  const dualSlots = buildDefaultAnimatedSlots(ANIM_SPRITE_DUAL_THEME_ID, "zh");
  assert.equal(dualSlots.length, 16);
  const dualGroups = extractAnimatedClipGroups(ANIM_SPRITE_DUAL_THEME_ID, "4x4", dualSlots);
  assert.equal(dualGroups.length, 2);
  assert.deepEqual(dualGroups[0].cellIndices, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(dualGroups[1].cellIndices, [8, 9, 10, 11, 12, 13, 14, 15]);
  const dualPrompt = buildAnimatedSpritePrompt({
    styleId: "chibi-handdrawn",
    gridSize: "4x4",
    layoutKind: "dual",
    subjectDescription: "tabby cat",
    slots: dualSlots,
    referenceRoles: [],
  });
  assert.match(dualPrompt, /2 independent smooth 8-frame looping sticker animations/);
  assert.equal((dualPrompt.match(/Frame \d+\/8/g) || []).length, 16);

  // Single 16-frame
  const s16Slots = buildDefaultAnimatedSlots(ANIM_SPRITE_SINGLE_16_THEME_ID, "zh");
  assert.equal(s16Slots.length, 16);
  const s16Groups = extractAnimatedClipGroups(ANIM_SPRITE_SINGLE_16_THEME_ID, "4x4", s16Slots);
  assert.equal(s16Groups.length, 1);
  assert.equal(s16Groups[0].cellIndices.length, 16);
  const s16Prompt = buildAnimatedSpritePrompt({
    styleId: "3d-blindbox",
    gridSize: "4x4",
    layoutKind: "single-16",
    subjectDescription: "shiba",
    slots: s16Slots,
    referenceRoles: [],
  });
  assert.match(s16Prompt, /ultra-smooth, fluid 16-frame/);
  assert.equal((s16Prompt.match(/Frame \d+\/16/g) || []).length, 16);

  // Frame-count-aware comfortable FPS defaults (4-frame never blasts at 10 FPS)
  assert.ok(getRecommendedFpsForFrameCount(4, 10) <= 5);
  assert.ok(getRecommendedFpsForFrameCount(8, 8) >= 5 && getRecommendedFpsForFrameCount(8, 8) <= 7);
  assert.ok(getRecommendedFpsForFrameCount(16, 8) >= 7 && getRecommendedFpsForFrameCount(16, 8) <= 9);

  // Legacy 4-frame pack saved at 10 FPS auto-normalizes down to comfortable playback default
  const legacyQuad = buildDefaultAnimatedSlots(ANIM_SPRITE_QUAD_THEME_ID, "zh").map((s) => ({
    ...s,
    animFps: 10,
  }));
  const legacyGroups = extractAnimatedClipGroups(ANIM_SPRITE_QUAD_THEME_ID, "4x4", legacyQuad);
  assert.ok(legacyGroups[0].defaultFps <= 5);

  // Climax hold rhythm stretches frame 0 and peak frame while preserving explicit overrides
  const uniform = computeRhythmFrameDelays(8, 5, false);
  assert.deepEqual(uniform, [200, 200, 200, 200, 200, 200, 200, 200]);
  const rhythmic = computeRhythmFrameDelays(8, 5, true, { 2: 340 });
  assert.equal(rhythmic[0], 250); // 1.25x settle
  assert.equal(rhythmic[2], 340); // explicit override preserved
  assert.equal(rhythmic[4], 320); // 1.6x climax hold
});

test("animated theme packs and batch planner map user count + quality cleanly without grid jargon", () => {
  assert.ok(ANIMATED_THEME_PACKS.length >= 4);
  for (const theme of ANIMATED_THEME_PACKS) {
    assert.equal(theme.actionIds.length, 16);
    assert.equal(new Set(theme.actionIds).size, 16);
  }

  // 4 stickers @ smooth-8 -> 2 batches of anim-sprite-dual (2x8), 30 credits
  const clips4 = buildAnimatedThemeClips("anim-daily", 4, "zh", "smooth-8");
  assert.equal(clips4.length, 4);
  const plan4Smooth = planAnimatedBatchJobs({
    count: 4,
    quality: "smooth-8",
    captionMode: "zh",
    clips: clips4,
    cost3x3: 10,
    cost4x4: 15,
  });
  assert.equal(plan4Smooth.jobs.length, 2);
  assert.equal(plan4Smooth.totalCredits, 30);
  assert.equal(plan4Smooth.framesPerClip, 8);
  assert.equal(plan4Smooth.jobs[0].themeId, ANIM_SPRITE_DUAL_THEME_ID);
  assert.equal(plan4Smooth.jobs[0].slots.length, 16);

  // 16 stickers @ lite-4 -> 4 batches of anim-sprite-quad (4x4), 60 credits
  const clips16 = buildAnimatedThemeClips("anim-work", 16, "zh", "lite-4");
  const plan16Lite = planAnimatedBatchJobs({
    count: 16,
    quality: "lite-4",
    captionMode: "zh",
    clips: clips16,
    cost3x3: 10,
    cost4x4: 15,
  });
  assert.equal(plan16Lite.jobs.length, 4);
  assert.equal(plan16Lite.totalCredits, 60);
  assert.equal(plan16Lite.framesPerClip, 4);
  assert.equal(plan16Lite.jobs[0].themeId, ANIM_SPRITE_QUAD_THEME_ID);

  // 1 sticker @ smooth-8 -> 1 batch of anim-sprite-9 (3x3), 10 credits
  const plan1 = planAnimatedBatchJobs({
    count: 1,
    quality: "smooth-8",
    captionMode: "en",
    clips: buildAnimatedThemeClips("anim-love", 1, "en", "smooth-8"),
    cost3x3: 10,
    cost4x4: 15,
  });
  assert.equal(plan1.jobs.length, 1);
  assert.equal(plan1.totalCredits, 10);
  assert.equal(plan1.jobs[0].themeId, ANIM_SPRITE_SINGLE_THEME_ID);

  // 4 stickers @ ultra-16 -> 4 batches of anim-sprite-16, 60 credits
  const plan4Ultra = planAnimatedBatchJobs({
    count: 4,
    quality: "ultra-16",
    captionMode: "zh",
    clips: buildAnimatedThemeClips("anim-funny", 4, "zh", "ultra-16"),
    cost3x3: 10,
    cost4x4: 15,
  });
  assert.equal(plan4Ultra.jobs.length, 4);
  assert.equal(plan4Ultra.totalCredits, 60);
  assert.equal(plan4Ultra.jobs[0].themeId, ANIM_SPRITE_SINGLE_16_THEME_ID);

  // Unified 12-theme slot clip expands into smooth 8-frame beats with clean title extraction
  const themeSlots = buildAnimatedSlots({
    themeId: ANIM_SPRITE_DUAL_THEME_ID,
    captionMode: "zh",
    clips: [
      {
        actionId: "theme-slot",
        sourceThemeId: "cute-pet",
        sourceSlotIndex: 0,
        pose: "pawing eagerly at a food bowl with sparkling eyes",
        poseZh: "抱紧饭碗亮眼催干饭",
        caption: "干饭啦",
      },
      {
        actionId: "theme-slot",
        sourceThemeId: "gamer-squad",
        sourceSlotIndex: 0,
        pose: "wearing gaming headset waving excitedly at teammates",
        poseZh: "戴耳机兴奋招手喊上号",
        caption: "速来上号",
      },
    ],
  });
  assert.equal(themeSlots.length, 16);
  assert.equal(themeSlots[0].sourceThemeId, "cute-pet");
  assert.match(themeSlots[4].pose, /pawing eagerly at a food bowl/);
  const extracted = extractAnimatedClipGroups(ANIM_SPRITE_DUAL_THEME_ID, "4x4", themeSlots);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].titleZh, "干饭啦");
  assert.equal(extracted[1].titleZh, "速来上号");
});
