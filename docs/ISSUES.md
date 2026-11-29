# Issues & Task Queue

> **Allowed Statuses:** `open` | `in-progress` | `fixed-pending-review` | `verified`
> **Hard Cap (`<200` lines):** Never delete active items. Execute strictly **one task at a time** (atomic completion + verification before starting the next). Historical pre-pivot items live in `docs/archive/ISSUES-ARCHIVE.md`.

## Active (`open` / `in-progress`)

*(No active tasks — `ISSUE-007` is `fixed-pending-review` awaiting user visual sign-off below.)*

## Resolved (`fixed-pending-review` / `verified`)

- **[ISSUE-007]** Extensible Story-Life VFX: `custom-canvas` Z-Occluded Procedural Actors & `puppet-sway` Anchored Object Motion (Showcase Strictly on `twilight-balcony-9x16`)
  - **Status:** `fixed-pending-review` *(awaiting user visual sign-off on `Балкон · 9:16`)*
  - **Resolution:** Added zero-dependency `custom-canvas` (offscreen `<= 768px` Canvas2D -> `THREE.CanvasTexture`, static script registry `src/scenes/scripts/registry.ts`, exact POM parallax lock, per-pixel `uDepthMap` Z-occlusion, comic-gutter protection, proper unmount/scene-switch disposal) and `puppet-sway` (anchored `pendulum | bend | breathe` GLSL inverse-warp strictly inside SlimSAM/polygon spatial mask + `depthRange` with `0` displacement at `pivot` and clean vacated-side background infill). Showcased strictly on `src/scenes/00-vertical-twilight-balcony.json` only (other 5 scenes untouched): `twilight-street-walkers` walking silhouettes along the lower curving cobblestone street (`depthRange: [0.04, 0.27]`, strictly behind balcony railing & girl) and SlimSAM-masked `lantern-sway` (`twilight_balcony_mask_lantern.png`, `pivot: [0.155, 0.218]`, `±2.3°`). Added Director's Monitor `Холст`/`Маятник` inspector controls, dense 10-badge `?overlay=masks` anti-overlap layout, `SCENE_WORKFLOW.md` authoring guide, and 4 unit test suites (`37/37` tests green, Playwright Round 1 & Round 2 verified across `t=0.6`/`2.4`/`4.8`, `?fx=0`, `?overlay=masks`, eye-toggles, and 2× zoom crops with `0` console errors).

- **[ISSUE-006]** Rebuild Stage 3: Director's Monitor UI & Reference Scene Showcase (`ADR-0006`)
  - **Status:** `verified` *(2026-11-25 — reviewed & approved by user)*
  - **Resolution:** Rebuilt `BottomDock.tsx`, `TopBar.tsx`, and `App.tsx` into a clean **Director's Monitor** with 5 diagnostic tabs (`Финал`, `Маски и FX`, `Глубина`, `3D Слои`, `Комикс`), Play/Pause + `0.0s–8.0s` timeline scrubber, `До / После` raw bypass toggle, and a **Scene FX Layer Inspector** (eye toggles, zero-rebuild opacity trim keyed via `computeEffectMaskSignature`, depth-range `z` readouts, confinement tags, and `Сбросить слои`), replacing all consumer filter/mood/atmosphere buttons. Fixed all 3 `ISSUE-005` carry-overs: seam-free unit-circle `god-rays` in `glslModules.ts`, narrow `9:16` `?overlay=masks` label layout (`layoutMaskOverlayLabels`), and Kyoto Shrine lantern origins (`[0.643, 0.618]` bridge lantern + `[0.285, 0.542]` stone firebox). Upgraded 3 showcase scenes with local ONNX depth/masks (`twilight_balcony_depth_fused.png`, `kyoto_shrine_depth.png`, `botanical_atelier_depth.png` + SlimSAM `botanical_atelier_mask_olive.png`) and updated `SCENE_WORKFLOW.md` (`33/33` unit tests green, `0` console/network errors).

- **[ISSUE-005]** Rebuild Stage 2: Pro Z-Depth VFX Compositing Engine & Declarative `effects[]` Stack (`ADR-0006`)
  - **Status:** `verified` *(2026-11-25 — reviewed & approved by user; 3 follow-up fixes carried into `ISSUE-006`)*
  - **Resolution:** Built modular WebGL2 GLSL VFX engine (`src/engine/effects/schema.ts`, `maskAtlas.ts`, `glslModules.ts`, integrated into `shaders.ts`, `depthPipeline.ts`, `ParallaxViewport.tsx`, `App.tsx`) supporting all 5 depth-occluded modules (`volumetric-fog` + 8-tap Nuke Light Wrap + black-level/grain, depth-occluded `god-rays`, Sobel Depth-to-Normal `point-light`, Dual-Phase `flow-motion`, Soft-Depth-Faded `depth-particles` with light-crossing illumination boost) packed into non-premultiplied RGBA spatial mask atlases with zero comic-gutter bleed. Added authored `effects[]` stacks to all 6 `src/scenes/*.json` manifests, synced `?t=<sec>` & MP4 export via `computeSyncedSimTime`, added `?fx=0` bypass toggle, extended `?overlay=masks` to display `effects[]` zones with collision-free labels, and tightened `buildProbeGridSvg` bright-spot staggering (`29/29` unit tests green, Playwright Round 1 & Round 2 verified with `0` console errors).

- **[ISSUE-004]** Rebuild Stage 1: Agent Photo Analysis & Local ONNX Masking Toolkit (`ADR-0006`)
  - **Status:** `verified` *(2026-11-25 — reviewed & approved by user)*
  - **Resolution:** Built local CPU ONNX analysis & masking toolkit (`scripts/analyze-photo.ts`, `scripts/extract-mask.ts`, `src/engine/visionAnalysis.ts`, `src/engine/visionService.ts`, `/api/vision-status`, `/api/analyze-photo`, `/api/extract-mask`) supporting Depth Anything V2 Small q8 probe grids + palette/black-level stats, `SlimSAM-77 q8` point/box masking, and `BRIA RMBG-1.4 q8` (fallback `MODNet`) fine-edge subject matting with halo-eroding depth fusion, plus deterministic `?t=<sec>` and `?overlay=masks` browser inspection hooks (`24/24` tests green).

- **Retained Engine Foundation (`ISSUE-000`..`ISSUE-003` — archived in `docs/archive/ISSUES-ARCHIVE.md`):**
  - **Status:** `verified`
  - **Retained Capabilities:** Declarative `src/scenes/*.json` registry (`ADR-0001`), Hybrid POM + LDI + Clean Plate WebGL2 engine (`ADR-0002`), local Depth Anything V2 Small ONNX & `9:16` cover-crop pipeline (`ADR-0003`), multi-panel comic isolation (`ADR-0004`), and deterministic WebCodecs H.264 `.mp4` export (`ADR-0005`).
