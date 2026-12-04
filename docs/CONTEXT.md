# Project Context — Parallaxia (Agent-First 2.5D VFX Compositing Studio)

> **Hard Cap (`<100` lines):** Static project passport. Store **ONLY non-inferable facts** (mission, commands, verification rules, hidden coupling). Operational lessons belong in `docs/MEMORY.md`; architecture & rebuild specs live in `docs/decisions/0006-agent-first-vfx-compositing-architecture.md`.

- **Goal:** **Agent-First 2.5D VFX Compositing Studio** (100% local, zero paid API keys). Built so the AI agent—not the user clicking generic overlay buttons—analyzes photographs, extracts local ONNX depth maps & object masks, composes depth-occluded scene-aware VFX layers in declarative `src/scenes/*.json` manifests, inspects frames deterministically, and lets the user review layers & export `.mp4` (`9:16` Reels/Shorts or original aspect).
- **Current Implementation vs. Active Rebuild:**
  - *Live now (`ADR-0006` Stages 1–3 + `ISSUE-007`/`ISSUE-008`):* Local server-side ONNX vision & neural toolkit (`src/engine/depthService.ts` `Depth Anything V2 Base q8` fallback `small`; `src/engine/visionService.ts` `SlimSAM-77 q8`, `BRIA RMBG-1.4 q8`, optional Pro `BiRefNet-Lite fp16`; `src/engine/neuralToolkit.ts` **LaMa 512** clean-plate inpainting & **MoGe-2 ViT-S** surface normals), Linear HDR + C1 Filmic + 16-bit `R16F` depth + 12-tap Depth-Aware Gather Bokeh + normal/shadow-lit 7-module WebGL2 VFX compositing engine (`src/engine/effects/`), **Director's Monitor + Scene FX Layer Inspector** (`TopBar.tsx`, `BottomDock.tsx`), Hybrid POM + 3-layer LDI / LaMa Clean Plate renderer, multi-panel comic isolation, deterministic `?t=<sec>` / `?fx=0` / `?overlay=masks|normals` hooks, and WebCodecs `.mp4` export.
  - *Review queue (`docs/ISSUES.md`):* `ISSUE-008` (SOTA items 1–4 + local ONNX upgrades) and `ISSUE-007` are `fixed-pending-review` awaiting user visual sign-off.
- **Runtime Constraints:**
  - Port `3000` via `server.ts` (Express + Vite middleware in dev; static `dist/` in prod; 24 MB JSON body limit; exposes `GET /api/depth-status`, `GET /api/vision-status`, `POST /api/depth-estimate`, `POST /api/analyze-photo`, `POST /api/extract-mask`, `POST /api/inpaint-plate`, `POST /api/estimate-normals`).
  - Local ONNX caches live at `./.cache/huggingface` and `./.cache/onnx` (gitignored). All `@huggingface/transformers` / `onnxruntime-node` / `sharp` modules (`depthService.ts`, `visionService.ts`, `neuralToolkit.ts`) are **strictly server/CLI-only** (never import in client bundles).
  - `DISABLE_HMR=true` in preview container: restart dev server before any Playwright check or code will be stale.
  - Headless Chromium uses CPU WebGL2 (SwiftShader): `ParallaxViewport.tsx` auto-detects software GL, lowers raymarch steps (`18 -> 10`), and paces frames via `fenceSync` `afterDraw()`. Stay on **WebGL2 GLSL** (no WebGPU/TSL rewrite).
  - Root-relative asset paths (`/src/assets/images/...`) are copied into prod builds by `copy-unbundled-src-assets` in `vite.config.ts`—do not remove it.
  - In a Git checkout use history and working-tree status alongside live code and project docs. In archive-based sandboxes without `.git`, use live code, `docs/WORKLOG.md`, `docs/ISSUES.md`, and `docs/decisions/`.

## Commands (Verified in `package.json`)

- **Dev:** `npm run dev` (`tsx server.ts` on `http://localhost:3000`)
- **Agent Photo Analysis CLI:** `npm run analyze-photo -- --input <path> [--slug <name>]` (`scripts/analyze-photo.ts`)
- **Agent Mask / Matte CLI:** `npm run extract-mask -- --mode <sam|subject> --input <path> [--engine rmbg|birefnet] [--point x,y] [--neg x,y] [--fuse-depth <path|auto>]` (`scripts/extract-mask.ts`)
- **Neural Clean-Plate CLI (LaMa):** `npm run inpaint-plate -- --input <path> [--depth <path|auto>] [--fg-cut 0.34] [--dilation 9] [--out <path>]` (`scripts/inpaint-plate.ts`)
- **Neural Normals CLI (MoGe-2):** `npm run estimate-normals -- --input <path> [--out <path>]` (`scripts/estimate-normals.ts`)
- **Unit / Manifest Tests:** `npx --yes tsx --test src/engine/depthPipeline.test.ts` (validates pure math/aspect/normalization/HDR/bokeh/vision/effects helpers AND every `src/scenes/*.json` manifest)
- **Typecheck / Lint:** `npm run lint` (`tsc --noEmit`)
- **Build:** `npm run build` (`vite build`)

## Verification & Smoke Contract (How to Judge "Done")

- **Baseline Check:** Run `npx --yes tsx --test src/engine/depthPipeline.test.ts`, `npm run lint`, and `npm run build` before and after edits.
- **API Smoke Check:** Verify `GET /api/vision-status`, `POST /api/depth-estimate`, `POST /api/analyze-photo`, `POST /api/extract-mask`, `POST /api/inpaint-plate`, and `POST /api/estimate-normals` when server/ONNX code changes.
- **E2E / Visual / Runtime Check:** Restart dev server on `:3000`, open in headless Chromium (`playwright-cli`), confirm 0 console errors and 0 failed HTTP requests, and verify affected states via URL overrides:
  - Scene playback & aspect crop: `/?scene=<id>&aspect=<original|9:16|1:1|16:9>&tab=scene&overlay=final&pipeline=pom&t=<sec>`
  - Comic multi-panel modes: `/?scene=comic-midnight-express-9x16&tab=comic&comic=<living-page|cinema-tour|off>&paused=1`
  - Depth heatmap, Normals & Mask/Zone inspection: `/?scene=<id>&tab=depth&overlay=heatmap|normals` and `/?scene=<id>&overlay=masks&t=<sec>`
  - LDI / Inpaint & 3D Exploded: `/?scene=<id>&tab=layers&pipeline=pom` and `&pipeline=exploded`
  - Flags: `&dock=0` (collapsed dock), `&paused=1` (freeze camera rig), `&t=<sec>` (deterministic synced timestamp), `&fx=0` (raw before/after VFX bypass).
- **Human Sign-Off Required:** Depth silhouette quality, VFX integration realism (occlusion, light wrap, lighting), and visual layout stay `fixed-pending-review` until user approval.

## Hidden Coupling & Blast Radius

- `src/engine/depthPipeline.ts`, `src/engine/visionAnalysis.ts`, & `src/engine/effects/schema.ts` -> pure math/manifest/vision/VFX modules (zero Node/ONNX/Three.js imports) -> **must run** `depthPipeline.test.ts` + visually check `tab=depth&overlay=heatmap`, `overlay=masks`, and `tab=layers`.
- `src/engine/depthService.ts`, `src/engine/visionService.ts`, & `src/engine/neuralToolkit.ts` -> server/CLI-only ONNX + `sharp` services (`server.ts`, `scripts/*`) -> never import from client components; always keep `allowFilePath: false` on HTTP routes and channel-stride-safe `b-w` resize in `sharp`.
- `src/engine/types.ts` -> coupled with `parseAndValidateSceneManifest` (`depthPipeline.ts`), `effects/schema.ts`, `src/scenes/*.json`, and `SCENE_WORKFLOW.md`.
- `src/components/BottomDock.tsx` height / tab state -> coupled with `ParallaxViewport.tsx` framing offsets (`targetFrameY`, `marginH`, `matteRectRef`, `guideOverlayRef`, `maskOverlayRef`, and brush pointer math).
- `src/engine/shaders.ts` & `src/engine/effects/glslModules.ts` uniforms -> tightly coupled to `ParallaxViewport.tsx` uniform initialization, `effects/maskAtlas.ts` RGBA channels (`shaderMaskTex0/1`, `particleMaskTex`, `customCanvasMaskTex`), `src/scenes/scripts/registry.ts`, and per-frame updates -> verify `pom`, `comic`, `masks`, and `ldi`/`exploded` pipelines.
- `src/engine/videoExporter.ts` (`mp4-muxer` + WebCodecs `VideoEncoder`) -> coupled with `ParallaxViewport.tsx` (`exportingRef`, `renderDeterministicFrame`, `computeSyncedSimTime`) and `ExportModal.tsx`.

## Specialized Docs (Read Only When Relevant)

- `docs/decisions/INDEX.md` — Architecture Decision Records and module invariants (start with `ADR-0006` for the Agent-First VFX direction).
- `SCENE_WORKFLOW.md` — Agent VFX Scene Authoring Playbook for turning new user photos into 2.5D composited scenes.
