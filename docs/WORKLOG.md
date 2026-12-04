# Engineering Worklog

> **Newest entries at the top.** Never rewrite past entries; prepend follow-ups as a new entry.
> **Hard Cap (`<300` lines):** When this file exceeds ~300 lines, move the older bottom half into `docs/archive/WORKLOG-YYYY-MM.md`, keeping the newest ~5–8 entries here.

---

## [2026-12-04] Package cloud changes for a branch off main

- Added the two derived Twilight Balcony maps already referenced by the preset. The base checkout failed its asset-existence test without them.
- [Archived run reports, final reviews and lessons](archive/parallaxia-2026-12-04/README.md). Historical entries below retain their cloud evidence paths; the final review records supersede their earlier pending verdicts.

---

## [2026-12-04] Consolidate the living-photo goal and next visual test (`ISSUE-020`)

- [Living-photo brief](memory/living-photo-roadmap.md) consolidates the user goal, 12 reviewed cloud runs, evidence, transferable lessons and the controlled A/B next step. Technical acceptance does not establish a convincing living scene.
- Updated the project memory entry point and task queue. Documentation only; the user-photo experiment has not been started.

---

## [2026-12-04] Add opt-in horizontal framing to an uploaded portrait crop (`ISSUE-019`)

- The default crop removed the main vase on a new wide botanical upload. Added a narrow horizontal control for the current single 9:16 photo, resetting on source change. Existing shared transform drives composition and brush; URL/preset/codec behavior unchanged.
- Centered and original widths match baseline pixel-for-pixel. The 27% crop retains the vase in four paired animation frames; actual 720×1280 H.264 files both decode at 120 frames. Verified a real brush dab at source x≈0.27, return to saved local crop from Auto, second photo reset, and no control on built-ins. Sessions used the same deterministic depth fallback. 44/44 tests, lint and build.
- Evidence: `.cloud-check/iteration/handoff/20261204-2200.md`. Cloud copy; independent review pending.

---

## [2026-12-04] Keep depth-brush release outside a shifted matte from altering the source (`ISSUE-018`)

- Pointer capture still delivered pointerup beyond the portrait matte, and it painted a source coordinate outside the visible frame. Outside release now commits existing edits without a new sample. The actual draft brush math, crop and renderer are unchanged.
- Atlas export 480×268: max unintended local delta 70 -> 0; the valid centered dab stays at source x≈0.62, max delta 70. Inside stroke and original depth remain pixel-identical before/after. Original-aspect H.264 outputs 1280×714 / 120 frames independently decode. 44/44 tests, lint and build.
- Evidence: `.cloud-check/iteration/handoff/20261204-2100.md`. Cloud copy; independent review pending. Mouse input tested, not touch or cancelled gestures.

---

## [2026-12-04] Keep full-recipe pass overrides independent (`ISSUE-017`)

- Applying two full manifests to the same Alpine photo left the old optional Normal and Clean Plate overrides active. Applying a full recipe now replaces both overrides; unspecified values still fall back to the current source, not a prior recipe.
- A/B studio test reproduced an unrelated sky in every sampled motion frame. Afterward the B backdrop and rendered 1.2s shot match original B pixel-for-pixel; explicit A restores and Balcony retains its own native maps. Both 4s H.264 outputs decoded at 720×1280 / 120 frames; 44/44 tests, lint and build.
- Evidence: `.cloud-check/iteration/handoff/20261204-2000.md`. Cloud copy; independent review pending. No claim about in-flight tool requests or manifest portability.

---

## [2026-12-04] Compare existing MP4 exports at identical decoded frames (`ISSUE-016`)

- Added opt-in local `scripts/compare-motion.ts` and workflow docs. It verifies dimensions and timestamps, produces a four-row PNG from existing MP4s, and cannot overwrite an existing output. No app, export, models, or dependencies changed.
- Alpine center/focus: independent full decode confirmed all eight tiles and four captions, with wrong-source pairs differing by over 39 RGB levels on average; short/mismatched input and output collisions rejected. Units 44/44, lint and build pass.
- Evidence: `.cloud-check/iteration/handoff/20261204-1900.md`. Cloud copy; independent review pending. Contact sheets do not replace playback.

---

## [2026-12-04] Keep active export visible and protect its scene from shortcuts (`ISSUE-015`)

- A normal Escape closed the dialog despite the disabled close button while the native encoder probe was still waiting. Global shortcuts now honor the modal's in-flight recording lock; normal Escape and play/pause return after completion. Exporter, models, scene and output settings unchanged.
- Chromium baseline and candidate both produced real H.264 720×1280 MP4s, 120 decoded frames around 4 seconds. Candidate preserves the dialog, dock and locked pose when Escape, H and Space are pressed mid-export. Sampled paired motion frames differ by RGB MAE 0–0.451; no claim of bitwise identity. 44/44 tests, lint and build pass.
- Evidence: `.cloud-check/iteration/handoff/20261204-1800.md`. Cloud copy; independent review pending.

---

## [2026-12-04] Distinguish an uploaded photo from successful AI depth (`ISSUE-014`)

- A controlled 503 after upload preserved geometric depth but falsely declared AI depth ready. Persistent upload and comic-detection notes no longer claim inference results; only the existing successful response reports ready.
- On a fresh alley JPG, held the request, forced 503, exported PNG from fallback, then used the existing Scene retry. Real local ONNX returned a 768×429 map; PNG export worked again. Preset and fallback compare pixel-identically before/after. 44/44 tests, lint and build pass.
- Evidence: `.cloud-check/iteration/handoff/20261204-1700.md`. Cloud copy; no renderer or model changes.

---

## [2026-12-04] Keep the inspection timeline aligned beyond 8s (`ISSUE-013`)

- The previous slider capped a real 9.25s camera pose at 8s and live readout wrapped to 0 even though the camera continued. The timeline now reports actual time and grows in eight-second blocks, without shrinking when the operator scrubs back.
- On the same Alpine camera, PNG at 9.25s from the slider matches direct 9.25s bit-for-bit after decoding, differs from 8s, and the 4s original-window control is unchanged. Live playback crossed 8s with no wrap. H.264 720×1280 / 120 frames decoded, 44/44 tests, lint and build.
- Evidence: `.cloud-check/iteration/handoff/20261204-1600.md`. Cloud copy; no camera or exporter changes.

---

## [2026-12-04] Agent-authored horizontal focus for a 9:16 shot (`ISSUE-012`)

- The default crop clipped the Alpine hiker. Added an opt-in `cropX` query coordinate for the explicitly selected built-in scene; the center is clamped inside the image. No global setting, new model, change to comic framing or effect defaults.
- Playwright matched default, invalid-query, original-aspect and Kyoto scene-switch pixels to their controls. Tested LDI and mask overlay. Exported paired 720×1280 MP4s on the same Alpine shot with and without focus; the hiker remains in frame across sampled motion frames with focus. Decoded both 120-frame videos; 43/43 units, lint and build passed.
- Evidence: `.cloud-check/iteration/handoff/20261204-1500.md`. Cloud copy; visual sign-off pending.

---

## [2026-12-04] Make locked-time PNG agree with the Studio scrubber (`ISSUE-011`)

- Chose the existing scrubber/PNG workflow instead of adding a new preview control. Playwright held the next WebGL tick without blocking the actual UI; after selecting 2.55 s the old PNG matched the 0 s image.
- `captureFrameDataUrl` now renders a locked timestamp deterministically before copying the matte; unlocked live/paused captures retain the old render path. No exporter, format, scene or model change.
- Real 9:16 PNG: immediate 2.55 s output is pixel-identical to settled 2.55 s and different from 0 s. Verified unlocked live and paused captures, 720×1280 H.264 MP4 / 120 frames with full decode, 42/42 units, lint and build. No page errors in tested cases.
- Evidence: `.cloud-check/iteration/handoff/20261204-1400.md`. Cloud copy only; no publication.

---

## [2026-12-04] Prevent late normals and LaMa results crossing scenes (`ISSUE-010`)

- Reproduced in Studio by starting normals or LaMa on Balcony, then switching to Alpine before releasing a local fixture response. Both maps leaked on success, and both error alerts leaked on failure.
- `App.tsx` now aborts the browser requests when selecting or replacing the source scene, and ignores invalidated results, errors and busy-state finalizers. The existing preset fallback remains unchanged. This does not claim that server-side model work stops.
- Six Chromium checks passed after the patch: neither stale map nor error appeared, and both active-Alpine results still applied. Units 42/42, lint, build and reverse-patch dry run passed. HTTP responses were intercepted; no model run, export or visual sign-off.
- Evidence: `.cloud-check/iteration/runs/20261204-1300/`. Cloud copy only; no publication.

---

## [2026-12-04] Isolate imported-photo data from the selected preset (`ISSUE-009`)

- Chose the previously unverified Photo → local AI depth → MP4 path rather than rerunning model rankings. Used a new 900×1200 derivative of the bundled Alpine image, not its authored scene.
- Red: in the live Studio after upload and successful new depth, Balcony still supplied normals and the clean plate. Fixed the preset-map fallback and matching manifest snapshot in `src/App.tsx`; custom maps still take precedence.
- Green: custom photo no longer inherits those layers; default Balcony still loads its own. Units 42/42, lint and build passed; both 4 s H.264 clips decode at 960×1280 / 120 frames with measurable motion. The before/after visual change on this shot is subtle; claim is map isolation, not a general quality or speed gain.
- Evidence: `.cloud-check/iteration/handoff/20261204-1200.md`. Cloud copy only; no publication.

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

Older entries: [November 2026 archive](archive/WORKLOG-2026-11.md).
