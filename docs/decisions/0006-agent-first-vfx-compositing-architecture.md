# ADR-0006: Agent-First 2.5D VFX Compositing Architecture

- **Status:** `Accepted`
- **Date:** 2026-11-25
- **Scope:** `scripts/`, `server.ts`, `src/engine/`, `src/scenes/`, `src/components/`, `SCENE_WORKFLOW.md`
- **Supersedes (Partially):** `ADR-0005` (supersedes flat global particle/ray/sway overlays; **retains** deterministic WebCodecs `.mp4` export invariants) and shifts `ADR-0003`'s consumer "1-click mood preset" focus toward an agent-authoring workflow (retaining server-only ONNX + 9:16 cover-crop export invariants).

## Context & Decision Drivers

- Stages 1–3 drifted toward a consumer "1-click filter app" where clicking Dust/Mist/Rain/Snow/Embers overlays flat particles (`renderOrder = 4`, no `uDepthMap` test), hardcoded top-left sine rays, and unmasked background wobble directly on top of the photo.
- The user's **true goal** is an **Agent-First 2.5D VFX Compositing Studio**: the user brings photographs to the AI agent, and the **agent** visually analyzes each image, extracts accurate depth & object masks, and intentionally embeds scene-aware effects (e.g., mist sitting *behind* a person with edge light wrap, sparks emitted *from* a lantern, rain strictly *outside* a window, foliage/water moving via masked flowmaps).
- Hard constraints: **100% local, zero paid API keys, zero Python/ComfyUI/GPU dependency** — everything must execute reliably inside this Node.js + `@huggingface/transformers` (CPU ONNX `q8`) + Three.js WebGL2 (SwiftShader-safe) environment.

## Decision

Rebuild the VFX, tooling, and UI layers across 3 sequential stages (`ISSUE-004` -> `ISSUE-005` -> `ISSUE-006`):

### 1. Local Agent Vision & Masking Toolkit (`ISSUE-004`)
Extend the existing server-only ONNX stack (`@huggingface/transformers` + `onnxruntime-node` + `sharp`, CPU `q8`) with agent-callable CLI scripts & API endpoints:
- **Depth + Diagnostic Probe Grid (`analyze-photo`):** Runs `onnx-community/depth-anything-v2-small` (`q8`), extracts dominant palette & black-level floor, and renders a visual `0..1` coordinate + per-cell depth readout overlay so the agent inspects exact `(x, y, depth)` coordinates without guessing.
- **Promptable Object Masking (`Xenova/slimsam-77-uniform`):** Point/box-prompted local ONNX segmentation so the agent can cut pixel-accurate masks for specific objects (person, window, river, foliage, lantern) into `/src/assets/images/<slug>_mask_<name>.png`.
- **Foreground Hair/Edge Matting (`briaai/RMBG-1.4` `q8` or `Xenova/modnet`):** Crisp subject alpha matte that can be fused with depth maps to eliminate soft silhouette halos.
- **Deterministic Inspection Hooks:** Support `?t=<seconds>` exact-timestamp rendering and `?overlay=masks` zone/mask visualization for automated Playwright visual critique.

### 2. Modular Z-Depth VFX Compositing Engine (`ISSUE-005`)
Replace the single global `atmosphere` / `lightRays` / `ambientSway` toggles with a composable **`effects: SceneEffectLayer[]`** stack in `src/scenes/*.json` (and modular shader/effect definitions under `src/engine/effects/`), incorporating 2026 pro VFX compositing standards in WebGL2 GLSL:
- **Universal Layer Controls:** Every effect layer supports `depthRange: [min, max]` + `depthFeather` (true Z-occlusion against `uDepthMap`), spatial bounds (`polygon` / `emitter` / `maskUrl`), color matched to the photo, opacity, and blend mode.
- **`volumetric-fog`:** Procedural multi-octave FBM mist/smoke occluded by `uDepthMap` with **Light Wrap** (softly bleeding background fog/light 3–8 px over foreground silhouette rims), black-level matching, and subtle film grain.
- **`god-rays`:** Real **depth-occluded radial light scattering** (GPU Gems 3 style) anchored at the actual light source `origin: [x, y]` so foreground silhouettes cast real volumetric shadow shafts.
- **`point-light`:** Dynamic glowing/flickering light emitters (lanterns, fire, neon, windows) with **Depth-to-Normal relighting** (Sobel normal reconstruction from `uDepthMap` inside GLSL) so lights physically illuminate nearby surfaces.
- **`flow-motion`:** **Dual-Phase Flowmap UV warping** (Wallpaper Engine / Motionleap seamless loop method) strictly inside an agent-provided mask/polygon for rivers, clouds, smoke, hair, or foliage without warping solid architecture.
- **`depth-particles`:** 3D particles (dust, rain, snow, embers, petals) with **Soft Depth Fade** against `uDepthMap`, emitter/zone bounds, and brightness boost when passing through scene light shafts/emitters.

### 3. Director's Monitor UI (`ISSUE-006`)
- Remove generic consumer "slap filter on whole image" controls from the dock.
- Present a clean **Director's Monitor** (`9:16` / original crop, Play/Pause, timeline scrubber) with a **Scene FX Layer Inspector** listing the agent-authored layers for the active scene (per-layer visibility toggle, intensity trim, Before/After comparison, Depth/Mask inspection views) and deterministic `.mp4` / PNG export.

## Explicit Non-Goals (Do Not Introduce)
- **No WebGPU / TSL rewrite:** Headless Chromium preview relies on SwiftShader WebGL2; stay on WebGL2 `ShaderMaterial`.
- **No Python / ComfyUI / local video diffusion / paid cloud APIs:** Keep 100% Node.js + CPU ONNX `q8` + WebGL2.
- **No giant FP32 matting models (~1 GB BiRefNet):** Use fast CPU `q8` models (`depth-anything-v2-small`, `slimsam-77-uniform`, `RMBG-1.4 q8` / `modnet`).

## Invariants (Do Not Break)

- **No Unoccluded Global Overlays:** Every atmospheric, lighting, or particle effect authored in `effects[]` MUST respect `uDepthMap` occlusion and/or spatial masking; never regress to flat full-frame overlays painted blindly over foreground subjects.
- **Server/CLI-Only ONNX Boundary:** All `@huggingface/transformers`, `onnxruntime-node`, and `sharp` calls (Depth Anything V2, SlimSAM, RMBG) MUST stay strictly in server/CLI modules (never imported into client Vite bundles).
- **Retained WebCodecs MP4 Invariants (from ADR-0005):** Keep `exportingRef` RAF guard during deterministic `exportCanvasSequenceToMp4`, keep opaque `{ alpha: false }` 2D capture canvas, and never include `recording` in `ExportModal`'s state-reset `useEffect` deps.
- **Retained Multi-Panel & Software-GL Invariants (from ADR-0002 & ADR-0004):** Mount `WebGLRenderer` once, keep `detectSoftwareGl()` `afterDraw()` pacing, and never let effects bleed across comic gutters when `uPanelCount > 0`.
