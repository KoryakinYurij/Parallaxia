# ADR-0004: Multi-Panel Comic Auto-Detection, Per-Panel Depth & Zero-Bleed Shader Isolation

- **Status:** `Accepted`
- **Date:** 2026-11-24
- **Scope:** `src/engine/depthPipeline.ts`, `src/engine/depthService.ts`, `server.ts`, `src/engine/shaders.ts`, `src/components/ParallaxViewport.tsx`, `src/scenes/01-comic-two-scenes-9x16.json`

## Context

Users often upload 2-panel (or 3-panel) comic/storyboard pages in `9:16` vertical or side-by-side layouts and want each panel animated cleanly—either simultaneously as a "Living Page" (`Живая страница`) with straight, unwarped borders, or sequentially as a full-bleed "Cinema Tour" (`Кино-комикс`). Running monocular depth across an entire comic page merges depth scales across unrelated scenes and warps the white/black gutters during parallax raymarching.

## Decision

1. **Inset Gutter Detection (`detectComicPanels`):** Probe horizontal rows inset 4% horizontally (and vertical columns inset 4% vertically) to ignore subtle page-edge vignettes, detect uniform white/black/solid gutters, validate per-panel visual texture variance (`>= 12`), and return up to 4 normalized top-left `ComicPanelRect` regions (plus manual `split-2-v`, `split-2-h`, `split-3-v` presets with adjustable split ratio).
2. **Independent Per-Panel ONNX Depth (`depthService.ts` + `POST /api/depth-estimate`):** When `panels` (`>= 2`) are provided, crop each panel via `sharp`, run Depth Anything V2 Small (ONNX q8) independently per panel, normalize each panel to `[0.02..0.98]`, and composite onto a flat neutral `128` gutter canvas using `.toColourspace('b-w').raw().toBuffer({ resolveWithObject: true })` with channel-stride-safe copying.
3. **Zero-Bleed Shader Clamping (`POM_FRAGMENT_SHADER`):** Pass `uPanelCount`, `uPanelRects[4]` (WebGL bottom-left UV), and phase-offset `uPanelOffsets[4]`. Clamp parallax raymarch and bokeh taps strictly inside each pixel's containing panel rect; pixels outside all panel rects (gutters/borders) sample directly at static UV with zero parallax displacement.
4. **Imperative Guide Overlay Sync:** In `ParallaxViewport.tsx`, lock the comic panel guide container (`guideOverlayRef`) directly to `matteRectRef.current` inside `updateFrame` when box coordinates change by `>= 0.5px` (zero React `setState` in the render loop, zero `setTimeout` drift).

## Invariants (Do Not Break)

- **Gutters stay static and bleed-free:** When `uPanelCount > 0`, shader UV sampling inside a panel must clamp strictly within its `uPanelRects[k]` bounds, and pixels in gutters must never displace.
- **No false positives on single-scene artwork:** `detectComicPanels` must return `detected: false` on normal continuous single-scene photography/illustrations (`depthPipeline.test.ts` guards this).
- **1-channel `sharp` safety:** Any raw single-channel depth resize in `depthService.ts` must enforce `.toColourspace('b-w')` and index by `info.channels` so horizontal scanline striping cannot recur.
