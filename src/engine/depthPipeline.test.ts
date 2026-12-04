import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyDepthBrushStroke,
  applyDepthContrast,
  applyFilmicHighlightRolloffLinear,
  buildLdiLayers,
  buildPresetComicPanels,
  computeBoundedDimensions,
  computeCameraRig,
  computeComicTourCamera,
  computeCoverCropTransform,
  computeDepthAwareBokehTapWeight,
  computeExportDimensions,
  depthBufferToGrayscaleRgba,
  depthBufferToHeatmapRgba,
  detectComicPanels,
  encodeDepthBufferToHalfFloat,
  float32ToHalfBits,
  guidedFilterDepth,
  halfBitsToFloat32,
  inpaintBackgroundPlate,
  linearChannelToSrgb,
  normalizeAiDepthBuffer,
  panelRectToWebGlUv,
  parseAndValidateSceneManifest,
  parseCropFocusX,
  resolveTargetAspect,
  softenDepthCliffs,
  srgbChannelToLinear,
  synthesizeDepthBuffer,
} from './depthPipeline';
import {
  buildDeterministicFrameTimestamps,
  computeVideoBitrate,
  MP4_CODEC_CANDIDATES,
} from './videoExporter';
import {
  analyzeImageColorStats,
  buildDepthProbeGrid,
  buildProbeGridSvg,
  fuseDepthWithSubjectMatte,
  parseInspectionTimeParam,
  updateInspectionTimeline,
} from './visionAnalysis';
import {
  buildDepthOccludedFallbackEffects,
  combineProceduralAndExternalMask,
  computeDepthCorridorWeight,
  computeDualPhaseFlowWeights,
  computeEffectMaskSignature,
  computeParticleLightBoost,
  computePuppetSwayInverseUv,
  computeSobelNormalFromDepth,
  computeSoftParticleDepthFade,
  computeSyncedSimTime,
  evaluateGodRayAngularField,
  extractSceneLightSources,
  layoutMaskOverlayLabels,
  MAX_PUPPET_SWAY_UV_DISP,
  packShaderEffectUniforms,
  parseSceneEffects,
  rasterizeEffectSpatialMask,
} from './effects/schema';
import { getCustomCanvasScript, listCustomCanvasScriptIds } from '../scenes/scripts/registry';
import {
  evaluateTwilightStreetWalkers,
  sampleStreetCenterline,
} from '../scenes/scripts/twilight-street-walkers';
import { dilateBinaryMask } from './neuralToolkit';

test('Dolly Zoom maintains constant frustum height at focal distance', () => {
  const baseDist = 3.2;
  const baseFov = 38;
  const baseHalfHeight = Math.tan((baseFov * Math.PI) / 360) * baseDist;

  for (const t of [0, 0.7, 1.5, 2.4, 3.8]) {
    const rig = computeCameraRig({
      preset: 'dolly-zoom',
      timeSec: t,
      amplitude: 0.8,
      pointerX: 0,
      pointerY: 0,
      exploded: false,
      baseFovDeg: baseFov,
      baseDistance: baseDist,
    });
    const currentDist = baseDist + rig.dollyZ;
    const currentHalfHeight = Math.tan((rig.fov * Math.PI) / 360) * currentDist;
    assert.ok(
      Math.abs(currentHalfHeight - baseHalfHeight) < 1e-4,
      `Dolly Zoom frustum height mismatch at t=${t}: got ${currentHalfHeight}, expected ${baseHalfHeight}`,
    );
  }
});

test('Exploded 3D view angles camera for side inspection', () => {
  const rig = computeCameraRig({
    preset: 'orbit',
    timeSec: 0,
    amplitude: 0.6,
    pointerX: 0,
    pointerY: 0,
    exploded: true,
  });
  assert.ok(rig.offsetX > 0.35, 'Exploded view should offset camera laterally to reveal Z-planes');
  assert.ok(rig.dollyZ > 0.3, 'Exploded view should pull back camera to frame separated layers');
});

test('Luma-gated polygon preserves bright background window behind dark easel', () => {
  const w = 40;
  const h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const isEasel = x >= 18 && x <= 22 && y >= 8 && y <= 34;
      rgba[i] = isEasel ? 25 : 245;
      rgba[i + 1] = isEasel ? 20 : 240;
      rgba[i + 2] = isEasel ? 18 : 225;
      rgba[i + 3] = 255;
    }
  }

  const depth = synthesizeDepthBuffer(rgba, w, h, {
    horizonY: 0.5,
    groundSlope: 0.2,
    edgeWeight: 0.04,
    regions: [
      {
        label: 'Window',
        layer: 'background',
        shape: 'rect',
        cx: 0.5,
        cy: 0.5,
        rx: 0.5,
        ry: 0.5,
        depth: 0.08,
        softness: 0.02,
      },
      {
        label: 'Dark Easel',
        layer: 'midground',
        shape: 'polygon',
        cx: 0.5,
        cy: 0.5,
        rx: 0.25,
        ry: 0.4,
        points: [
          [0.25, 0.15],
          [0.75, 0.15],
          [0.75, 0.9],
          [0.25, 0.9],
        ],
        depth: 0.68,
        softness: 0.02,
        lumaMax: 0.35,
      },
    ],
  });

  const easelDepth = depth[20 * w + 20];
  const windowRightBesideEasel = depth[20 * w + 26];
  assert.ok(
    easelDepth > 0.45 && windowRightBesideEasel < 0.22,
    `Dark easel (${easelDepth}) must pop forward while bright window beside it (${windowRightBesideEasel}) stays far background`,
  );
});

test('3-Channel RGB Guided Image Filter snaps coarse depth to luminance AND red/blue isoluminant edges', () => {
  const w = 32;
  const h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const coarseDepth = new Float32Array(w * h);

  // Isoluminant crimson red (200, 50, 50) on left vs cool teal (40, 125, 160) on right
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const isLeft = x < 16;
      rgba[i * 4] = isLeft ? 200 : 40;
      rgba[i * 4 + 1] = isLeft ? 50 : 125;
      rgba[i * 4 + 2] = isLeft ? 50 : 160;
      rgba[i * 4 + 3] = 255;
      coarseDepth[i] = x < 14 ? 0.9 : x > 18 ? 0.1 : 0.5;
    }
  }

  const refined = guidedFilterDepth(coarseDepth, rgba, w, h, 4, 0.002);
  const leftVal = refined[16 * w + 15];
  const rightVal = refined[16 * w + 16];
  assert.ok(
    leftVal > 0.6 && rightVal < 0.4 && leftVal - rightVal > 0.25,
    `RGB Guided filter should snap isoluminant crimson/teal edge cleanly (left=${leftVal.toFixed(3)}, right=${rightVal.toFixed(3)})`,
  );
});

test('Excess-green foliage gate separates green olive leaves from dark brown wall of identical luminance', () => {
  const w = 32;
  const h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const isLeaf = x >= 12 && x <= 19 && y >= 8 && y <= 24;
      rgba[i] = isLeaf ? 42 : 72;
      rgba[i + 1] = isLeaf ? 78 : 62;
      rgba[i + 2] = isLeaf ? 34 : 50;
      rgba[i + 3] = 255;
    }
  }

  const depth = synthesizeDepthBuffer(rgba, w, h, {
    horizonY: 0.5,
    groundSlope: 0.2,
    edgeWeight: 0.04,
    regions: [
      {
        label: 'Wall',
        layer: 'midground',
        shape: 'rect',
        cx: 0.5,
        cy: 0.5,
        rx: 0.5,
        ry: 0.5,
        depth: 0.35,
        softness: 0.02,
      },
      {
        label: 'Olive foliage',
        layer: 'foreground',
        shape: 'ellipse',
        cx: 0.5,
        cy: 0.5,
        rx: 0.4,
        ry: 0.4,
        depth: 0.92,
        softness: 0.03,
        lumaMax: 0.5,
        greenMin: 0.015,
      },
    ],
  });

  const leafDepth = depth[16 * w + 16];
  const wallDepth = depth[16 * w + 7];
  assert.ok(
    leafDepth > 0.72 && wallDepth < 0.45,
    `Green leaf (${leafDepth.toFixed(3)}) must pop forward while dark brown wall (${wallDepth.toFixed(3)}) stays midground`,
  );
});

test('Universal colorTarget with invertColorTarget separates arbitrary colored subject from known sky backdrop', () => {
  const w = 32;
  const h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Blue sky (110, 165, 230) everywhere; ochre mountaineer jacket (225, 145, 40) in center
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const isSubject = x >= 12 && x <= 19 && y >= 10 && y <= 22;
      rgba[i] = isSubject ? 225 : 110;
      rgba[i + 1] = isSubject ? 145 : 165;
      rgba[i + 2] = isSubject ? 40 : 230;
      rgba[i + 3] = 255;
    }
  }

  const depth = synthesizeDepthBuffer(rgba, w, h, {
    horizonY: 0.5,
    groundSlope: 0.1,
    edgeWeight: 0.04,
    regions: [
      {
        label: 'Sky',
        layer: 'background',
        shape: 'rect',
        cx: 0.5,
        cy: 0.5,
        rx: 0.5,
        ry: 0.5,
        depth: 0.1,
        softness: 0.02,
      },
      {
        label: 'Subject via background exclusion',
        layer: 'foreground',
        shape: 'rect',
        cx: 0.5,
        cy: 0.5,
        rx: 0.45,
        ry: 0.45,
        depth: 0.94,
        softness: 0.02,
        colorTarget: [110, 165, 230],
        colorTolerance: 0.25,
        invertColorTarget: true,
      },
    ],
  });

  const subjectDepth = depth[16 * w + 16];
  const skyBeside = depth[16 * w + 6];
  assert.ok(
    subjectDepth > 0.78 && skyBeside < 0.25,
    `Subject (${subjectDepth.toFixed(3)}) must isolate cleanly from excluded sky color (${skyBeside.toFixed(3)})`,
  );
});

test('LDI layer split + push-pull multipass inpaint fills occluded hole strictly with background color', () => {
  const w = 24;
  const h = 24;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const depth = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const inHero = x >= 9 && x <= 14 && y >= 9 && y <= 14;
      rgba[i * 4] = inHero ? 240 : 20;
      rgba[i * 4 + 1] = inHero ? 20 : 140;
      rgba[i * 4 + 2] = inHero ? 20 : 190;
      rgba[i * 4 + 3] = 255;
      depth[i] = inHero ? 0.95 : 0.12;
    }
  }

  const ldi = buildLdiLayers({
    rgba,
    depth,
    width: w,
    height: h,
    foregroundCut: 0.65,
    midgroundCut: 0.35,
    feather: 0.04,
    dilationPx: 1,
  });

  assert.ok(ldi.holePixelCount >= 36, 'Foreground square should generate disocclusion hole');
  const centerIdx = 12 * w + 12;
  assert.equal(ldi.foregroundRgba[centerIdx * 4 + 3], 255);
  assert.equal(ldi.backgroundRgba[centerIdx * 4 + 3], 0);

  const inpainted = inpaintBackgroundPlate({
    backgroundRgba: ldi.backgroundRgba,
    disocclusionMask: ldi.disocclusionMask,
    width: w,
    height: h,
    algorithm: 'multipass',
  });

  assert.equal(inpainted.filledPixels, ldi.holePixelCount);
  const filledR = inpainted.inpaintedRgba[centerIdx * 4];
  const filledG = inpainted.inpaintedRgba[centerIdx * 4 + 1];
  const filledB = inpainted.inpaintedRgba[centerIdx * 4 + 2];

  assert.ok(filledR < 40, `Foreground red should not bleed into background (got R=${filledR})`);
  assert.ok(Math.abs(filledG - 140) < 15);
  assert.ok(Math.abs(filledB - 190) < 15);
});

test('Depth brush stroke updates near/far values and contrast clamps safely', () => {
  const w = 20;
  const h = 20;
  const depth = new Float32Array(w * h).fill(0.5);

  applyDepthBrushStroke({
    depth,
    width: w,
    height: h,
    nx: 0.5,
    ny: 0.5,
    radiusNorm: 0.2,
    strength: 0.8,
    tool: 'near',
  });

  assert.ok(depth[10 * w + 10] > 0.65);
  assert.equal(depth[0], 0.5);

  applyDepthBrushStroke({
    depth,
    width: w,
    height: h,
    nx: 0.1,
    ny: 0.1,
    radiusNorm: 0.15,
    strength: 0.8,
    tool: 'far',
  });
  assert.ok(depth[2 * w + 2] < 0.4);

  const contrasted = applyDepthContrast(depth, 1.8);
  for (let i = 0; i < contrasted.length; i++) {
    assert.ok(contrasted[i] >= 0 && contrasted[i] <= 1);
  }

  const heat = depthBufferToHeatmapRgba(contrasted);
  const gray = depthBufferToGrayscaleRgba(contrasted);
  assert.equal(heat.length, w * h * 4);
  assert.equal(gray.length, w * h * 4);
});

test('All declarative scene manifests in src/scenes/*.json validate cleanly and reject malformed input', () => {
  const scenesDir = path.resolve(process.cwd(), 'src/scenes');
  const jsonFiles = fs.readdirSync(scenesDir).filter((f) => f.endsWith('.json'));
  assert.ok(
    jsonFiles.length >= 6,
    'Expected at least 6 declarative JSON scene manifests (including 9:16 vertical demo and 2-panel comic)',
  );

  const ids = new Set<string>();
  let comicPanelCount = 0;
  let comicDefaultMode: string | undefined;
  for (const file of jsonFiles) {
    const raw = JSON.parse(fs.readFileSync(path.join(scenesDir, file), 'utf8'));
    const res = parseAndValidateSceneManifest(raw);
    assert.equal(res.ok, true, `Manifest ${file} failed validation: ${!res.ok ? res.error : ''}`);
    if (res.ok) {
      assert.ok(!ids.has(res.manifest.id), `Duplicate scene id: ${res.manifest.id}`);
      ids.add(res.manifest.id);
      assert.ok(res.manifest.blueprint.regions.length > 0, `Manifest ${file} should define depth regions`);
      if (res.manifest.id === 'comic-midnight-express-9x16') {
        comicPanelCount = res.manifest.comicPanels?.length ?? 0;
        comicDefaultMode = res.manifest.defaultComicMode;
      }
    }
  }

  assert.ok(ids.has('twilight-balcony-9x16'), 'Expected default 9:16 vertical scene manifest twilight-balcony-9x16');
  assert.ok(ids.has('comic-midnight-express-9x16'), 'Expected 2-panel comic manifest comic-midnight-express-9x16');
  assert.equal(comicPanelCount, 2, 'Expected 2 comic panels on comic-midnight-express-9x16');
  assert.equal(comicDefaultMode, 'living-page', 'Expected defaultComicMode=living-page on comic manifest');

  const badRes = parseAndValidateSceneManifest({ id: '', title: 'Broken' });
  assert.equal(badRes.ok, false, 'Malformed manifest must be rejected cleanly');
});

test('computeBoundedDimensions bounds longest edge symmetrically for 9:16 portrait and 16:9 landscape', () => {
  const portrait = computeBoundedDimensions(1080, 1920, 320);
  assert.equal(portrait.width, 180);
  assert.equal(portrait.height, 320);

  const landscape = computeBoundedDimensions(1920, 1080, 320);
  assert.equal(landscape.width, 320);
  assert.equal(landscape.height, 180);

  const small = computeBoundedDimensions(200, 100, 320);
  assert.equal(small.width, 200);
  assert.equal(small.height, 100);
});

test('resolveTargetAspect and computeCoverCropTransform handle original, 9:16, 1:1, and 16:9 without distortion', () => {
  assert.equal(resolveTargetAspect('original', 0.5625), 0.5625);
  assert.ok(Math.abs(resolveTargetAspect('9:16', 1.777) - 9 / 16) < 1e-6);
  assert.equal(resolveTargetAspect('1:1', 1.777), 1);
  assert.ok(Math.abs(resolveTargetAspect('16:9', 0.5625) - 16 / 9) < 1e-6);

  // Same aspect -> identity
  const id = computeCoverCropTransform(9 / 16, 9 / 16);
  assert.ok(Math.abs(id.scaleX - 1) < 1e-5 && Math.abs(id.scaleY - 1) < 1e-5);
  assert.ok(Math.abs(id.offsetX) < 1e-5 && Math.abs(id.offsetY) < 1e-5);

  // 16:9 source cropped into 9:16 vertical -> horizontal center crop
  const wideToTall = computeCoverCropTransform(16 / 9, 9 / 16);
  assert.ok(wideToTall.scaleX < 0.35 && Math.abs(wideToTall.scaleY - 1) < 1e-5);
  assert.ok(Math.abs(wideToTall.offsetX * 2 + wideToTall.scaleX - 1) < 1e-5);

  // 9:16 source cropped into 16:9 landscape -> vertical center crop
  const tallToWide = computeCoverCropTransform(9 / 16, 16 / 9);
  assert.ok(Math.abs(tallToWide.scaleX - 1) < 1e-5 && tallToWide.scaleY < 0.35);
  assert.ok(Math.abs(tallToWide.offsetY * 2 + tallToWide.scaleY - 1) < 1e-5);
});

test('computeExportDimensions produces codec-safe even dimensions matching 9:16, 1:1, and 16:9', () => {
  const vertical = computeExportDimensions(9 / 16, 1280);
  assert.equal(vertical.width, 720);
  assert.equal(vertical.height, 1280);
  assert.equal(vertical.width % 2, 0);
  assert.equal(vertical.height % 2, 0);

  const square = computeExportDimensions(1, 1080);
  assert.equal(square.width, 1080);
  assert.equal(square.height, 1080);

  const horizontal = computeExportDimensions(16 / 9, 1280);
  assert.equal(horizontal.width, 1280);
  assert.equal(horizontal.height, 720);
});

test('normalizeAiDepthBuffer clamps outliers, lifts midground via gamma, and survives flat/NaN inputs', () => {
  const raw = new Float32Array(200);
  for (let i = 0; i < 200; i++) {
    raw[i] = i / 199;
  }
  raw[0] = -999; // extreme low outlier
  raw[199] = 999; // extreme high outlier

  const norm = normalizeAiDepthBuffer(raw, 20, 10);
  assert.equal(norm.length, 200);
  assert.ok(norm[100] > 0.55 && norm[100] < 0.72, `Midpoint should lift via 0.72 gamma, got ${norm[100]}`);
  for (let i = 0; i < norm.length; i++) {
    assert.ok(Number.isFinite(norm[i]) && norm[i] >= 0 && norm[i] <= 1);
  }

  // Flat / NaN safety
  const flat = normalizeAiDepthBuffer(new Float32Array([NaN, 5, 5, 5]), 2, 2);
  for (let i = 0; i < flat.length; i++) {
    assert.ok(Number.isFinite(flat[i]) && flat[i] >= 0 && flat[i] <= 1);
  }
});

test('softenDepthCliffs smooths extreme jumps while preserving flat surfaces', () => {
  const w = 16;
  const h = 16;
  const depth = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      depth[y * w + x] = x < 8 ? 0.05 : 0.95;
    }
  }
  const softened = softenDepthCliffs(depth, w, h, 2);
  // Far from cliff stays untouched
  assert.ok(Math.abs(softened[8 * w + 1] - 0.05) < 1e-4);
  assert.ok(Math.abs(softened[8 * w + 14] - 0.95) < 1e-4);
  // Right at cliff boundary is softened
  const jumpBefore = depth[8 * w + 8] - depth[8 * w + 7];
  const jumpAfter = softened[8 * w + 8] - softened[8 * w + 7];
  assert.ok(jumpAfter < jumpBefore, `Cliff jump should soften (${jumpAfter} < ${jumpBefore})`);
});

test('detectComicPanels finds 2-panel vertical white/black gutters, 2-panel horizontal split, and rejects single scenes', () => {
  const fillArtwork = (
    rgba: Uint8ClampedArray,
    w: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    seed: number,
  ) => {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const idx = (y * w + x) * 4;
        const checker = ((Math.floor(x / 6) + Math.floor(y / 6)) % 2) * 90;
        rgba[idx] = (45 + checker + ((x * 3 + seed) % 70)) % 240;
        rgba[idx + 1] = (55 + checker + ((y * 5 + seed) % 60)) % 240;
        rgba[idx + 2] = (70 + ((x + y + seed) % 85)) % 240;
        rgba[idx + 3] = 255;
      }
    }
  };

  // 1) 2-panel vertical comic with white outer border & white horizontal gutter
  const w = 120;
  const h = 200;
  const whiteComic = new Uint8ClampedArray(w * h * 4).fill(250);
  fillArtwork(whiteComic, w, 6, 8, 114, 96, 11);
  fillArtwork(whiteComic, w, 6, 104, 114, 192, 47);
  const resWhite = detectComicPanels(whiteComic, w, h);
  assert.equal(resWhite.detected, true, 'Should detect 2-panel vertical white-gutter comic');
  assert.equal(resWhite.orientation, 'vertical');
  assert.equal(resWhite.panels.length, 2);
  assert.ok(resWhite.panels[0].y + resWhite.panels[0].h < resWhite.panels[1].y);

  // 2) 2-panel vertical comic with pure black gutter
  const blackComic = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) blackComic[i * 4 + 3] = 255;
  fillArtwork(blackComic, w, 4, 4, 116, 94, 19);
  fillArtwork(blackComic, w, 4, 106, 116, 196, 83);
  const resBlack = detectComicPanels(blackComic, w, h);
  assert.equal(resBlack.detected, true, 'Should detect 2-panel vertical black-gutter comic');
  assert.equal(resBlack.panels.length, 2);

  // 3) 2-panel horizontal side-by-side comic
  const hw = 200;
  const hh = 120;
  const horizComic = new Uint8ClampedArray(hw * hh * 4).fill(245);
  fillArtwork(horizComic, hw, 6, 6, 94, 114, 7);
  fillArtwork(horizComic, hw, 106, 6, 194, 114, 61);
  const resHoriz = detectComicPanels(horizComic, hw, hh);
  assert.equal(resHoriz.detected, true, 'Should detect 2-panel horizontal side-by-side comic');
  assert.equal(resHoriz.orientation, 'horizontal');
  assert.equal(resHoriz.panels.length, 2);

  // 4) Single continuous textured scene -> must NOT falsely detect panels
  const single = new Uint8ClampedArray(w * h * 4);
  fillArtwork(single, w, 0, 0, w, h, 3);
  const resSingle = detectComicPanels(single, w, h);
  assert.equal(resSingle.detected, false, 'Single continuous scene must not trigger comic detection');
  assert.equal(resSingle.panels.length, 1);
});

test('buildPresetComicPanels generates clean non-overlapping split-2-v, split-2-h, and split-3-v layouts', () => {
  const v2 = buildPresetComicPanels('split-2-v', 0.42, 0.02);
  assert.equal(v2.length, 2);
  assert.ok(Math.abs(v2[0].h - 0.41) < 1e-4);
  assert.ok(Math.abs(v2[1].y - 0.43) < 1e-4);
  assert.ok(v2[0].y + v2[0].h < v2[1].y);

  const h2 = buildPresetComicPanels('split-2-h', 0.6, 0.02);
  assert.equal(h2.length, 2);
  assert.ok(h2[0].x + h2[0].w < h2[1].x);

  const v3 = buildPresetComicPanels('split-3-v', 0.5, 0.015);
  assert.equal(v3.length, 3);
  assert.ok(v3[0].y + v3[0].h < v3[1].y);
  assert.ok(v3[1].y + v3[1].h < v3[2].y);
});

test('panelRectToWebGlUv flips image-space Y to bottom-left WebGL UV accurately', () => {
  const [uMin, vMin, uMax, vMax] = panelRectToWebGlUv({
    id: 'p1',
    label: 'Кадр 1',
    x: 0.05,
    y: 0.0,
    w: 0.9,
    h: 0.48,
  });
  assert.ok(Math.abs(uMin - 0.05) < 1e-5);
  assert.ok(Math.abs(uMax - 0.95) < 1e-5);
  assert.ok(Math.abs(vMin - 0.52) < 1e-5);
  assert.ok(Math.abs(vMax - 1.0) < 1e-5);
});

test('computeComicTourCamera stays inside active panel UV bounds during hold, glides smoothly, and honors lockedPanelIndex', () => {
  const panels = [
    { id: 'panel-1', label: 'Кадр 1', x: 0.02, y: 0.02, w: 0.96, h: 0.46 },
    { id: 'panel-2', label: 'Кадр 2', x: 0.02, y: 0.52, w: 0.96, h: 0.46 },
  ];

  // Hold phase on panel 0 (t = 1.0s < holdSec=3.2s)
  const hold0 = computeComicTourCamera({
    panels,
    timeSec: 1.0,
    holdSec: 3.2,
    transitionSec: 0.8,
    sourceAspect: 9 / 16,
    targetAspect: 9 / 16,
  });
  const [uMin0, vMin0, uMax0, vMax0] = panelRectToWebGlUv(panels[0]);
  assert.equal(hold0.activePanelIndex, 0);
  assert.equal(hold0.transitionAlpha, 0);
  assert.ok(hold0.cropOffsetX >= uMin0 - 1e-5 && hold0.cropOffsetX + hold0.cropScaleX <= uMax0 + 1e-5);
  assert.ok(hold0.cropOffsetY >= vMin0 - 1e-5 && hold0.cropOffsetY + hold0.cropScaleY <= vMax0 + 1e-5);

  // Transition phase midpoint (t = 3.6s -> 50% between panel 0 and panel 1)
  const midTrans = computeComicTourCamera({
    panels,
    timeSec: 3.6,
    holdSec: 3.2,
    transitionSec: 0.8,
    sourceAspect: 9 / 16,
    targetAspect: 9 / 16,
  });
  assert.ok(midTrans.transitionAlpha > 0.3 && midTrans.transitionAlpha < 0.7);

  // Hold phase on panel 1 (t = 4.6s)
  const hold1 = computeComicTourCamera({
    panels,
    timeSec: 4.6,
    holdSec: 3.2,
    transitionSec: 0.8,
    sourceAspect: 9 / 16,
    targetAspect: 9 / 16,
  });
  const [uMin1, vMin1, uMax1, vMax1] = panelRectToWebGlUv(panels[1]);
  assert.equal(hold1.activePanelIndex, 1);
  assert.ok(hold1.cropOffsetX >= uMin1 - 1e-5 && hold1.cropOffsetX + hold1.cropScaleX <= uMax1 + 1e-5);
  assert.ok(hold1.cropOffsetY >= vMin1 - 1e-5 && hold1.cropOffsetY + hold1.cropScaleY <= vMax1 + 1e-5);

  // Locked panel index stays strictly locked on panel 1 even at t = 0.2s
  const locked = computeComicTourCamera({
    panels,
    timeSec: 0.2,
    holdSec: 3.2,
    transitionSec: 0.8,
    sourceAspect: 9 / 16,
    targetAspect: 9 / 16,
    lockedPanelIndex: 1,
  });
  assert.equal(locked.activePanelIndex, 1);
  assert.equal(locked.transitionAlpha, 0);
  assert.ok(locked.cropOffsetY >= vMin1 - 1e-5 && locked.cropOffsetY + locked.cropScaleY <= vMax1 + 1e-5);
});

test('Stage 3 videoExporter bitrate, deterministic frame schedule, and codec priority list are well-formed', () => {
  const verticalBitrate = computeVideoBitrate(720, 1280, 30);
  assert.ok(
    verticalBitrate >= 5_000_000 && verticalBitrate <= 9_000_000,
    `Expected social-grade bitrate for 720x1280@30fps, got ${verticalBitrate}`,
  );
  assert.equal(computeVideoBitrate(64, 64, 15), 2_500_000, 'Bitrate should clamp to safe floor');
  assert.equal(computeVideoBitrate(3840, 2160, 60), 12_000_000, 'Bitrate should clamp to safe ceiling');

  const schedule = buildDeterministicFrameTimestamps(4, 30);
  assert.equal(schedule.frameCount, 120);
  assert.equal(schedule.frameDurationUs, 33333);
  assert.equal(schedule.timestampsSec.length, 120);
  assert.equal(schedule.timestampsSec[0], 0);
  assert.ok(Math.abs(schedule.timestampsSec[119] - 119 / 30) < 1e-6);

  assert.ok(MP4_CODEC_CANDIDATES.length >= 3);
  assert.equal(MP4_CODEC_CANDIDATES[0].muxerCodec, 'avc', 'Must prioritize H.264 (AVC) first');
  assert.ok(
    MP4_CODEC_CANDIDATES.some((c) => c.muxerCodec === 'vp9'),
    'Must provide VP9-in-MP4 fallback for open-source Chromium builds',
  );
});

test('Manifest parser validates Stage 3 snow/embers atmosphere and lightRays/ambientSway bounds', () => {
  const valid = parseAndValidateSceneManifest({
    id: 'winter-test',
    title: 'Зимний тест',
    imageUrl: '/src/assets/images/test.jpg',
    defaultAtmosphere: 'snow',
    defaultLightRays: 0.45,
    defaultAmbientSway: 1.5, // should clamp to 1.0
    blueprint: {
      horizonY: 0.5,
      groundSlope: 0.3,
      edgeWeight: 0.05,
      regions: [
        {
          label: 'Bg',
          layer: 'background',
          shape: 'rect',
          cx: 0.5,
          cy: 0.5,
          rx: 0.5,
          ry: 0.5,
          depth: 0.2,
          softness: 0.05,
        },
      ],
    },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.manifest.defaultAtmosphere, 'snow');
    assert.equal(valid.manifest.defaultLightRays, 0.45);
    assert.equal(valid.manifest.defaultAmbientSway, 1);
  }
});

test('ISSUE-004 analyzeImageColorStats extracts black-level floor, dominant palette, and bright light spots', () => {
  const w = 120;
  const h = 120;
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      // Dark twilight shadow floor (bottom strip ~10%)
      if (y >= 108) {
        rgb[idx] = 12;
        rgb[idx + 1] = 16;
        rgb[idx + 2] = 26;
      } else if (Math.hypot(x - 24, y - 30) < 9) {
        // Warm glowing lantern around (0.20, 0.25)
        rgb[idx] = 252;
        rgb[idx + 1] = 214;
        rgb[idx + 2] = 120;
      } else {
        // Cool evening blue backdrop
        rgb[idx] = 36;
        rgb[idx + 1] = 64;
        rgb[idx + 2] = 112;
      }
    }
  }

  const stats = analyzeImageColorStats(rgb, w, h, 3);
  assert.ok(stats.blackLevel.luma < 0.12, `Expected dark shadow floor, got ${stats.blackLevel.luma}`);
  assert.equal(stats.blackLevel.hex, '#0c101a');
  assert.ok(stats.palette.length >= 2, 'Should extract multiple distinct color clusters');
  assert.ok(stats.palette[0].ratio > 0.5, 'Dominant twilight blue should lead palette');
  assert.ok(stats.brightSpots.length >= 1, 'Should detect warm lantern bright spot');
  const lantern = stats.brightSpots[0];
  assert.ok(
    Math.abs(lantern.x - 0.2) < 0.12 && Math.abs(lantern.y - 0.25) < 0.12,
    `Lantern peak should be near (0.20, 0.25), got (${lantern.x}, ${lantern.y})`,
  );
});

test('ISSUE-004 buildDepthProbeGrid and buildProbeGridSvg produce accurate cell depths and SVG coordinates', () => {
  const w = 80;
  const h = 100;
  const depth = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Far sky at top (0.1), midground in middle (0.5), close foreground at bottom (0.9)
      depth[y * w + x] = y < 30 ? 0.1 : y < 70 ? 0.5 : 0.9;
    }
  }

  const grid = buildDepthProbeGrid(depth, w, h, 4, 5);
  assert.equal(grid.cols, 4);
  assert.equal(grid.rows, 5);
  assert.equal(grid.cells.length, 20);
  const topCell = grid.cells[0];
  const bottomCell = grid.cells[grid.cells.length - 1];
  assert.ok(topCell.medianDepth <= 0.15, `Top cell should be far background, got ${topCell.medianDepth}`);
  assert.ok(bottomCell.medianDepth >= 0.85, `Bottom cell should be near foreground, got ${bottomCell.medianDepth}`);
  assert.equal(topCell.band, 'bg');
  assert.equal(bottomCell.band, 'fg');
  assert.ok(grid.suggestedCuts.midgroundCut < grid.suggestedCuts.foregroundCut);

  const dummyRgb = new Uint8Array(w * h * 3).fill(60);
  const colorStats = analyzeImageColorStats(dummyRgb, w, h, 3);
  const { svg, layout } = buildProbeGridSvg({
    width: w,
    height: h,
    probeGrid: grid,
    colorStats,
    title: 'unit-scene',
  });
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('unit-scene'));
  assert.ok(svg.includes('Black Floor'));
  assert.ok(svg.includes('0.90'));
  assert.ok(layout.totalWidth > w && layout.totalHeight > h);
});

test('ISSUE-004 fuseDepthWithSubjectMatte snaps blurry depth halo to crisp matte silhouette without losing interior relief', () => {
  const w = 64;
  const h = 64;
  const depth = new Float32Array(w * h);
  const matte = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const insideSubject = x >= 22 && x <= 42 && y >= 14 && y <= 50;
      matte[idx] = insideSubject ? 1 : 0;

      // Simulate blurry neural depth map: bleeds bright foreground depth 4px outside the true silhouette!
      const inBloatedHalo = x >= 18 && x <= 46 && y >= 10 && y <= 54;
      if (insideSubject) {
        // Interior 3D relief: slightly closer at center (0.92), slightly deeper toward side (0.82)
        depth[idx] = 0.82 + 0.1 * (1 - Math.abs(x - 32) / 10);
      } else if (inBloatedHalo) {
        depth[idx] = 0.72; // Unwanted bright halo leaking onto background sky
      } else {
        depth[idx] = 0.14; // True far background
      }
    }
  }

  const fused = fuseDepthWithSubjectMatte({ depth, matte, width: w, height: h, edgeHaloWidthPx: 6 });

  // Just outside the true subject edge (x=20, y=32): bloated 0.72 halo must snap sharply down toward 0.14 background!
  const outsideHaloBefore = depth[32 * w + 20];
  const outsideHaloAfter = fused[32 * w + 20];
  assert.ok(
    outsideHaloAfter < 0.25 && outsideHaloAfter < outsideHaloBefore - 0.45,
    `Expected halo outside matte to collapse toward background (before=${outsideHaloBefore}, after=${outsideHaloAfter})`,
  );

  // Inside the subject edge (x=24, y=32) & center (x=32, y=32): must remain strong foreground with interior relief intact
  const insideEdgeAfter = fused[32 * w + 24];
  const insideCenterAfter = fused[32 * w + 32];
  assert.ok(insideEdgeAfter > 0.8, `Subject interior edge must stay foreground, got ${insideEdgeAfter}`);
  assert.ok(insideCenterAfter > 0.9, `Subject center relief must remain intact, got ${insideCenterAfter}`);

  // Far background untouched
  assert.ok(Math.abs(fused[2 * w + 2] - 0.14) < 1e-4);
});

test('ISSUE-004 parseInspectionTimeParam parses valid ?t= timestamps and rejects malformed/negative values', () => {
  assert.equal(parseInspectionTimeParam('0'), 0);
  assert.equal(parseInspectionTimeParam('1.75'), 1.75);
  assert.equal(parseInspectionTimeParam('9999'), 3600);
  assert.equal(parseInspectionTimeParam(null), null);
  assert.equal(parseInspectionTimeParam(''), null);
  assert.equal(parseInspectionTimeParam('-0.5'), null);
  assert.equal(parseInspectionTimeParam('abc'), null);
});

test('ISSUE-005 parseSceneEffects validates all 5 VFX modules and rejects malformed layers cleanly', () => {
  const valid = parseSceneEffects([
    {
      id: 'fog-1',
      label: 'Valley Fog',
      type: 'volumetric-fog',
      depthRange: [0.02, 0.28],
      lightWrap: 0.5,
      blackLevel: '#03050a',
      grain: 0.03,
    },
    {
      id: 'rays-1',
      label: 'Sun Rays',
      type: 'god-rays',
      origin: [0.75, 0.2],
      depthRange: [0.0, 0.3],
      decay: 0.94,
    },
    {
      id: 'lamp-1',
      label: 'Lantern',
      type: 'point-light',
      origin: [0.16, 0.29],
      depthRange: [0.25, 0.7],
      normalStrength: 1.4,
      flicker: 0.25,
    },
    {
      id: 'flow-1',
      label: 'Cloud Flow',
      type: 'flow-motion',
      depthRange: [0.0, 0.2],
      polygon: [
        [0.1, 0.0],
        [0.9, 0.0],
        [0.9, 0.3],
        [0.1, 0.3],
      ],
      cycleSec: 6.0,
    },
    {
      id: 'pts-1',
      label: 'Embers',
      type: 'depth-particles',
      preset: 'embers',
      depthRange: [0.3, 0.6],
      emitter: { x: 0.16, y: 0.3, rx: 0.2, ry: 0.2 },
      softDepthFade: 0.08,
      lightBoost: 1.3,
    },
  ]);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.effects.length, 5);
    assert.equal(valid.effects[0].type, 'volumetric-fog');
    assert.equal(valid.effects[4].type, 'depth-particles');
  }

  // Reject unknown effect type
  assert.equal(
    parseSceneEffects([{ id: 'bad', type: 'lens-flare', depthRange: [0, 1] }]).ok,
    false,
  );
  // Reject missing depthRange
  assert.equal(
    parseSceneEffects([{ id: 'bad', type: 'volumetric-fog' }]).ok,
    false,
  );
  // Reject missing origin on god-rays / point-light
  assert.equal(
    parseSceneEffects([{ id: 'bad', type: 'god-rays', depthRange: [0, 0.4] }]).ok,
    false,
  );
  assert.equal(
    parseSceneEffects([{ id: 'bad', type: 'point-light', depthRange: [0.2, 0.8] }]).ok,
    false,
  );
  // Reject <3 vertex polygon
  assert.equal(
    parseSceneEffects([
      {
        id: 'bad-poly',
        type: 'flow-motion',
        depthRange: [0, 0.3],
        polygon: [
          [0.1, 0.1],
          [0.5, 0.5],
        ],
      },
    ]).ok,
    false,
  );
});

test('ISSUE-005 all 6 real scene manifests author valid Z-occluded effects[] stacks', () => {
  const scenesDir = path.resolve(process.cwd(), 'src/scenes');
  const jsonFiles = fs.readdirSync(scenesDir).filter((f) => f.endsWith('.json'));
  const observedTypes = new Set<string>();

  for (const file of jsonFiles) {
    const raw = JSON.parse(fs.readFileSync(path.join(scenesDir, file), 'utf8'));
    const res = parseAndValidateSceneManifest(raw);
    assert.equal(res.ok, true, `Manifest ${file} failed validation: ${!res.ok ? res.error : ''}`);
    if (res.ok) {
      assert.ok(
        res.manifest.effects && res.manifest.effects.length >= 2,
        `Expected authored effects[] stack in ${file}`,
      );
      for (const fx of res.manifest.effects) {
        observedTypes.add(fx.type);
        assert.ok(fx.depthRange[0] <= fx.depthRange[1]);
      }
    }
  }

  for (const requiredType of [
    'volumetric-fog',
    'god-rays',
    'point-light',
    'flow-motion',
    'depth-particles',
  ]) {
    assert.ok(
      observedTypes.has(requiredType),
      `Expected at least one manifest to showcase ${requiredType}`,
    );
  }
});

test('ISSUE-005 Z-occlusion corridor, Dual-Phase flow wrap, Sobel normal, Soft Depth Fade, and light boost math', () => {
  // 1) Depth corridor: valley fog [0.02..0.28] must be visible in valley (z=0.14) and 100% occluded on foreground girl (z=0.48)
  const inValley = computeDepthCorridorWeight(0.14, 0.02, 0.28, 0.05);
  const onGirl = computeDepthCorridorWeight(0.48, 0.02, 0.28, 0.05);
  assert.ok(inValley > 0.95, `Valley fog should be full strength in valley, got ${inValley}`);
  assert.equal(onGirl, 0, `Valley fog must be completely occluded on foreground subject (z=0.48), got ${onGirl}`);
  // Open end at 0 stays fully open for sky
  assert.equal(computeDepthCorridorWeight(0.0, 0.0, 0.3, 0.05), 1);

  // 2) Dual-Phase flow wrap: hides phase0 reset at t=0 (blendWeight=1) and phase1 reset at t=cycle/2 (blendWeight=0)
  const atStart = computeDualPhaseFlowWeights(0, 6.0);
  const atHalf = computeDualPhaseFlowWeights(3.0, 6.0);
  const atQuarter = computeDualPhaseFlowWeights(1.5, 6.0);
  assert.ok(Math.abs(atStart.blendWeight - 1.0) < 1e-6);
  assert.ok(Math.abs(atHalf.blendWeight - 0.0) < 1e-6);
  assert.ok(Math.abs(atQuarter.blendWeight - 0.5) < 1e-6);

  // 3) Sobel Depth-to-Normal: depth sloping up to the left -> normal tilts right (+X) and is unit length
  const n = computeSobelNormalFromDepth(0.8, 0.2, 0.5, 0.5, 1.5);
  assert.ok(n[0] > 0.5, `Expected positive X normal tilt, got ${n[0]}`);
  assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1.0) < 1e-6);

  // 4) Soft Particle Depth Fade: particle behind foreground (0.2 vs 0.5) fades to 0; in front (0.6 vs 0.2) is 1
  assert.equal(computeSoftParticleDepthFade(0.2, 0.5, 0.08), 0);
  assert.equal(computeSoftParticleDepthFade(0.6, 0.2, 0.08), 1);
  const midFade = computeSoftParticleDepthFade(0.47, 0.5, 0.08);
  assert.ok(midFade > 0.05 && midFade < 0.7, `Expected smooth fade near intersection, got ${midFade}`);

  // 5) Particle Light Boost: near lantern boosts strongly, far away returns 0 boost
  const lights = [
    { u: 0.16, v: 0.71, radius: 0.32, intensity: 0.9, color: [1.0, 0.75, 0.4] as [number, number, number] },
  ];
  const nearLantern = computeParticleLightBoost(0.18, 0.7, lights, 1.4);
  const farCorner = computeParticleLightBoost(0.92, 0.1, lights, 1.4);
  assert.ok(nearLantern.boost > 0.8, `Expected strong boost near lantern, got ${nearLantern.boost}`);
  assert.equal(farCorner.boost, 0);
});

test('ISSUE-005 spatial mask rasterizer, uniform packer, fallback compiler, and synced sim-time parity', () => {
  // Polygon rasterization (comic window box [0.3..0.7] x [0.2..0.5])
  const polyMask = rasterizeEffectSpatialMask(
    {
      id: 'win',
      label: 'Window',
      depthRange: [0, 0.5],
      polygon: [
        [0.3, 0.2],
        [0.7, 0.2],
        [0.7, 0.5],
        [0.3, 0.5],
      ],
      polygonFeather: 0.02,
    },
    64,
    64,
  );
  const insideVal = polyMask[Math.floor(0.35 * 64) * 64 + Math.floor(0.5 * 64)];
  const outsideVal = polyMask[Math.floor(0.8 * 64) * 64 + Math.floor(0.1 * 64)];
  assert.ok(insideVal > 240, `Window interior should be white, got ${insideVal}`);
  assert.equal(outsideVal, 0, `Outside window polygon must be 0, got ${outsideVal}`);

  // Emitter rasterization
  const emMask = rasterizeEffectSpatialMask(
    {
      id: 'em',
      label: 'Lantern Emitter',
      depthRange: [0.2, 0.6],
      emitter: { x: 0.2, y: 0.3, rx: 0.12, ry: 0.12, feather: 0.5 },
    },
    64,
    64,
  );
  assert.ok(emMask[Math.floor(0.3 * 64) * 64 + Math.floor(0.2 * 64)] > 240);
  assert.equal(emMask[Math.floor(0.85 * 64) * 64 + Math.floor(0.85 * 64)], 0);

  // Uniform packing + light source extraction + depth-occluded fallback
  const fallback = buildDepthOccludedFallbackEffects({
    atmosphere: 'mist',
    lightRays: 0.5,
    ambientSway: 0.3,
    foregroundCut: 0.7,
    midgroundCut: 0.35,
  });
  assert.ok(fallback.length === 3);
  const packed = packShaderEffectUniforms(fallback);
  assert.equal(packed.count, 3);
  assert.ok(packed.lightSources.length >= 1);
  assert.equal(extractSceneLightSources(fallback).length, packed.lightSources.length);

  // Time-sync parity (?t=1.5 vs deterministic MP4 frame t=1.5 at speed=1.4)
  assert.ok(Math.abs(computeSyncedSimTime(1.5, 1.4) - 2.1) < 1e-6);
  assert.equal(computeSyncedSimTime(-3, 1.0), 0);
});

test('ISSUE-005 buildProbeGridSvg staggers closely spaced bright-spot labels without collision', () => {
  const w = 180;
  const h = 320;
  const depth = new Float32Array(w * h).fill(0.4);
  const grid = buildDepthProbeGrid(depth, w, h, 4, 5);
  const { svg } = buildProbeGridSvg({
    width: w,
    height: h,
    probeGrid: grid,
    colorStats: {
      meanLuma: 0.25,
      blackLevel: { rgb: [4, 6, 10], hex: '#04060a', luma: 0.02 },
      palette: [{ rgb: [30, 50, 80], hex: '#1e3250', ratio: 1, luma: 0.18, role: 'shadow' }],
      brightSpots: [
        { x: 0.60, y: 0.25, luma: 0.96, hex: '#ffe5a8' },
        { x: 0.66, y: 0.25, luma: 0.94, hex: '#dce9ff' },
      ],
    },
    title: 'collision-test',
  });

  // Extract L1 and L2 text coordinates and verify their bounding boxes don't overlap
  const m1 = svg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>L1\(/);
  const m2 = svg.match(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>L2\(/);
  assert.ok(m1 && m2, 'Expected both L1 and L2 labels in probe grid SVG');
  if (m1 && m2) {
    const x1 = Number(m1[1]);
    const y1 = Number(m1[2]);
    const x2 = Number(m2[1]);
    const y2 = Number(m2[2]);
    const separatedVertically = Math.abs(y1 - y2) >= 13;
    const separatedHorizontally = Math.abs(x1 - x2) >= 62;
    assert.ok(
      separatedVertically || separatedHorizontally,
      `Expected L1(${x1},${y1}) and L2(${x2},${y2}) to stagger without overlap`,
    );
  }
});

test('ISSUE-006 evaluateGodRayAngularField has zero horizontal branch-cut seam across negative X axis', () => {
  for (const rayCount of [5, 7, 11]) {
    for (const timeSec of [0, 1.2, 3.7]) {
      const above = evaluateGodRayAngularField(-0.35, 1e-4, rayCount, timeSec, 0.35);
      const below = evaluateGodRayAngularField(-0.35, -1e-4, rayCount, timeSec, 0.35);
      assert.ok(
        Math.abs(above.shafts - below.shafts) < 0.005,
        `Expected continuous shafts across dy=±1e-4 (rayCount=${rayCount}, t=${timeSec}): ${above.shafts} vs ${below.shafts}`,
      );
      assert.ok(
        Math.abs(above.shimmer - below.shimmer) < 0.005,
        `Expected continuous shimmer across dy=±1e-4: ${above.shimmer} vs ${below.shimmer}`,
      );
      assert.ok(
        Math.abs(above.combined - below.combined) < 0.005,
        `Expected continuous combined god-ray field across negative X axis`,
      );
    }
  }
});

test('ISSUE-006 layoutMaskOverlayLabels keeps long Cyrillic badges inside narrow 9:16 matte without clipping or overlap', () => {
  const narrowItems = [
    { key: 'a', text: '[RAYS] Закатные лучи сквозь облака · z:0.00–0.28', rawLeft: 78, rawTop: 22, colorCls: '' },
    { key: 'b', text: '[FLOW] Медленный дрейф облаков · z:0.00–0.24', rawLeft: 84, rawTop: 24, colorCls: '' },
    { key: 'c', text: '[LIGHT] Тёплый фонарь на балконе · z:0.25–0.72', rawLeft: 18, rawTop: 29, colorCls: '' },
    { key: 'd', text: '[FOG] Туман в долине за героиней · z:0.02–0.28', rawLeft: 62, rawTop: 55, colorCls: '' },
    { key: 'e', text: '[PTS] Искры у балконного фонаря · z:0.22–0.66', rawLeft: 16, rawTop: 31, colorCls: '' },
    { key: 'f', text: '[PTS] Сумеречная пыль в долине · z:0.06–0.32', rawLeft: 86, rawTop: 57, colorCls: '' },
  ];

  const placed = layoutMaskOverlayLabels(narrowItems, 290, 515, 72);
  assert.equal(placed.length, narrowItems.length);

  for (const box of placed) {
    assert.ok(box.estWidthPct <= 72.01, `Badge width exceeded 72% cap: ${box.estWidthPct}`);
    assert.ok(box.x0 >= 16.5, `Badge ${box.key} collided with left axis ticks: x0=${box.x0}`);
    assert.ok(box.x1 <= 98.0, `Badge ${box.key} clipped past right matte edge: x1=${box.x1}`);
    assert.ok(box.y0 >= 8.0 && box.y1 <= 88.0, `Badge ${box.key} overlapped header/footer legend: [${box.y0}, ${box.y1}]`);
  }

  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i];
      const b = placed[j];
      const overlaps = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      assert.equal(overlaps, false, `Badges ${a.key} and ${b.key} overlapped on narrow 9:16 matte`);
    }
  }

  // Dense 10-badge scenario matching twilight-balcony-9x16 (2 blueprint regions + 8 VFX layers including SWAY & CANVAS)
  const denseTen = [
    ...narrowItems,
    { key: 'g', text: 'Дальние горы и сумеречное небо · z=0.08', rawLeft: 65, rawTop: 22, colorCls: '' },
    { key: 'h', text: '[SWAY] Покачивание фонаря на балконе · z:0.24–0.56', rawLeft: 16, rawTop: 30, colorCls: '' },
    { key: 'i', text: 'Балкон и героиня на переднем плане · z=0.78', rawLeft: 28, rawTop: 55, colorCls: '' },
    { key: 'j', text: '[CANVAS] Прохожие на нижней улице · z:0.04–0.27', rawLeft: 70, rawTop: 77, colorCls: '' },
  ];
  const placedDense = layoutMaskOverlayLabels(denseTen, 286, 508, 72);
  assert.equal(placedDense.length, 10);
  for (let i = 0; i < placedDense.length; i++) {
    for (let j = i + 1; j < placedDense.length; j++) {
      const a = placedDense[i];
      const b = placedDense[j];
      const overlaps = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      assert.equal(
        overlaps,
        false,
        `Dense 10-badge overlap between ${a.key} ([${a.y0.toFixed(1)},${a.y1.toFixed(1)}]) and ${b.key} ([${b.y0.toFixed(1)},${b.y1.toFixed(1)}])`,
      );
    }
  }
});

test('ISSUE-006 computeEffectMaskSignature ignores opacity trim changes and invalidates on spatial mask edits', () => {
  const baseShader = {
    id: 'olive-breeze',
    label: 'Olive breeze',
    type: 'flow-motion' as const,
    depthRange: [0.35, 0.96] as [number, number],
    maskUrl: '/src/assets/images/botanical_atelier_mask_olive.png',
    opacity: 0.65,
  };
  const trimmedOpacity = { ...baseShader, opacity: 0.25 };
  const changedMask = { ...baseShader, maskUrl: '/src/assets/images/other.png' };

  assert.equal(
    computeEffectMaskSignature([baseShader], []),
    computeEffectMaskSignature([trimmedOpacity], []),
    'Opacity trim must not trigger RGBA mask atlas rebuild',
  );
  assert.notEqual(
    computeEffectMaskSignature([baseShader], []),
    computeEffectMaskSignature([changedMask], []),
    'Spatial mask change must invalidate mask atlas signature',
  );
});

test('ISSUE-006 all manifest depthMapUrl and maskUrl assets exist on disk and upgraded scenes pass calibration checks', () => {
  const scenesDir = path.resolve(process.cwd(), 'src/scenes');
  const jsonFiles = fs.readdirSync(scenesDir).filter((f) => f.endsWith('.json'));

  let sawAtelierOliveMask = false;
  let sawKyotoBridgeLantern = false;
  let sawBalconyFusedDepth = false;

  for (const file of jsonFiles) {
    const raw = JSON.parse(fs.readFileSync(path.join(scenesDir, file), 'utf8'));
    const res = parseAndValidateSceneManifest(raw);
    assert.equal(res.ok, true, `Manifest ${file} failed validation`);
    if (!res.ok) continue;

    if (res.manifest.depthMapUrl) {
      const diskPath = path.resolve(process.cwd(), res.manifest.depthMapUrl.replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing depthMapUrl asset for ${file}: ${res.manifest.depthMapUrl}`);
      assert.ok(fs.statSync(diskPath).size > 1000, `Empty depthMapUrl asset: ${res.manifest.depthMapUrl}`);
    }

    for (const fx of res.manifest.effects ?? []) {
      if (fx.maskUrl) {
        const diskPath = path.resolve(process.cwd(), fx.maskUrl.replace(/^\//, ''));
        assert.ok(fs.existsSync(diskPath), `Missing maskUrl asset in ${file}/${fx.id}: ${fx.maskUrl}`);
        assert.ok(fs.statSync(diskPath).size > 500, `Empty maskUrl asset: ${fx.maskUrl}`);
      }
      if (res.manifest.id === 'botanical-atelier' && fx.maskUrl?.includes('botanical_atelier_mask_olive.png')) {
        sawAtelierOliveMask = true;
      }
      if (res.manifest.id === 'kyoto-shrine' && fx.type === 'point-light' && fx.id === 'kyoto-bridge-lantern') {
        assert.ok(Math.abs(fx.origin[0] - 0.643) < 0.03 && Math.abs(fx.origin[1] - 0.618) < 0.03);
        sawKyotoBridgeLantern = true;
      }
    }

    if (res.manifest.id === 'twilight-balcony-9x16') {
      sawBalconyFusedDepth = Boolean(res.manifest.depthMapUrl?.includes('twilight_balcony_depth_fused.png'));
    }
  }

  assert.equal(sawBalconyFusedDepth, true, 'Expected twilight-balcony-9x16 to use RMBG-fused ONNX depth map');
  assert.equal(sawAtelierOliveMask, true, 'Expected botanical-atelier to use SlimSAM olive maskUrl');
  assert.equal(sawKyotoBridgeLantern, true, 'Expected kyoto-shrine to anchor warm glow on lit bridge lantern');
});

test('ISSUE-007 parseSceneEffects validates custom-canvas and puppet-sway layers and rejects malformed configs', () => {
  const valid = parseSceneEffects([
    {
      id: 'walkers-1',
      label: 'Street Walkers',
      type: 'custom-canvas',
      scriptId: 'twilight-street-walkers',
      depthRange: [0.04, 0.27],
      resolution: 1200, // should clamp to 768
      params: { count: 5, pace: 1.0 },
    },
    {
      id: 'lantern-1',
      label: 'Lantern Sway',
      type: 'puppet-sway',
      mode: 'pendulum',
      pivot: [0.155, 0.218],
      amplitudeDeg: 35, // should clamp to 18
      swayPx: 120, // should clamp to 48
      frequency: 0.26,
      depthRange: [0.24, 0.56],
      maskUrl: '/src/assets/images/twilight_balcony_mask_lantern.png',
    },
  ]);

  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.effects.length, 2);
    const canvasFx = valid.effects[0];
    const swayFx = valid.effects[1];
    assert.equal(canvasFx.type, 'custom-canvas');
    if (canvasFx.type === 'custom-canvas') {
      assert.equal(canvasFx.scriptId, 'twilight-street-walkers');
      assert.equal(canvasFx.resolution, 768, 'custom-canvas resolution must clamp to <= 768px');
      assert.equal(canvasFx.blendMode, 'normal');
    }
    assert.equal(swayFx.type, 'puppet-sway');
    if (swayFx.type === 'puppet-sway') {
      assert.equal(swayFx.mode, 'pendulum');
      assert.equal(swayFx.amplitudeDeg, 18, 'puppet-sway amplitudeDeg must clamp to <= 18');
      assert.equal(swayFx.swayPx, 48, 'puppet-sway swayPx must clamp to <= 48');
    }

    // packShaderEffectUniforms includes puppet-sway (typeCode=5) and excludes custom-canvas
    const packed = packShaderEffectUniforms(valid.effects);
    assert.equal(packed.count, 1);
    assert.equal(packed.meta[0][0], 5);
    assert.ok(Math.abs(packed.param1[0][0] - 0.155) < 1e-6);
    assert.ok(Math.abs(packed.param1[0][1] - (1 - 0.218)) < 1e-6);
  }

  // Reject malformed custom-canvas / puppet-sway
  assert.equal(
    parseSceneEffects([{ id: 'bad-c1', type: 'custom-canvas', depthRange: [0, 0.5] }]).ok,
    false,
    'Missing scriptId must fail',
  );
  assert.equal(
    parseSceneEffects([
      { id: 'bad-c2', type: 'custom-canvas', scriptId: 'ok', depthRange: [0, 0.5], params: [1, 2] },
    ]).ok,
    false,
    'Array params must fail',
  );
  assert.equal(
    parseSceneEffects([{ id: 'bad-s1', type: 'puppet-sway', mode: 'pendulum', depthRange: [0.2, 0.6] }]).ok,
    false,
    'Missing pivot must fail',
  );
  assert.equal(
    parseSceneEffects([
      { id: 'bad-s2', type: 'puppet-sway', mode: 'spin', pivot: [0.5, 0.5], depthRange: [0.2, 0.6] },
    ]).ok,
    false,
    'Unknown puppet-sway mode must fail',
  );
});

test('ISSUE-007 computePuppetSwayInverseUv pins pivot at zero displacement and bounds all modes safely', () => {
  const pivot: [number, number] = [0.155, 0.782]; // WebGL UV (v = 1 - 0.218)

  for (const mode of ['pendulum', 'bend', 'breathe'] as const) {
    for (const timeSec of [0.6, 2.4, 4.8]) {
      const atPivot = computePuppetSwayInverseUv({
        uv: pivot,
        pivot,
        aspect: 9 / 16,
        mode,
        amplitudeDeg: 3.0,
        swayPx: 6,
        frequency: 0.26,
        phase: 0.55,
        timeSec,
      });
      assert.ok(
        atPivot.dispMagnitude < 1e-7,
        `Mode ${mode} at t=${timeSec} must have 0 displacement at pivot, got ${atPivot.dispMagnitude}`,
      );

      // Far point must stay strictly bounded by MAX_PUPPET_SWAY_UV_DISP even at extreme amplitude
      const extreme = computePuppetSwayInverseUv({
        uv: [0.85, 0.05],
        pivot,
        aspect: 9 / 16,
        mode,
        amplitudeDeg: 18,
        swayPx: 48,
        frequency: 0.26,
        phase: 0.55,
        timeSec,
      });
      assert.ok(
        extreme.dispMagnitude <= MAX_PUPPET_SWAY_UV_DISP + 1e-6,
        `Mode ${mode} exceeded MAX_PUPPET_SWAY_UV_DISP: ${extreme.dispMagnitude}`,
      );
    }
  }

  // Pendulum above hook (v > pivot.v + 0.02) stays pinned at 0; below hook swings smoothly with time
  const aboveHook = computePuppetSwayInverseUv({
    uv: [0.155, 0.84],
    pivot,
    aspect: 9 / 16,
    mode: 'pendulum',
    amplitudeDeg: 2.3,
    frequency: 0.26,
    phase: 0.55,
    timeSec: 0.6,
  });
  assert.ok(aboveHook.dispMagnitude < 1e-6, `Above pendulum hook must not move, got ${aboveHook.dispMagnitude}`);

  const tasselT06 = computePuppetSwayInverseUv({
    uv: [0.155, 0.64],
    pivot,
    aspect: 9 / 16,
    mode: 'pendulum',
    amplitudeDeg: 2.3,
    frequency: 0.26,
    phase: 0.55,
    timeSec: 0.6,
  });
  const tasselT24 = computePuppetSwayInverseUv({
    uv: [0.155, 0.64],
    pivot,
    aspect: 9 / 16,
    mode: 'pendulum',
    amplitudeDeg: 2.3,
    frequency: 0.26,
    phase: 0.55,
    timeSec: 2.4,
  });
  assert.ok(tasselT06.dispMagnitude > 0.001, 'Lantern tassel should visibly sway at t=0.6');
  assert.ok(
    Math.abs(tasselT06.dispUv[0] - tasselT24.dispUv[0]) > 0.003,
    `Lantern sway should swing across opposite sides between t=0.6 (${tasselT06.dispUv[0]}) and t=2.4 (${tasselT24.dispUv[0]})`,
  );
});

test('ISSUE-007 twilight-street-walkers script registry and deterministic perspective trajectories', () => {
  assert.ok(listCustomCanvasScriptIds().includes('twilight-street-walkers'));
  assert.equal(typeof getCustomCanvasScript('twilight-street-walkers'), 'function');
  assert.equal(getCustomCanvasScript('nonexistent-script'), null);

  // Spline bounds remain strictly along the lower cobblestone street corridor
  for (const s of [0, 0.25, 0.5, 0.75, 1]) {
    const pt = sampleStreetCenterline(s);
    assert.ok(pt.x >= 0.60 && pt.x <= 0.82, `Centerline x out of street bounds at s=${s}: ${pt.x}`);
    assert.ok(pt.y >= 0.55 && pt.y <= 0.97, `Centerline y out of street bounds at s=${s}: ${pt.y}`);
  }

  // Exact determinism for repeated evaluation at the same timestamp
  const pA = evaluateTwilightStreetWalkers(2.4, { count: 5, pace: 1.0, scale: 1.0 });
  const pB = evaluateTwilightStreetWalkers(2.4, { count: 5, pace: 1.0, scale: 1.0 });
  assert.deepEqual(pA, pB, 'Walker poses must be strictly deterministic for identical simTimeSec');
  assert.equal(pA.length, 5);

  // Back-to-front Y ordering & perspective scaling (lower y => taller silhouette)
  for (let i = 1; i < pA.length; i++) {
    assert.ok(pA[i].y >= pA[i - 1].y, 'Walkers must be sorted back-to-front by Y');
  }
  const farWalker = pA[0];
  const nearWalker = pA[pA.length - 1];
  assert.ok(
    nearWalker.heightNorm > farWalker.heightNorm * 1.4,
    `Near street walker (${nearWalker.heightNorm}) must scale larger than far alley walker (${farWalker.heightNorm})`,
  );

  // Motion across t=0.6 -> t=2.4 -> t=4.8 moves walkers measurably along the street
  const p06 = evaluateTwilightStreetWalkers(0.6);
  const p48 = evaluateTwilightStreetWalkers(4.8);
  const w0At06 = p06.find((w) => w.id === 0)!;
  const w0At48 = p48.find((w) => w.id === 0)!;
  assert.ok(
    Math.hypot(w0At48.x - w0At06.x, w0At48.y - w0At06.y) > 0.03,
    'Walker 0 must visibly advance along the street between t=0.6s and t=4.8s',
  );
});

test('ISSUE-007 flagship showcase is strictly scoped to twilight-balcony-9x16 with 8 valid layers', () => {
  const scenesDir = path.resolve(process.cwd(), 'src/scenes');
  const jsonFiles = fs.readdirSync(scenesDir).filter((f) => f.endsWith('.json'));

  for (const file of jsonFiles) {
    const raw = JSON.parse(fs.readFileSync(path.join(scenesDir, file), 'utf8'));
    const res = parseAndValidateSceneManifest(raw);
    assert.equal(res.ok, true, `Manifest ${file} failed validation`);
    if (!res.ok) continue;

    const effects = res.manifest.effects ?? [];
    if (res.manifest.id === 'twilight-balcony-9x16') {
      assert.equal(effects.length, 8, 'twilight-balcony-9x16 must author 8 Z-occluded VFX layers');
      const sway = effects.find((fx) => fx.type === 'puppet-sway');
      const canvas = effects.find((fx) => fx.type === 'custom-canvas');
      assert.ok(sway && sway.type === 'puppet-sway', 'Expected lantern puppet-sway layer on twilight-balcony-9x16');
      assert.ok(canvas && canvas.type === 'custom-canvas', 'Expected street-walkers custom-canvas layer on twilight-balcony-9x16');
      if (canvas && canvas.type === 'custom-canvas') {
        assert.ok(
          getCustomCanvasScript(canvas.scriptId),
          `Registered custom-canvas script missing for ${canvas.scriptId}`,
        );
      }
      if (sway && sway.type === 'puppet-sway') {
        assert.equal(sway.maskUrl, '/src/assets/images/twilight_balcony_mask_lantern.png');
        assert.ok(fs.existsSync(path.resolve(process.cwd(), sway.maskUrl.replace(/^\//, ''))));
      }
    } else {
      const hasNewModules = effects.some(
        (fx) => fx.type === 'custom-canvas' || fx.type === 'puppet-sway',
      );
      assert.equal(
        hasNewModules,
        false,
        `Other scene ${file} must remain untouched by ISSUE-007 showcase`,
      );
    }
  }
});

test('ISSUE-007 combineProceduralAndExternalMask fails closed to zero mask when maskUrl fails to load', () => {
  const fullWhite = new Uint8Array([255, 255, 255, 255]);
  const partialExt = new Uint8Array([0, 255, 128, 0]);

  // No maskUrl -> keeps procedural mask intact
  assert.deepEqual(Array.from(combineProceduralAndExternalMask(fullWhite, null, false)), [255, 255, 255, 255]);

  // maskUrl specified & loaded -> multiplies procedural * external cleanly
  assert.deepEqual(Array.from(combineProceduralAndExternalMask(fullWhite, partialExt, true)), [0, 255, 128, 0]);

  // maskUrl specified & failed to load (null / 404) -> MUST fail closed to all-zeros (never full-frame white!)
  assert.deepEqual(Array.from(combineProceduralAndExternalMask(fullWhite, null, true)), [0, 0, 0, 0]);
});

test('ISSUE-008 IEEE-754 HalfFloat R16F depth encoder preserves 10+ bit precision, monotonicity, and flipY', () => {
  const samples = [0, 0.001, 0.05, 0.1234, 0.36, 0.5, 0.6812, 0.875, 0.999, 1.0];
  let prev = -1;
  for (const val of samples) {
    const bits = float32ToHalfBits(val);
    const decoded = halfBitsToFloat32(bits);
    assert.ok(
      Math.abs(decoded - val) < 0.001,
      `HalfFloat error too large for ${val}: got ${decoded}`,
    );
    assert.ok(decoded >= prev, `HalfFloat must preserve monotonic ordering (${decoded} < ${prev})`);
    prev = decoded;
  }

  // Verify 2x2 flipY layout for WebGL DataTexture upload
  const depth = new Float32Array([0.1, 0.2, 0.8, 0.9]);
  const flipped = encodeDepthBufferToHalfFloat(depth, 2, 2, true);
  assert.equal(flipped.length, 4);
  assert.ok(Math.abs(halfBitsToFloat32(flipped[0]) - 0.8) < 0.002);
  assert.ok(Math.abs(halfBitsToFloat32(flipped[1]) - 0.9) < 0.002);
  assert.ok(Math.abs(halfBitsToFloat32(flipped[2]) - 0.1) < 0.002);
  assert.ok(Math.abs(halfBitsToFloat32(flipped[3]) - 0.2) < 0.002);
});

test('ISSUE-008 IEC sRGB<->Linear roundtrip and C1 Filmic HDR highlight rolloff preserve graded midtones', () => {
  for (const c of [0, 0.02, 0.04045, 0.18, 0.5, 0.78, 1.0]) {
    const lin = srgbChannelToLinear(c);
    const back = linearChannelToSrgb(lin);
    assert.ok(
      Math.abs(back - c) < 1e-5,
      `sRGB->Linear->sRGB mismatch at ${c}: got ${back}`,
    );
  }

  // Exact identity below Filmic knee (0.68 linear ~ 0.84 sRGB) -> zero darkening of graded plate!
  const mid = applyFilmicHighlightRolloffLinear(0.12, 0.35, 0.64);
  assert.ok(Math.abs(mid[0] - 0.12) < 1e-6);
  assert.ok(Math.abs(mid[1] - 0.35) < 1e-6);
  assert.ok(Math.abs(mid[2] - 0.64) < 1e-6);

  // HDR lantern peak [2.8, 1.4, 0.4] compresses smoothly into [0..1] with warm highlight desaturation
  const hdr = applyFilmicHighlightRolloffLinear(2.8, 1.4, 0.4);
  for (const ch of hdr) {
    assert.ok(ch >= 0 && ch <= 1.0, `Filmic HDR output must remain <= 1.0, got ${ch}`);
  }
  assert.ok(hdr[0] > 0.72 && hdr[0] < 1.0, `Bright HDR peak should compress smoothly, got ${hdr[0]}`);
  assert.ok(linearChannelToSrgb(hdr[0]) > 0.86, 'Compressed HDR peak should encode to bright sRGB highlight');
  assert.ok(hdr[2] > 0.2, 'Strong HDR peak should desaturate gently toward incandescent white');
  assert.ok(hdr[0] >= hdr[1] && hdr[1] >= hdr[2], 'Filmic rolloff must preserve hue ordering');
});

test('ISSUE-008 Depth-Aware Gather Bokeh prevents sharp foreground bleed and background leak', () => {
  // Background pixel (z=0.12, coc=0.6) sampling in-focus foreground subject (z=0.78, coc=0.01) -> MUST be 0!
  const sharpFgOntoBg = computeDepthAwareBokehTapWeight(0.12, 0.6, 0.78, 0.01);
  assert.equal(
    sharpFgOntoBg,
    0,
    `In-focus foreground must not bleed onto blurry background, got weight=${sharpFgOntoBg}`,
  );

  // In-focus foreground pixel (z=0.78, coc=0.01) sampling blurry background (z=0.12, coc=0.6) -> MUST be 0!
  const bgOntoSharpFg = computeDepthAwareBokehTapWeight(0.78, 0.01, 0.12, 0.6);
  assert.equal(
    bgOntoSharpFg,
    0,
    `Blurry background must not bleed onto in-focus foreground, got weight=${bgOntoSharpFg}`,
  );

  // Same-plane background tap -> full weight = 1.0
  const samePlane = computeDepthAwareBokehTapWeight(0.14, 0.55, 0.15, 0.54);
  assert.equal(samePlane, 1.0);

  // Out-of-focus foreground (z=0.92, coc=0.5) over background (z=0.12, coc=0.5) -> naturally bleeds softly
  const blurryFgOverBg = computeDepthAwareBokehTapWeight(0.12, 0.5, 0.92, 0.5);
  assert.ok(blurryFgOverBg > 0.7, `Blurry foreground should softly overlap background, got ${blurryFgOverBg}`);
});

test('ISSUE-008 normalMapUrl manifest support, point-light shadow/specular param3 packing, and LaMa mask dilation', () => {
  const balconyRaw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/scenes/00-vertical-twilight-balcony.json'), 'utf8'),
  );
  const parsed = parseAndValidateSceneManifest(balconyRaw);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.manifest.cleanPlateUrl, '/src/assets/images/twilight_balcony_cleanplate_lama.png');
    assert.equal(parsed.manifest.normalMapUrl, '/src/assets/images/twilight_balcony_normals.png');
    assert.ok(fs.existsSync(path.resolve(process.cwd(), parsed.manifest.cleanPlateUrl.replace(/^\//, ''))));
    assert.ok(fs.existsSync(path.resolve(process.cwd(), parsed.manifest.normalMapUrl.replace(/^\//, ''))));

    const packed = packShaderEffectUniforms(parsed.manifest.effects ?? []);
    const lanternIdx = packed.shaderLayers.findIndex((fx) => fx.id === 'balcony-lantern-glow');
    assert.ok(lanternIdx >= 0, 'Expected balcony-lantern-glow in packed shader layers');
    const p3 = packed.param3[lanternIdx];
    assert.ok(Math.abs(p3[0] - 0.52) < 1e-5, `Expected shadowStrength=0.52 in param3.x, got ${p3[0]}`);
    assert.ok(Math.abs(p3[1] - 0.055) < 1e-5, `Expected shadowSoftness=0.055 in param3.y, got ${p3[1]}`);
    assert.ok(Math.abs(p3[2] - 0.34) < 1e-5, `Expected specularStrength=0.34 in param3.z, got ${p3[2]}`);
  }

  // dilateBinaryMask expands single center pixel by exact Chebyshev radius
  const mask = new Uint8Array(9 * 9);
  mask[4 * 9 + 4] = 255;
  const dilated = dilateBinaryMask(mask, 9, 9, 2);
  let count = 0;
  for (const v of dilated) if (v > 127) count++;
  assert.equal(count, 25, 'Radius-2 box dilation of 1 pixel must produce 5x5 = 25 pixels');
  assert.equal(dilated[0], 0);
  assert.equal(dilated[2 * 9 + 2], 255);
});



test('portrait crop focus centers the chosen source coordinate and clamps at image edges', () => {
  const src = 16 / 9;
  const dst = 9 / 16;
  const centered = computeCoverCropTransform(src, dst);
  const shifted = computeCoverCropTransform(src, dst, 0.62);
  assert.equal(shifted.scaleX, centered.scaleX);
  assert.equal(shifted.offsetX + shifted.scaleX * 0.5, 0.62);
  assert.equal(computeCoverCropTransform(src, dst, 0).offsetX, 0);
  assert.equal(computeCoverCropTransform(src, dst, 1).offsetX + shifted.scaleX, 1);
  assert.deepEqual(computeCoverCropTransform(src, src, 0.62), computeCoverCropTransform(src, src));
  assert.deepEqual(computeCoverCropTransform(dst, src, 0.62), computeCoverCropTransform(dst, src));
  assert.equal(parseCropFocusX('0.62'), 0.62);
  assert.equal(parseCropFocusX('0'), 0);
  assert.equal(parseCropFocusX('1'), 1);
  for (const bad of [null, '', 'wat', '-1', '1.1', 'Infinity', '0x1']) {
    assert.equal(parseCropFocusX(bad), null);
  }
});

test('inspection timeline expands without wrapping and keeps the expanded range after seeking back', () => {
  assert.deepEqual(updateInspectionTimeline(0, 0), { currentSec: 0, maxSec: 8 });
  assert.deepEqual(updateInspectionTimeline(8, 8), { currentSec: 8, maxSec: 8 });
  assert.deepEqual(updateInspectionTimeline(8, 9.25), { currentSec: 9.25, maxSec: 16 });
  assert.deepEqual(updateInspectionTimeline(16, 2), { currentSec: 2, maxSec: 16 });
  assert.deepEqual(updateInspectionTimeline(16, 3605), { currentSec: 3600, maxSec: 3600 });
  assert.deepEqual(updateInspectionTimeline(0, NaN), { currentSec: 0, maxSec: 8 });
});
