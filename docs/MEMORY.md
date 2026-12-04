# Project Memory & Learned Rules

> **Hard Cap (`<150` lines):** Read at startup. Holds durable operational lessons, hidden tool/API traps, and user preferences.
> **Rules:**
> 1. **Hierarchy of Truth:** Code > `CONTEXT.md` & active ADRs (`docs/decisions/`) > `MEMORY.md`.
> 2. **Filter Before Writing:** Add a rule only if repeated `>=2x`, hidden from code, or user-corrected—always include `(why)`.
> 3. **Update/Replace, Never Duplicate:** When code changes make an old lesson obsolete or wrong, **update or delete** the old bullet instead of appending a second version.
> 4. **Lazy Offload (`docs/memory/`):** When this file approaches ~120–150 lines, group domain-specific lessons into flat kebab-case files (`docs/memory/<topic>.md`) and leave a 1-line link below.

## Global Lessons & User Preferences

- **Living photos: start with [the living-photo brief](memory/living-photo-roadmap.md)** (why: the user clarified on 2026-12-04 that the goal is a convincing frozen-but-living moment, not a technically successful export; this brief consolidates evidence, lessons and the next A/B scene).

- **Product North Star — Agent-First VFX Compositing, NEVER flat consumer filter overlays** (why: user explicitly corrected the direction on 2026-11-25 — this app exists to make *the agent's* photo analysis and scene-aware compositing faster, easier, and cinema-grade; user always collaborates with the agent rather than clicking generic "slap mist/dust on top of the image" UI buttons, which look amateurish).
- **Every visual effect must integrate physically into the photo's 3D space** (why: user requires fog/mist behind subjects rather than over faces, emitters anchored to real scene objects like lanterns/windows, light wrap on foreground edges, and localized masked motion rather than wobbling solid architecture).
- **Keep 100% local open-source CPU ONNX + WebGL2 simplicity, zero paid API keys, `9:16` primary format** (why: user has no paid API keys and works inside a 4-core AVX2 / 12 GiB RAM CPU-only container; stay on local ONNX models — `depth-anything-v2-base q8` fallback `small`, `slimsam-77-uniform q8`, `RMBG-1.4 q8` / optional `BiRefNet_lite fp16`, OpenCV `LaMa 512`, `MoGe-2 ViT-S` normals — and WebGL2 GLSL; do NOT introduce Python/ComfyUI, heavy FP32 diffusion, or WebGPU/TSL rewrites).
- **Use Russian UI copy across the studio** (why: all existing navigation, labels, modals, and `metadata.json` are authored in Russian).
- **Always restart the dev server before Playwright browser captures** (why: `DISABLE_HMR=true` disables Vite HMR/watching in preview, so captures without a restart inspect stale builds).
- **Never add `backdrop-filter` / frosted glass overlays over the WebGL canvas** (why: software WebGL + compositor backdrop-filter severely degrades frame pacing in headless Chromium; `BottomDock.tsx` intentionally uses opaque `#131720`).
- **Close headless Chromium sessions (`playwright-cli close` / `EXIT` trap)** after visual checks (why: orphaned WebGL tabs keep burning container CPU/RAM on SwiftShader).
- **Keep `lumaMax` off subjects with bright specular highlights** (why: bright highlights on vases/figures drop out of the foreground mask and create holes in the depth map; see `SCENE_WORKFLOW.md`).
- **Never import `src/engine/presets.ts` or `src/scenes/registry.ts` inside pure Node `tsx --test` tests** (why: `registry.ts` uses Vite's `import.meta.glob`, which throws under plain Node ESM).
- **Never import ONNX/`sharp` server modules (`src/engine/depthService.ts`, `src/engine/visionService.ts`) from client components** (why: they load native `onnxruntime-node` and `sharp` on Node.js only; keep pure math in `depthPipeline.ts` / `visionAnalysis.ts`).
- **Always chain `.toColourspace('b-w').raw().toBuffer({ resolveWithObject: true })` and index by `info.channels` when resizing 1-channel raw depth/mask buffers in `sharp`** (why: implicit channel expansion in `sharp` raw output causes stride mismatch and horizontal scanline striping in PNGs).
- **Erode silhouette halo bands before sampling local background reference depth in depth-matte fusion** (why: neural depth maps bleed bright foreground depth 3–6 px outside the true silhouette; including those halo pixels in `bgCore` pollutes `localBg` and leaves a residual halo).
- **Transformers.js v4 local ONNX signatures:** `Xenova/slimsam-77-uniform` (`dtype: 'q8'`) expects 4D `input_points: [[[[x,y], ...]]]` + 3D `input_labels: [[[1, 0, ...]]]` for multi-point single-object prompts; `briaai/RMBG-1.4` (`dtype: 'q8'`) expects `model({ input: pixel_values })` and returns `output` tensor `[1,1,1024,1024]` in `[0..1]`.
- **Sync HTML overlays above the WebGL matte imperatively via DOM ref inside `updateFrame` (never via `setTimeout` state snapshots)** (why: SwiftShader frame pacing delays `smoothFrameY` convergence past fixed timeouts, shifting guide rectangles by ~15–20px).
- **Configure WebCodecs `VideoEncoder` with `latencyMode: 'realtime'`, `bitrateMode: 'variable'` (with fallback) and an opaque `{ alpha: false }` 2D capture canvas** (why: cuts software H.264/SwiftShader 4s MP4 encode time by ~30% while preserving full 30 fps zero-drop ISO BMFF output).
- **Set `premultiplyAlpha = false` when packing multiple grayscale spatial masks into RGBA `THREE.DataTexture` channels** (why: premultiplied alpha zeroes R/G/B mask channels wherever channel A is 0, breaking independent per-effect spatial masking).
- **Sample `god-rays` angular noise & shimmer from continuous unit-circle `dirFromOrigin` (`cos/sin`) instead of raw `atan(dy, dx)` or periodic `sin(ang * rayCount)`** (why: periodic sine spokes look like a starburst, and raw `atan` introduces a visible horizontal branch-cut seam across the negative-X axis to the left of right-side light origins).
- **Key `buildPackedEffectMaskAtlas` rebuilds on `computeEffectMaskSignature` (spatial mask geometry only), not the full `effects[]` array** (why: rebuilding 256×256 RGBA mask textures on every opacity slider change causes frame stutter during interactive intensity trimming).
- **Do not combine `--box` with multiple `--point` flags in `SlimSAM-77 q8` (`extract-mask`)** (why: the ONNX model accepts at most 4 inputs and silently drops `input_boxes` when 5 inputs are provided; multi-point positive + negative prompts alone achieve `IoU > 0.94`).
- **Always fail-closed (all-zero mask) when an effect's `maskUrl` fails to load or is still loading asynchronously** (why: falling back to the unconstrained procedural all-white mask or `identityMaskTex` on 404/preload causes `puppet-sway` to warp the entire balcony/foreground across the depth corridor instead of only the masked object).
- **Keep sampled color/canvas textures at `THREE.NoColorSpace` and `renderer.toneMapping = THREE.NoToneMapping` when custom GLSL shaders do IEC `srgbToLinear -> Filmic -> linearToSrgb`** (why: letting Three.js decode sRGB on upload AND running `srgbToLinear` in GLSL double-gammas midtones dark, while Three.js ACESFilmic on top of GLSL Filmic crushes contrast).
- **Never paste `sourceCanvas` (`hdValid`) back on top of a supplied HD/LaMa `cleanPlateCanvas` in `buildHighResBackgroundPlate`** (why: a Clean Plate already removes both foreground and midground occluders; drawing `sourceCanvas` over pixels `< foregroundCut` paints a ghost copy of midground subjects onto the back LDI/POM plane).

## Topic Files (`docs/memory/` — Open Only When Relevant)

<!-- Create docs/memory/<topic>.md only once a domain accumulates multiple lessons. -->
