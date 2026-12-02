# Engineering Worklog

> **Newest entries at the top.** Never rewrite past entries; prepend follow-ups as a new entry.
> **Hard Cap (`<300` lines):** When this file exceeds ~300 lines, move the older bottom half into `docs/archive/WORKLOG-YYYY-MM.md`, keeping the newest ~5–8 entries here.

---

## [2026-12-01] SOTA 2.5D VFX Compositing (Items 1–4) & Local CPU ONNX Model Upgrade (`ISSUE-008`)

- **Trigger / Goal:** Implement 4 SOTA upgrades (1. Local LaMa neural clean-plate inpainting, 2. Linear HDR compositing + C1 Filmic highlight rolloff + 16-bit `R16F` depth buffer, 3. MoGe-2 neural surface normals + screen-space shadow raymarching + Blinn-Phong specular on `point-light`, 4. 12-tap Golden-Angle Spiral Depth-Aware Gather Bokeh with foreground-bleed guard) while auditing sandbox hardware and upgrading local CPU ONNX models (deferring item 5 3DGS/Mesh for separate discussion).
- **Hardware Probe:** 4 CPU cores (x86_64 AVX2/FMA), 12 GiB RAM, no GPU, 194 GiB disk free -> ideal for local quantized/fp16 ONNX models via `onnxruntime-node` + `@huggingface/transformers`.
- **Changes Made:**
  - **Local ONNX Toolkit (`src/engine/neuralToolkit.ts`, `depthService.ts`, `visionService.ts`, `server.ts`, `scripts/`):**
    - Upgraded primary depth estimator to **`onnx-community/depth-anything-v2-base` (`q8`, 768px edge, auto-fallback `small`)**.
    - Added **`src/engine/neuralToolkit.ts`**: **LaMa** (`opencv/inpainting_lama` 512px FFC ONNX, ~13–18s CPU, composited seamlessly onto untouched HD background) and **MoGe-2 ViT-S** surface normals (`Ruicheng/moge-2-vits-normal-onnx`, ~5.6–10s CPU, OpenCV -> OpenGL `+X/+Y/+Z` normal map).
    - Added optional Pro **`onnx-community/BiRefNet_lite-ONNX`** (`fp16`) subject matting in `visionService.ts` & `scripts/extract-mask.ts --engine birefnet`.
    - Exposed `POST /api/inpaint-plate` and `POST /api/estimate-normals` (`allowFilePath: false` enforced) in `server.ts`, plus CLI scripts `npm run inpaint-plate` (`scripts/inpaint-plate.ts`) and `npm run estimate-normals` (`scripts/estimate-normals.ts`).
  - **Linear HDR, 16-Bit `R16F` Depth, Neural Normals/Shadows & Gather Bokeh:**
    - Added pure helpers in **`src/engine/depthPipeline.ts`**: `float32ToHalfBits`, `halfBitsToFloat32`, `encodeDepthBufferToHalfFloat`, `srgbChannelToLinear`, `linearChannelToSrgb`, `applyFilmicHighlightRolloffLinear`, `computeDepthAwareBokehTapWeight`, plus `normalMapUrl` manifest validation.
    - Upgraded **`src/engine/effects/glslModules.ts`** & **`src/engine/shaders.ts`**: full Linear HDR pipeline (`srgbToLinear` -> linear VFX -> C1 Filmic knee `0.68` -> `linearToSrgb`), hybrid `uNormalMap` + 16-bit Sobel normal lighting, Blinn-Phong specular, 14-step depth-aware screen-space shadow raymarching (`uFxParam3`), `?overlay=normals` diagnostic mode (`uOverlayMode = 5`), and 12-tap Golden-Angle Spiral Depth-Aware Gather Bokeh with linear highlight bloom.
    - Wired 16-bit `R16F` `THREE.DataTexture` (`RedFormat`/`HalfFloatType`), `THREE.NoColorSpace` raw sRGB uploads (`renderer.toneMapping = THREE.NoToneMapping`), `uNormalMap` lifecycle, and `uFxParam3` into **`src/components/ParallaxViewport.tsx`**, **`src/engine/imageProcessor.ts`** (`MAX_PROC_DIM = 480`, fixed `buildHighResBackgroundPlate` to preserve supplied HD Clean Plates without overwriting midground occluders), **`src/App.tsx`**, and **`src/components/BottomDock.tsx`** (`Нейро-фон (LaMa)`, `AI Нормали`, `Нормали`).
  - **Flagship Assets (`00-vertical-twilight-balcony.json`):** Generated **`twilight_balcony_cleanplate_lama.png`** (`--fg-cut 0.34`, girl/balcony cleanly removed into twilight valley) and **`twilight_balcony_normals.png`** (verified OpenGL `+X/+Y/+Z` normal axes), plus `shadowStrength: 0.52`, `shadowSoftness: 0.055`, `specularStrength: 0.34` on `balcony-lantern-glow`.
- **Rejected Approaches / Bugs Caught During Visual Check:**
  - Initial `--fg-cut 0.68` left the girl (`z ≈ 0.48–0.58`) unmasked in LaMa; lowering to `--fg-cut 0.34` cleanly removed all foreground & midground balcony occluders.
  - Playwright Exploded 3D check (`verify_sota_ldi.png`) caught `buildHighResBackgroundPlate` pasting original `sourceCanvas` midground pixels back over `cleanPlateCanvas` where `depth < foregroundCut`; fixed to return `cleanPlateCanvas` directly when `algorithm !== 'none'`, eliminating the double-girl ghost (`verify_sota_ldi_fixed.png`).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **42/42 passed**.
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Live HTTP API smoke (`GET /api/vision-status`, `POST /api/estimate-normals`, `POST /api/inpaint-plate`, security `400` on `/etc/passwd`) -> **all passed**.
  - Playwright live captures (`1280×860`, after dev server restart): `verify_sota_after_fixed.png`, `verify_sota_before.png`, `verify_sota_normals.png`, `verify_sota_ldi_fixed.png` -> **0 console errors, 0 warnings, `data-has-normals="1"`**.

---

## [2026-11-28] Fix Balcony Sway Leak: Restore Lantern SlimSAM Mask & Fail-Closed `maskUrl` Loading (`ISSUE-007`)

- **Trigger / Goal:** User reported that on `twilight-balcony-9x16`, the whole balcony swayed along with the hanging lantern.
- **Root Cause:** `src/assets/images/twilight_balcony_mask_lantern.png` was absent from disk after container restart, and `buildSingleLayerMask` in `src/engine/effects/maskAtlas.ts` failed **open** (`if (!ext) return procedural;` -> 100% all-white mask when no `rect`/`polygon` was present), while `ParallaxViewport.tsx` also bound all-white `identityMaskTex` before async mask atlases loaded—causing `GLSL_FX_PUPPET_SWAY` to swing the entire balcony within `depthRange [0.24, 0.56]`.
- **Changes Made:**
  - Regenerated `src/assets/images/twilight_balcony_mask_lantern.png` via local ONNX `extract-mask --mode sam` (`IoU=0.9302`, strict lantern+tassel bbox `[0.108, 0.207, 0.203, 0.377]`, 0% balcony/pillar/bracket).
  - Added fail-closed `combineProceduralAndExternalMask` in `src/engine/effects/schema.ts` and wired it + `createEmptyMaskTexture()` in `src/engine/effects/maskAtlas.ts` and `src/components/ParallaxViewport.tsx` (both initial mount and async atlas rebuilds fail closed to zero mask).
  - Added a tight safety `rect` (`[0.09, 0.205, 0.135, 0.195]`) alongside `maskUrl` on `lantern-sway` in `src/scenes/00-vertical-twilight-balcony.json` and a unit test in `src/engine/depthPipeline.test.ts` (`38/38` tests).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` (`38/38` pass), `npm run lint` (`0` errors), `npm run build` (clean).
  - Playwright pixel-diff isolation (`lantern-sway` ON vs OFF at `t=0.6` and `t=2.4` after dev server restart): `changedBboxNorm = [0.096, 0.215, 0.192, 0.326]`, **`outsideLanternPx = 0`** across the entire 9:16 portrait, `0` console errors.

---

## [2026-11-26] Extensible Story-Life VFX: `custom-canvas` Actors & `puppet-sway` Anchored Motion (`ISSUE-007`)

- **Trigger / Goal:** Add two zero-dependency engine extension slots (`custom-canvas` Z-occluded scripted Canvas2D layers and `puppet-sway` anchored pendulum/bend/breathe GLSL deformation) so bespoke story-life animations can be authored cleanly per scene, showcased **strictly on `src/scenes/00-vertical-twilight-balcony.json` (`twilight-balcony-9x16`) only** without modifying the other 5 scene manifests.
- **Changes Made:**
  - **Engine & Shaders (`custom-canvas` + `puppet-sway`):**
    - Extended **`src/engine/types.ts`** and **`src/engine/effects/schema.ts`** (`CustomCanvasEffect`, `PuppetSwayEffect`, `MAX_CUSTOM_CANVAS_LAYERS = 2`, `MAX_PUPPET_SWAY_UV_DISP = 0.045`, `computePuppetSwayInverseUv`, `computeEffectMaskSignature` including `customCanvasLayers`, and dense 10-badge `layoutMaskOverlayLabels`).
    - Extended **`src/engine/effects/maskAtlas.ts`** to pack `customCanvasMaskTex` alongside `shaderMaskTex0/1` and `particleMaskTex`.
    - Added `GLSL_FX_PUPPET_SWAY` (`applyPuppetSway` with `0` displacement at `pivot`, bounded UV warp, strict spatial mask + `depthRange` gating, and outward vacated-side clean background infill) and `GLSL_FX_CUSTOM_CANVAS` (`applyCustomCanvasLayers` inside the POM `else` branch for exact parallax lock, `uDepthMap` Z-occlusion, and comic-gutter protection) in **`src/engine/effects/glslModules.ts`** & **`src/engine/shaders.ts`**.
    - Added static script registry **`src/scenes/scripts/types.ts`**, **`src/scenes/scripts/registry.ts`** (pure Node test safe), and deterministic actor script **`src/scenes/scripts/twilight-street-walkers.ts`** (`sampleStreetCenterline`, `evaluateTwilightStreetWalkers`, `drawTwilightStreetWalkers`).
    - Wired offscreen `<= 768px` Canvas2D -> `THREE.CanvasTexture` lifecycle (proper disposal on unmount and `resetCustomCanvasSlots` on scene switch), `?overlay=masks` `[SWAY]` pivot reticle + `[CANVAS]` street polygon, and updated Director's Monitor framing in **`src/components/ParallaxViewport.tsx`** and **`src/components/BottomDock.tsx`** (`Холст`/`Маятник` badges, eye toggles, intensity sliders, 3-row inspector height).
  - **Flagship Showcase (`src/scenes/00-vertical-twilight-balcony.json` ONLY):**
    - Extracted SlimSAM lantern mask **`src/assets/images/twilight_balcony_mask_lantern.png`** (`x ∈ [0.108, 0.201]`, `y ∈ [0.207, 0.377]`) and calibrated `lantern-sway` (`pivot: [0.155, 0.218]`, `±2.3°`, `depthRange: [0.24, 0.56]`).
    - Calibrated `street-walkers` (`twilight-street-walkers`, `depthRange: [0.04, 0.27]`) against pixel depths of `twilight_balcony_depth_fused.png` (cobblestones `z ≈ 0.07–0.235` vs balcony railing `z ≥ 0.424` and girl `z ≥ 0.494`).
  - **Tests & Docs:** Added 4 `ISSUE-007` unit test suites + 10-badge narrow `9:16` collision assertion in **`src/engine/depthPipeline.test.ts`** (`37/37` tests); updated `SCENE_WORKFLOW.md`, `docs/CONTEXT.md`, and `docs/ISSUES.md` (`ISSUE-007` -> `fixed-pending-review`).
- **Rejected Approaches:**
  - Initial `street-walkers` `depthRange: [0.04, 0.23]` slightly softened lower-street silhouettes where cobblestone depth reached `0.235`; raised far-cut safely to `0.27` while maintaining a `0.15+` depth safety buffer below the railing (`0.424`).
  - Round 1 Playwright inspection caught `[CANVAS]` overlapping `[FOG]` in `?overlay=masks` on narrow `9:16` with 10 badges and Row 3 of the 8-layer FX Inspector vertically clipped by `max-h-[126px]`; fixed in Round 2 via dense-mode `layoutMaskOverlayLabels` (`rawItems.length >= 8` tighter `boxH`/`padY` + full-range closest-slot fallback), `max-h-[154px]` dock grid, and adjusted `isMonitorTab` framing (`targetFrameY: 0.192`, `marginH: 0.555`).
- **Blast Radius & Unverified Risks:** Verified all 6 scene manifests parse cleanly and only `00-vertical-twilight-balcony.json` carries `custom-canvas` / `puppet-sway`; verified multi-timestamp frames (`t=0.6`, `t=2.4`, `t=4.8`), `?fx=0` bypass, `?overlay=masks` (10 badges, `0` overlaps), interactive eye-toggles (`8/8` -> `6/8` -> `Сбросить слои` -> `8/8`), and 2× magnified zoom crops of the swaying lantern and walking street silhouettes. `[ ] Not checked`: full 4-second WebCodecs MP4 encode run inside Round 2 (deterministic `renderDeterministicFrame` shares the exact same `computeSyncedSimTime` + Canvas2D update path verified via `?t=`).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **37/37 passed**.
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Playwright Round 1 & Round 2 (`1440×900`, after dev server restart): `s7-r1-zoom-lantern.png`, `s7-r1-zoom-street.png`, `s7-r2-monitor-t06.png`, `s7-r2-masks.png`, `s7-r2-dock0-t48.png` -> **0 console errors, 0 warnings**.

---

## [2026-11-25] Review Sign-Off (`ISSUE-006` Verified) & Scoped `ISSUE-007` (`custom-canvas` + `puppet-sway`)

- **Trigger / Goal:** Completed senior QA review of `ISSUE-006` (`33/33` tests, `tsc --noEmit`, `vite build`, 8 live Playwright checks confirming Director's Monitor, zero `god-rays` seam on `botanical-atelier`, accurate Kyoto lantern origins, unclipped `9:16` `?overlay=masks`, and SlimSAM `maskUrl`). User approved `ISSUE-006` -> `verified` and requested a focused `ISSUE-007` adding `custom-canvas` (Z-occluded Canvas2D procedural actors) and `puppet-sway` (anchored SlimSAM pendulum/bend warp), showcased **strictly on `00-vertical-twilight-balcony.json` only** (walking street silhouettes below the balcony + gently swaying hanging lantern).
- **Changes Made:** Updated `docs/ISSUES.md` (`ISSUE-006` -> `verified`; queued `ISSUE-007` as `open` with exact acceptance criteria and strict single-scene showcase scope). No runtime source files modified in this turn.

---

## [2026-11-25] Rebuild Stage 3: Director's Monitor UI, Scene FX Layer Inspector & Reference Scene Showcase (`ISSUE-006`)

- **Trigger / Goal:** Complete Stage 3 of `ADR-0006` — replace consumer filter/preset controls with a clean Director's Monitor + Scene FX Layer Inspector, resolve all 3 `ISSUE-005` carry-over defects (`god-rays` `atan` seam, Kyoto lantern origin, narrow `9:16` `?overlay=masks` right-edge clipping), upgrade showcase scenes through the full local ONNX + SlimSAM/RMBG pipeline, and update `SCENE_WORKFLOW.md`.
- **Changes Made:**
  - **Engine & Carry-Over Fixes:**
    - Replaced `atan(dy, dx)` sampling in `GLSL_FX_GOD_RAYS` (**`src/engine/effects/glslModules.ts`**) with continuous unit-circle `dirFromOrigin` (`fxValueNoise` + `dot(dirFromOrigin, vec2(2.4, -1.8))`), eliminating the negative-X horizontal seam.
    - Added pure helpers `evaluateGodRayAngularField`, `computeEffectMaskSignature`, and `layoutMaskOverlayLabels` (`maxWidthPct = 72`, conservative full-length Cyrillic width) in **`src/engine/effects/schema.ts`**, wired into **`src/components/ParallaxViewport.tsx`** (along with `getCurrentTimeSec()` and zero-rebuild opacity trimming).
  - **Director's Monitor & Scene FX Layer Inspector:**
    - Updated **`src/components/TopBar.tsx`** (`src/engine/types.ts` `'masks'` tab) to 5 diagnostic tabs (`Финал`, `Маски и FX`, `Глубина`, `3D Слои`, `Комикс`) + primary `Экспорт` CTA.
    - Rebuilt **`src/components/BottomDock.tsx`** and **`src/App.tsx`** to remove all consumer mood presets, global atmosphere pills, and `Лучи света`/`Живой ветер` sliders; added Play/Pause + `0.0s–8.0s` timeline scrubber, `До / После` raw comparison toggle, and a 3-column **Scene FX Layer Inspector** (per-layer eye toggle, opacity trim slider, `z` depth corridor readout, confinement tag `SlimSAM / Полигон / Эмиттер / Зона`, and `Сбросить слои`). Updated `PRO_TECHNIQUES` in **`src/engine/presets.ts`** to the 6 real ADR-0006 VFX techniques.
  - **Upgraded Showcase Scenes (Local ONNX CLI):**
    - `00-vertical-twilight-balcony.json`: ran `extract-mask --mode subject --fuse-depth` (`BRIA RMBG-1.4 q8`) -> **`twilight_balcony_depth_fused.png`** (razor-sharp ponytail/coat/finial edges, zero halo).
    - `02-kyoto-shrine.json`: ran `analyze-photo` -> **`kyoto_shrine_depth.png`**, anchored `kyoto-bridge-lantern` (`[0.643, 0.618]`) and `kyoto-stone-lantern` firebox (`[0.285, 0.542]`), added polygon `kyoto-pond-flow`, calibrated `blackLevel: "#020201"`.
    - `04-botanical-atelier.json`: ran `analyze-photo` -> **`botanical_atelier_depth.png`** + `extract-mask --mode sam` -> **`botanical_atelier_mask_olive.png`** (`IoU=0.9405`), added SlimSAM-masked `atelier-olive-breeze` (`maskUrl`), warm `atelier-window-haze`, and seam-free arched-window `atelier-window-rays`.
  - Added 4 unit tests in **`src/engine/depthPipeline.test.ts`** and updated `SCENE_WORKFLOW.md`, `docs/CONTEXT.md`, `docs/ISSUES.md`, and `docs/MEMORY.md`.
- **Rejected Approaches:**
  - Round 1 Playwright inspection caught right-edge clipping of the 6th scene button (`Ателье у ок`) and cramped `w-[400px]` 4-slider camera grid (`min-w-[100px]` overflow) in `BottomDock.tsx`; fixed in Round 2 (`max-w-[1400px]`, compact Row 1 right actions, `min-w-0` + `w-[480px] gap-4` grid).
- **Blast Radius & Unverified Risks:** Verified all 3 carry-over fixes visually (`s6-r1-atelier-fx.png` zero seam, `s6-r1-kyoto-fx.png` bridge + firebox glow, `s6-r1-balcony-masks.png` zero 9:16 badge clipping), interactive Director's Monitor journeys (`До / После`, eye toggle `5 / 6` -> `Сбросить слои` -> `6 / 6`, `Экспорт` MP4 modal) in Round 2 (`s6-r2-monitor-fixed.png`, `s6-r2-before-raw.png`, `s6-r2-export-modal.png`). `[ ] Not checked`: full 4-second WebCodecs MP4 encode run inside Round 2 (verified ExportModal readiness & codec dimensions; underlying encoder unchanged since `ISSUE-003`/`ISSUE-005`).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **33/33 passed**.
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Playwright Round 1 & Round 2 (`1440×900`, after restart): **0 console errors, 0 warnings, 0 failed HTTP requests**.

---

## [2026-11-25] Rebuild Stage 2: Pro Z-Depth VFX Compositing Engine & Declarative `effects[]` Stack (`ISSUE-005`)

- **Trigger / Goal:** Implement Stage 2 of `ADR-0006` — replace flat global overlays with a modular, depth-occluded 5-module WebGL2 VFX compositing engine driven by declarative `effects[]` in `src/scenes/*.json`, plus carry-over polish from `ISSUE-004` (`?t=`/MP4 time-sync parity and extended collision-free `?overlay=masks` & `probe_grid` labels).
- **Changes Made:**
  - Extended **`src/engine/types.ts`** with discriminated `SceneEffectLayer` union (`volumetric-fog`, `god-rays`, `point-light`, `flow-motion`, `depth-particles`) and `effects`/`effectsBypass` on `StudioScenePreset` / `StudioState`.
  - Created modular **`src/engine/effects/`**:
    - `schema.ts` (pure, zero Three.js/DOM/Node): `parseSceneEffects`, `computeSyncedSimTime`, `computeDepthCorridorWeight`, `computeDualPhaseFlowWeights`, `computeSobelNormalFromDepth`, `computeSoftParticleDepthFade`, `computeParticleLightBoost`, `rasterizeEffectSpatialMask`, `packShaderEffectUniforms`, `buildDepthOccludedFallbackEffects`.
    - `maskAtlas.ts`: packs up to 8 shader masks into 2 RGBA `THREE.DataTexture`s + 4 particle masks into 1 RGBA `THREE.DataTexture` (`premultiplyAlpha = false`, async `maskUrl` compositing).
    - `glslModules.ts` + **`src/engine/shaders.ts`**: WebGL2 GLSL modules for 4-octave domain-warped `volumetric-fog` + 8-tap Nuke Light Wrap + black-level/grain, GPU Gems 3 depth-occluded `god-rays` with organic angular-noise shafts, 3×3 Sobel Depth-to-Normal `point-light` with harmonic flicker, Dual-Phase seamless `flow-motion`, and Soft-Depth-Faded `depth-particles` with comic-gutter clamping and light-crossing illumination boost.
  - Wired `parseSceneEffects` into **`src/engine/depthPipeline.ts`**, tightened `buildProbeGridSvg` 8-candidate label collision staggering in **`src/engine/visionAnalysis.ts`**, wired `effects[]` mask atlases, 4-slot particle pool, `computeSyncedSimTime` parity, and collision-free `?overlay=masks` VFX zone rendering into **`src/components/ParallaxViewport.tsx`**, and added `?fx=0` bypass toggle in **`src/App.tsx`**.
  - Authored physically calibrated `effects[]` stacks in all 6 manifests under **`src/scenes/*.json`** (full 5-module showcase on `00-vertical-twilight-balcony.json` with valley mist strictly behind girl `z: 0.02..0.28`, window-masked snow & panel-isolated lights with zero gutter bleed on `01-comic-two-scenes-9x16.json`, plus Alpine, Kyoto, Neon Alley, and Atelier).
  - Added 5 unit test suites in **`src/engine/depthPipeline.test.ts`** and updated `docs/ISSUES.md`, `docs/CONTEXT.md`, `docs/MEMORY.md`, and `SCENE_WORKFLOW.md`.
- **Rejected Approaches:**
  - Periodic `sin(ang * rayCount)` in Round 1 `applyGodRays` centered on the mountain peak produced an artificial 360° starburst; replaced in Round 2 with 2-octave `fxValueNoise` angular shafts, downward atmospheric bias, soft center bloom, and sky-gap origin `[0.72, 0.14]`.
  - Round 1 `maskOverlayRef` label placement overlapped `[FX:EMBERS]` and `[LIGHT]` on narrow 9:16 mattes; fixed by pre-seeding top/bottom/axis bounds and sorting top-to-bottom with conservative `boxH` + 12-ring vertical slot staggering.
- **Blast Radius & Unverified Risks:** Verified all 6 scenes' schema parsing, Twilight Balcony before/after (`?fx=0` vs active VFX at `t=1.2s`), Twilight Balcony multi-timestamp (`t=0.8s`, `t=2.4s`), extended `?overlay=masks` (`0` collisions), regenerated `analyze-photo` probe grid (`L2`/`L3` cleanly separated), and Comic 2-panel window snow with razor-clean white gutters. `[ ] Not checked`: visual rendering of optional external `maskUrl` PNG loading inside `maskAtlas.ts` (current manifests use inline `polygon`/`rect`/`emitter` confinement).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **29/29 passed**.
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Playwright Round 1 & Round 2b (`1440×900`, after restart): `s5-r1-balcony-t08.png`, `s5-r1-balcony-t24.png`, `s5-r1-comic-fx.png`, `s5-r2b-balcony-fx.png`, `s5-r2b-balcony-before.png`, `s5-r2b-balcony-masks.png` -> **0 console errors, 0 warnings, 0 failed requests**.

---

## [2026-11-25] Rebuild Stage 1: Agent Photo Analysis & Local ONNX Masking Toolkit (`ISSUE-004`)

- **Trigger / Goal:** Implement Stage 1 of the Agent-First VFX Compositing rebuild (`ADR-0006`) — local CPU ONNX analysis (`analyze-photo` with depth map, palette/black-level floor, and coordinate+depth probe grid), promptable object & fine-edge subject masking (`extract-mask` on `SlimSAM` + `RMBG-1.4 q8` with depth-edge halo fusion), and deterministic browser inspection hooks (`?t=<seconds>` & `?overlay=masks`).
- **Changes Made:**
  - Created pure unit-testable **`src/engine/visionAnalysis.ts`** (zero Node/ONNX imports): `analyzeImageColorStats` (p2 shadow black-level floor, 4-bit quantized dominant palette clustering, 12×12 bright light-source peak detection), `buildDepthProbeGrid`, `fuseDepthWithSubjectMatte` (halo-band erosion + masked separable propagation eliminating silhouette depth bleed while preserving interior 3D relief), `buildProbeGridSvg` (outer `0..1` ruler frame, color-coded depth pills, staggered bright-spot markers, telemetry footer), and `parseInspectionTimeParam`.
  - Refactored **`src/engine/depthService.ts`** to export `resolveImageBuffer` (strict `allowFilePath = false` default for HTTP security) and `estimateDepthBuffer` so the Depth Anything V2 Small ONNX instance is shared across services.
  - Created server/CLI-only **`src/engine/visionService.ts`** integrating `Xenova/slimsam-77-uniform` (`q8`, point/negative-point/box prompts), `briaai/RMBG-1.4` (`q8`, automatic fallback `Xenova/modnet`), channel-stride-safe 1-channel `sharp` resizing, diagnostic overlay preview rendering, and depth-matte fusion.
  - Created CLI tools **`scripts/analyze-photo.ts`** and **`scripts/extract-mask.ts`** (registered in `package.json` as `npm run analyze-photo` and `npm run extract-mask`) and exposed `GET /api/vision-status`, `POST /api/analyze-photo`, and `POST /api/extract-mask` in **`server.ts`**.
  - Added deterministic `?t=<sec>` timestamp snapping (zero damping lag, exposed via `data-time`), `?overlay=masks` inspection mode (`uMidgroundCut` + `uOverlayMode=4` FG/MID/BG depth-slice & iso-contour shader in **`src/engine/shaders.ts`**, pixel-locked `maskOverlayRef` SVG/HTML coordinate & region zone overlay with anti-overlap label nudging in **`src/components/ParallaxViewport.tsx`**, URL override wiring in **`src/App.tsx`**, and `Маски / Зоны` pill in **`src/components/BottomDock.tsx`**).
  - Added 4 unit tests in **`src/engine/depthPipeline.test.ts`** and updated `docs/CONTEXT.md`, `docs/MEMORY.md`, `docs/ISSUES.md`, and `SCENE_WORKFLOW.md`.
- **Rejected Approaches:**
  - Initial `fuseDepthWithSubjectMatte` included pixels right outside `matte=0` in `bgCore`, allowing a 4px bloated neural depth halo to pull `localBg` up to `0.43`; fixed by eroding `bgCore`/`fgCore` away from the silhouette halo band before averaging over `radius * 2` (collapsing the halo cleanly to `< 0.25`).
  - Simple horizontal center-distance collision checks for bright-spot labels in `buildProbeGridSvg` missed opposing left/right anchored labels (`L2` vs `L3`); replaced with exact `[x0, x1]` text bounding-box intersection checks.
- **Blast Radius & Unverified Risks:** Verified `analyze-photo` CLI (`1.7s`), `extract-mask` SlimSAM single-point lantern (`IoU 0.9268`) & multi-point girl (`IoU 0.9094`), `extract-mask` RMBG-1.4 subject matte + depth fusion (`4.7s`, sharp ponytail/finial edges, zero scanline striping), HTTP API endpoints (`/api/vision-status`, `/api/analyze-photo`, `/api/extract-mask`), and Playwright `?t=0.5`/`?t=2.5`/`?overlay=masks` captures (`0` console errors). `[ ] Not checked`: live download/execution of `Xenova/modnet` fallback path (primary `briaai/RMBG-1.4 q8` succeeded directly) and `?overlay=masks` visual behavior with future `ISSUE-005` `effects[]` polygons.
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **24/24 passed**.
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Live CLI & HTTP API smoke checks on `scene_vertical_story_9x16_1795584426409.jpg` -> clean depth/probe-grid/SlimSAM/RMBG/fused-depth PNGs verified via `view_file`.
  - Round 1 & Round 2 Playwright (`1440×900`, after restart): `s4-r1-t05.png`, `s4-r1-t25.png`, `s4-r2-masks-atelier.png`, `s4-r2-depth-masks-dock.png`, **0 console errors, 0 warnings**.

---

## [2026-11-25] Architectural Pivot: Agent-First 2.5D VFX Compositing Studio & Docs Realignment (`ADR-0006`)

- **Trigger / Goal:** User reviewed the Stage 1–3 direction and identified a product drift toward a consumer "1-click overlay filter app" (where flat particles/mist/rays paint blindly over subjects). After researching 2026 VFX compositing best practices (Nuke Light Wrap, GPU Gems 3 depth-occluded God Rays, Sobel Depth-to-Normal relighting, Wallpaper Engine Dual-Phase Flowmaps, Soft Depth Particles) and CPU-viable local ONNX models (`Xenova/slimsam-77-uniform`, `briaai/RMBG-1.4 q8`, `onnx-community/depth-anything-v2-small`), user approved a 3-stage architectural rebuild and asked to realign all `docs/` first so future zero-context agents have an unambiguous north star.
- **Changes Made:**
  - Created immutable **`docs/decisions/0006-agent-first-vfx-compositing-architecture.md`** defining the Agent-First VFX architecture, local CPU ONNX toolkit, WebGL2 `effects[]` compositing spec, explicit non-goals (no paid APIs, no Python/ComfyUI, no WebGPU/TSL rewrite), and invariants.
  - Updated **`docs/decisions/INDEX.md`** to register `ADR-0006` and mark `ADR-0005` flat overlays as `Partially Superseded by ADR-0006` (preserving deterministic WebCodecs MP4 export invariants).
  - Realigned **`docs/CONTEXT.md`** and **`docs/MEMORY.md`** to remove consumer-filter assumptions and state the Agent-First VFX mission, local CPU ONNX + WebGL2 constraints, and currently verified vs. planned state honestly.
  - Archived pre-pivot milestones (`ISSUE-000`..`ISSUE-003`) into **`docs/archive/ISSUES-ARCHIVE.md`** and populated **`docs/ISSUES.md`** with the new sequential 3-stage queue (`ISSUE-004`, `ISSUE-005`, `ISSUE-006`).
  - Updated **`SCENE_WORKFLOW.md`** into an Agent-First VFX Compositing Playbook clearly separating live capabilities from the incoming `ISSUE-004` / `ISSUE-005` toolchain.
  - No runtime application code (`src/`, `server.ts`, `vite.config.ts`) was modified in this turn.
- **Verification (Post-Final-Edit):** Documentation-only pass; ran baseline test/lint check (`depthPipeline.test.ts`, `npm run lint`) to confirm repository health remains clean before `ISSUE-004` begins.

---

## [2026-11-24] Stage 3: Extra Living Effects (Light Rays, Organic Breeze, Snow/Embers) & Direct H.264 `.mp4` Export (`ISSUE-003`)

- **Trigger / Goal:** Complete the 3rd and final roadmap stage — add living atmospheric effects (volumetric light rays, gentle depth-aware breeze, snowfall, and warm glowing embers) and direct zero-drop `.mp4` (H.264) export ready for Reels, Shorts, and Telegram.
- **Changes Made:**
  - Installed `mp4-muxer` and created `src/engine/videoExporter.ts` implementing deterministic frame-by-frame WebCodecs `VideoEncoder` + `mp4-muxer` encoding (`H.264 Main/Baseline/High` primary with `VP9-in-MP4` fallback, `latencyMode: 'realtime'`, `bitrateMode: 'variable'`, queue backpressure, and ISO BMFF `fastStart: 'in-memory'`).
  - Upgraded `src/engine/shaders.ts` (`POM_FRAGMENT_SHADER` + particle shaders) with `uTime`, `uLightRays` (diagonal volumetric light shafts), `uAmbientSway` (background/upper-weighted organic breeze preserving solid foreground & static comic gutters), and 3D particle modes `4` (`snow`) and `5` (`embers`).
  - Wired `renderDeterministicFrame(timeSec)`, `exportingRef` RAF guard, opaque `{ alpha: false }` 2D capture canvas, and `recordLoopMp4` in `src/components/ParallaxViewport.tsx`.
  - Updated `src/components/BottomDock.tsx` (added `Снег`/`Искры` atmosphere pills and 6-column Row 3 sliders including `Лучи света` & `Живой ветер`), `src/components/ExportModal.tsx` (`MP4 (Reels / TG)` | `WebM` switcher + completion status banner fix), `src/components/TechniquesDrawer.tsx` (`Шесть ключевых техник` + card `06` in `src/engine/presets.ts`), `src/App.tsx` (`?atmo=&rays=&sway=` overrides), and default scenes (`00-vertical-twilight-balcony.json` with embers/rays/sway, `01-comic-two-scenes-9x16.json` with snow/rays/sway).
  - Added 2 unit tests in `src/engine/depthPipeline.test.ts` covering `videoExporter` schedule/bitrate/codecs and manifest validation; added ADR-0005 (`docs/decisions/0005-living-effects-and-webcodecs-mp4-export.md`).
- **Rejected Approaches:**
  - Default WebCodecs `latencyMode: 'quality'` + alpha 2D canvas took >25s on CPU SwiftShader for 120 frames; switching to `latencyMode: 'realtime'`, `bitrateMode: 'variable'`, and `{ alpha: false }` cut export time to `19.3s` in SwiftShader (~30% faster).
  - Including `recording` in `ExportModal`'s reset `useEffect` dependency array immediately cleared `completedMsg` when export finished; removed `recording` from deps so the green completion banner persists reliably.
- **Blast Radius & Unverified Risks:** Verified 6-slider Row 3 fit (`overflows: []`, `scrollables: []`), embers + volumetric rays on `Балкон · 9:16`, snow + rays with pure static gutter on `Комикс · 2 кадра`, full end-to-end MP4 download (`820,906` bytes, valid `ftyp`/`isom` ISO BMFF H.264 header), completion status banner, and `Методики` card 06. `[ ] Not checked`: playback of downloaded `.mp4` inside native iOS Photos / Telegram mobile app (verified container signature + WebCodecs `avc1.4d002a` Main profile).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **20/20 passed**.
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Round 1 & Round 2 Playwright (`1440×900`, after restart): `s3-r1-embers-rays.png`, `s3-r1-comic-snow.png`, `s3-r2-mp4-done.png` (downloaded `parallaxia-балкон-9-16-714x1280-4s.mp4`, `820,906 B`, `ftyp=isom`, `19.3s`, emerald status banner visible), `s3-r2-techniques.png`, **0 console errors, 0 warnings**.

---

## [2026-11-24] Stage 2: Multi-Panel Comic Auto-Detector, Per-Panel AI Depth & Dual Playback Modes (`ISSUE-002`)

- **Trigger / Goal:** Support multi-panel comic / 2-scene images in one file (`9:16` vertical and side-by-side) with automatic panel detection, independent per-panel Depth Anything V2 estimation, zero-bleed borders, and both `Живая страница` (simultaneous) and `Кино-комикс` (sequential tour) modes.
- **Changes Made:**
  - Added comic types (`ComicPlaybackMode`, `ComicLayoutPreset`, `ComicPanelRect`, `ComicDetectionResult`, `ComicTourCameraState`) in `src/engine/types.ts` and pure engine functions (`detectComicPanels`, `buildPresetComicPanels`, `panelRectToWebGlUv`, `computeComicTourCamera`, manifest `comicPanels`/`defaultComicMode` validation) in `src/engine/depthPipeline.ts`.
  - Upgraded `src/engine/depthService.ts` and `POST /api/depth-estimate` (`server.ts`) to accept optional `panels`, crop each panel independently via `sharp`, run Depth Anything V2 Small ONNX per panel, and composite onto a neutral `128` flat-gutter PNG.
  - Upgraded `POM_FRAGMENT_SHADER` (`src/engine/shaders.ts`) with `uPanelCount`, `uPanelRects[4]`, and `uPanelOffsets[4]` to clamp raymarching/bokeh strictly within each panel while keeping comic gutters razor-straight and static.
  - Added `Комикс` top-bar tab (`src/components/TopBar.tsx`), full comic controls in `src/components/BottomDock.tsx` (widened dock to `max-w-[1380px]` so 6 scenes fit cleanly at `1440px`), auto-comic detection on image upload + `?tab=comic&comic=` URL overrides in `src/App.tsx`, and `8 сек` cinema-tour default in `src/components/ExportModal.tsx`.
  - Added pixel-locked imperative `guideOverlayRef` panel guides + settled initial `smoothFrameY` in `src/components/ParallaxViewport.tsx` (fixing ~20px SwiftShader guide drift spotted in Round 1 critique).
  - Generated 2-panel `9:16` twilight train/station comic artwork + per-panel AI depth PNG and registered `src/scenes/01-comic-two-scenes-9x16.json`; added ADR-0004 (`docs/decisions/0004-multi-panel-comic-pipeline.md`).
- **Rejected Approaches:**
  - Probing full `0..width` rows for comic gutters failed on real artwork due to subtle 4% edge shadows; replaced with 4%-inset probes + tightened `isGutterLine` thresholds (100% accuracy across all 6 studio images: 2 panels detected on comic, 0 false positives on 5 single-scene images).
  - Using `setTimeout` React state snapshots (`guideMatte`) for HTML comic panel guides lagged behind `smoothFrameY` convergence on SwiftShader; replaced with imperative DOM ref updates inside `updateFrame` (zero 60Hz `setState`, sub-pixel lock).
  - Implicit 1-channel `sharp` raw resize caused stride striping on initial depth PNG generation; fixed via `.toColourspace('b-w').raw().toBuffer({ resolveWithObject: true })` + channel-stride-safe copy.
- **Blast Radius & Unverified Risks:** Verified 6-scene Row 1 fit at `1440×900`, `Живая страница` guides, `Кино-комикс` Panel 1 & Panel 2 full-bleed framing, per-panel depth heatmap, Export modal `8 сек` sync, and live browser `AI Глубина по кадрам` ONNX round-trip. `[ ] Not checked`: live upload of a user's external borderless comic image via file picker and real WebM download playback.
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **18/18 passed** (including 6 manifests + 4 new comic math/detector tests).
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Round 1 & Round 2 Playwright (`1440×900`, after restart): `s2-r1-default.png` (0 overflow/scrollables across 6 scenes), `s2-r1-comic-tour-p1.png`, `s2-r1-comic-depth.png` (stripe-free per-panel heatmap), `s2-r2-comic-living.png` (pixel-locked dashed amber panel guides), `s2-r2-comic-tour-p2.png` (full-bleed Panel 2 framing), `s2-r2-export-modal.png` (live `AI Глубина по кадрам` finished in 4.0s for 2 panels + `8 сек` Export default), **0 console errors, 0 warnings**.

---

## [2026-11-24] Stage 1: Local AI Depth (Depth Anything V2 Small ONNX), Mood Presets & First-Class `9:16` Framing (`ISSUE-001`)

- **Trigger / Goal:** Deliver effortless, 100% local, zero-cost 2.5D animation for arbitrary uploaded images (primarily `9:16` vertical Reels/Shorts) with minimal manual repair, per the 3-stage plan approved by the user.
- **Changes Made:**
  - Installed `@huggingface/transformers` (bundles `onnxruntime-node` + `sharp`) and cached `onnx-community/depth-anything-v2-small` (`q8`, ~26 MB) in `./.cache/huggingface` (added `.cache/` to `.gitignore`).
  - Created server-only `src/engine/depthService.ts` and exposed `GET /api/depth-status` + `POST /api/depth-estimate` in `server.ts` (24 MB JSON limit, strict path validation).
  - Added pure Stage 1 pipeline helpers in `src/engine/depthPipeline.ts`: `computeBoundedDimensions` (longest-edge symmetry), `resolveTargetAspect`, `computeCoverCropTransform`, `computeExportDimensions` (even codec-safe pixels), `normalizeAiDepthBuffer` (`p1.5..p98.5` + `0.72` gamma lift), and `softenDepthCliffs`.
  - Added 4 anti-artifact `MOOD_PRESETS` (`Мягкий объём`, `Кино-наезд`, `Живой портрет`, `Глубокий проезд`) in `src/engine/presets.ts`, wired auto-AI-depth on upload + manual `AI Глубина` trigger in `src/App.tsx` and `src/components/BottomDock.tsx`.
  - Added `uCropScale`/`uCropOffset` cover-crop uniforms to POM & LDI shaders (`src/engine/shaders.ts`), live `matteRectRef` cropped PNG/WebM export in `src/components/ParallaxViewport.tsx`, and exact dimension readout (`720×1280 px`) in `src/components/ExportModal.tsx`.
  - Added new default `9:16` vertical scene `src/scenes/00-vertical-twilight-balcony.json` with real Depth Anything V2 PNG depth map; polished dock Row 1 fit (`max-w-[1320px]`) and Export modal label wrapping after Round 1 browser critique.
  - Added ADR-0003 (`docs/decisions/0003-local-onnx-depth-and-9x16-framing.md`).
- **Rejected Approaches:**
  - Fixed-width `PROC_WIDTH=320` processing was replaced with longest-edge bounding so `9:16` portraits no longer process 3.2× more pixels than `16:9`.
  - Raw linear normalization of Depth Anything V2 disparity crushed midground buildings into `[0.02..0.15]`; replaced with `0.72` perceptual gamma lift.
- **Blast Radius & Unverified Risks:** Verified default `9:16` playback, mood preset clicks, `16:9 -> 9:16` cover crop, Export modal dimensions, and live browser `Авто-глубина AI` round-trip. `[ ] Not checked`: live WebM MediaRecorder file playback on a real mobile device and custom user-uploaded file via `<input type="file">`.
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **14/14 passed** (including all 5 scene manifests).
  - `npm run lint` (`tsc --noEmit`) & `npm run build` (`vite build`) -> **passed (0 errors)**.
  - Live API smoke check: `POST /api/depth-estimate` -> `640×357` PNG in `1437 ms`, `GET /api/depth-status` -> `ready`.
  - Round 2 Playwright (`1440×900`): `s1-r2-default-9x16.png` (`clipped: false`, all 5 scenes + aspect selector + actions fit cleanly), `s1-r2-export-modal.png` (single-line WebM row, `720×1280`), `s1-r2-alpine-ai-heatmap.png` (live click `Авто-глубина AI` updated `Blueprint + Guided Filter` -> `Depth Anything V2 AI` with crisp silhouette heatmap), **0 console errors, 0 warnings**.

---

## [2026-11-24] Cold-Start Harness Init (`agent-harness-kit`) & Baseline Health Verification

- **Trigger / Goal:** One-time installation of `AGENTS.md` + templates/guides from `https://github.com/KoryakinYurij/agent-harness-kit`, cold-start initialization of `docs/`, and full baseline health check of Parallaxia.
- **Root Cause / Hypothesis:** Repository had no `AGENTS.md` or `docs/` operational memory layout yet; installing the universal harness contract and recording verified non-inferable facts + architectural invariants prevents cross-session drift.
- **Changes Made:**
  - Copied `AGENTS.md` (40 lines), `guides/LONG_RUNNING_MODE.md`, `guides/WORKFLOW_EVOLUTION.md`, and `templates/*` verbatim from `KoryakinYurij/agent-harness-kit`.
  - Created `docs/CONTEXT.md` (40 lines), `docs/MEMORY.md` (20 lines), `docs/ISSUES.md` (14 lines), `docs/WORKLOG.md`, and `docs/decisions/` (`INDEX.md`, `0000-template.md`, `0001-declarative-scene-manifests.md`, `0002-hybrid-pom-ldi-webgl-engine.md`).
  - No application code (`src/`, `server.ts`, `vite.config.ts`) was modified.
- **Rejected Approaches:** Kept `docs/CONTEXT.md` strictly non-inferable (omitted generic stack/folder summaries per `examples/CONTEXT_GOOD_VS_BAD.md`); left the empty pre-existing `workspace/` directory untouched rather than deleting it unexpectedly.
- **Blast Radius & Unverified Risks:** Checked home scene playback (`pom`) and 3D exploded LDI view (`botanical-atelier`). `[ ] Not checked` in this pass: mobile viewport reflow (`390x844`) and WebM export recording (no UI/code changes were made).
- **Verification (Post-Final-Edit):**
  - `npx --yes tsx --test src/engine/depthPipeline.test.ts` -> **9/9 passed** (including all 4 `src/scenes/*.json` manifests).
  - `npm run lint` (`tsc --noEmit`) -> **passed (0 errors)**.
  - `npm run build` (`vite build`) -> **passed**.
  - Live browser check (`playwright-cli`, `1440x900`, after dev server restart): verified `/?paused=1` (Alpine Explorer POM view) and `/?scene=botanical-atelier&tab=layers&pipeline=exploded&paused=1` (3D LDI Stack + FG/Hole/Inpaint previews, 32% disocclusion, 18,333 filled pixels) with **0 console errors, 0 warnings, 0 failed requests**.
