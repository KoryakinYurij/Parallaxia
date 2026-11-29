# ADR-0003: Local Server-Side ONNX Depth (Depth Anything V2) & First-Class 9:16 Framing

- **Date:** 2026-11-24
- **Status:** `Accepted`
- **Scope / Area:** `server.ts`, `src/engine/depthService.ts`, `src/engine/depthPipeline.ts`, `src/engine/imageProcessor.ts`, `src/engine/shaders.ts`, `src/components/ParallaxViewport.tsx`

## Context
Arbitrary uploaded images and vertical `9:16` scenes previously fell back to coarse heuristic depth blueprints (`uploadFallback`), requiring manual depth brush work to look clean. Additionally, `imageProcessor.ts` scaled images by fixed width (`PROC_WIDTH = 320`), inflating `9:16` pixel counts by 3.2×, and WebM/PNG export captured the full letterboxed viewport rather than the active frame crop.

## Decision
1. **Local Server-Side ONNX Depth (`depthService.ts` + `server.ts`):** Run `onnx-community/depth-anything-v2-small` (`dtype: 'q8'`, ~26 MB, cached in `./.cache/huggingface`) via `@huggingface/transformers` (`onnxruntime-node` + `sharp`) behind `GET /api/depth-status` and `POST /api/depth-estimate`. Normalize inverse-depth disparity with `p1.5..p98.5` clamping + `0.72` gamma lift (`normalizeAiDepthBuffer`), then refine client-side with RGB Guided Filter and `softenDepthCliffs`.
2. **Longest-Edge Processing Bounds:** Replace fixed-width sizing with `computeBoundedDimensions` (`MAX_PROC_DIM = 320`, `MAX_DISPLAY_DIM = 1440`) so `9:16` and `16:9` share the same pixel budget.
3. **Shader-Side Cover Crop & Zero-Letterbox Export:** Apply centered `object-fit: cover` UV crop (`uCropScale`, `uCropOffset`) inside both POM and LDI fragment shaders and copy only the live matte rectangle (`matteRectRef`) into an even-dimensioned offscreen canvas (`computeExportDimensions`) for PNG and WebM exports.

## Invariants (Do Not Break)
- **Server-Only Boundary:** `src/engine/depthService.ts` MUST only be imported by `server.ts` (never by Vite client bundles), because it depends on native `onnxruntime-node` and `sharp`.
- **Path Safety:** `estimateDepthMap()` must strictly allow `data:image/...` URLs or resolved paths under `src/assets/images/` (blocking path traversal).
- **Safe Anti-Artifact Defaults:** Auto-uploaded images default to the `Мягкий объём` preset (`28%` parallax) so users get clean motion without rubber edges on the first try.
