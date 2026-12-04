# Issues & Task Queue

> **Allowed Statuses:** `open` | `in-progress` | `fixed-pending-review` | `verified`
> **Hard Cap (`<200` lines):** Never delete active items. Execute strictly **one task at a time** (atomic completion + verification before starting the next). Historical pre-pivot items live in `docs/archive/ISSUES-ARCHIVE.md`.

## Active (`open` / `in-progress`)

- **[ISSUE-020]** Demonstrate a convincing living 2.5D moment from one user photo
  - **Status:** `open` (start when work resumes with one user photo; not started)
  - **Acceptance:** matched A/B MP4: camera and depth alone vs. the same composition plus 2–3 scene-aware motions; check occlusion, stable foreground, and user visual sign-off. See [brief and evidence](memory/living-photo-roadmap.md).

## Resolved (`fixed-pending-review` / `verified`)

- **[ISSUE-019]** Allow an uploaded single photo to be reframed horizontally in portrait
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** Tested on a wide botanical JPEG imported as a photo: center omitted the main vase, 27% kept it in all matched motion samples. Center/original controls identical, shifted depth brush lands on source, second photo resets.

- **[ISSUE-018]** Finish a depth brush stroke outside the matte without applying a hidden dab
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** Actual drag from a shifted portrait matte into the gutter produced a second dab in the source depth export. It is now absent, with inside stroke output unchanged and both original-aspect MP4s decoded.

- **[ISSUE-017]** Replace optional normal and Clean Plate overrides when applying a full recipe
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** Recipe B on the same Alpine photo inherited A's explicit normal/backdrop maps. After clearing absent overrides, B returns to its initial pixels; base maps on Balcony and explicit A restore correctly. Actual MP4s paired and decoded.

- **[ISSUE-016]** Produce aligned before/after contact sheets from existing MP4 exports
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** One local command replaced manual contact-sheet assembly. Eight tiles and labels checked against independent decode of the real centered/focused Alpine pair; incompatible duration and existing output rejected.

- **[ISSUE-015]** Keep global shortcuts from hiding or altering an active video export
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** Native MP4 encoding with a held probe lost its dialog on Escape; now Escape, H and Space preserve the active export view and return to normal afterward. Actual H.264 video fully decoded before and after.

- **[ISSUE-014]** Do not report AI depth as ready after a failed photo upload calculation
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** Forced 503 left valid geometric fallback with a false-ready note before the fix. Notes now separate upload/detection from successful AI depth; existing retry returned real ONNX map and PNG capture worked in both states.

- **[ISSUE-013]** Keep timeline range and displayed playback position aligned past 8 seconds
  - **Status:** `fixed-pending-review` (cloud copy; independent technical review accepted; user visual sign-off not implied)
  - **Evidence:** Actual URL pose 9.25s formerly showed handle 8s; live time wrapped. Handle now reaches 9.25s, the scrubbed PNG equals the direct reference, live readout crosses 8s, and first-window/4s export controls pass.

- **[ISSUE-012]** Keep an off-center subject inside an opt-in 9:16 composition
  - **Status:** `fixed-pending-review` (cloud copy; no user visual sign-off)
  - **Evidence:** `cropX=0.62` retains the Alpine hiker across the four-second preview/export trial; absent/invalid options preserve centered composition. Source switch, original aspect, POM, LDI, mask overlay and both actual MP4 exports verified.

- **[ISSUE-011]** PNG capture must honor the selected inspection timestamp
  - **Status:** `fixed-pending-review` (cloud copy only; no user visual sign-off)
  - **Evidence:** On the software-WebGL path, an outstanding viewport tick let the displayed timeline reach 2.55 s while the immediate PNG was pixel-identical to 0 s. The locked-time PNG now uses the deterministic render already used for MP4. It matches the independently settled 2.55 s frame pixel-for-pixel. Untimed playback and pause still capture, and 9:16 MP4 decodes at 120 frames.

- **[ISSUE-010]** Keep in-flight normals and LaMa results with the scene that requested them
  - **Status:** `fixed-pending-review` (cloud copy; no user visual sign-off)
  - **Evidence:** In the studio, two stale successes attached old maps to Alpine and two stale errors appeared there. After the fix, neither map or error leaked; both requests still apply when Alpine remains active. See the 13:00 iteration packet and worklog.

- **[ISSUE-009]** Keep scene-derived maps attached only to their source image
  - **Status:** `fixed-pending-review` (cloud copy; rechecked in studio, no user visual sign-off)
  - **Evidence:** Uploading an Alpine image after Balcony retained the Balcony normal map and clean plate even after a new local depth estimate. The uploaded-image path no longer falls back to preset maps; the built-in scene keeps its own. See current worklog and the 12:00 iteration packet.

- **[ISSUE-008]** SOTA VFX Compositing & Local Neural ONNX Upgrade (Items 1–4 + Hardware-Matched Model Upgrades; Item 5 3DGS/Mesh Deferred)
  - **Status:** `fixed-pending-review` *(awaiting user visual sign-off)*
  - **Resolution:** Upgraded the WebGL2 compositing pipeline to Scene-Referred Linear HDR (`srgbToLinear` -> linear VFX blending -> C1 Filmic highlight rolloff knee `0.68` -> `linearToSrgb`, `THREE.NoColorSpace` textures to prevent double-gamma), 16-bit HalfFloat (`R16F`) depth buffer at `480px` processing resolution, 12-tap Golden-Angle Spiral Depth-Aware Gather Bokeh with McGuire/Jimenez foreground-bleed guard & linear highlight bloom, and Neural Surface Normals (`normalMapUrl` / `uNormalMap` hybrid with 16-bit Sobel fallback) + Blinn-Phong specular + 14-step depth-aware screen-space shadow raymarching on `point-light`. Probed CPU container (4 AVX2/FMA cores, 12 GiB RAM) and integrated 100% local CPU ONNX models: `depth-anything-v2-base` (`q8`, 768px edge, fallback `small`), OpenCV **LaMa** (`inpainting_lama_2025jan.onnx`, 512px FFC inpainting composited onto HD background), **MoGe-2 ViT-S** surface normals (`moge-2-vits-normal-onnx`), and optional Pro `BiRefNet_lite-ONNX` (`fp16`) matting via `--engine birefnet`. Added `/api/inpaint-plate`, `/api/estimate-normals`, CLI `npm run inpaint-plate` & `npm run estimate-normals`, UI controls (`Нейро-фон (LaMa)`, `AI Нормали`, `?overlay=normals`), generated real LaMa Clean Plate + MoGe-2 normal map on `twilight-balcony-9x16`, fixed `buildHighResBackgroundPlate` so supplied HD Clean Plates are never overwritten by midground occluders, and added 4 unit test suites (`42/42` tests passing, live API & Playwright verified with `0` console errors).

- **[ISSUE-007]** Extensible Story-Life VFX: `custom-canvas` Z-Occluded Procedural Actors & `puppet-sway` Anchored Object Motion (Showcase Strictly on `twilight-balcony-9x16`)
  - **Status:** `fixed-pending-review` *(awaiting user visual sign-off on `Балкон · 9:16`)*
  - **Resolution:** Added zero-dependency `custom-canvas` (offscreen `<= 768px` Canvas2D -> `THREE.CanvasTexture`, static script registry `src/scenes/scripts/registry.ts`, exact POM parallax lock, per-pixel `uDepthMap` Z-occlusion, comic-gutter protection, proper unmount/scene-switch disposal) and `puppet-sway` (anchored `pendulum | bend | breathe` GLSL inverse-warp strictly inside SlimSAM/polygon spatial mask + `depthRange` with `0` displacement at `pivot` and clean vacated-side background infill). Hardened `maskAtlas.ts` & `ParallaxViewport.tsx` to fail-closed (all-zero mask) on missing/loading `maskUrl` (`combineProceduralAndExternalMask` + `createEmptyMaskTexture`). Showcased strictly on `src/scenes/00-vertical-twilight-balcony.json` only (other 5 scenes untouched): `twilight-street-walkers` walking silhouettes along the lower curving cobblestone street (`depthRange: [0.04, 0.27]`, strictly behind balcony railing & girl) and SlimSAM+rect-locked `lantern-sway` (`twilight_balcony_mask_lantern.png`, `pivot: [0.155, 0.218]`, `±2.3°`). Added Director's Monitor `Холст`/`Маятник` inspector controls, dense 10-badge `?overlay=masks` anti-overlap layout, `SCENE_WORKFLOW.md` authoring guide, and 5 unit test suites (`38/38` tests green, Playwright pixel-diff verified `outsideLanternPx = 0` on `t=0.6`/`2.4`, plus `t=4.8`, `?fx=0`, `?overlay=masks`, eye-toggles, and 2× zoom crops with `0` console errors).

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
