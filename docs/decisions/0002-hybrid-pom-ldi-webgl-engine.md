# ADR-0002: Hybrid POM + LDI WebGL Engine & Software-GL Loop

- **Status:** `Accepted`
- **Date:** 2026-11-24
- **Scope:** `src/components/ParallaxViewport.tsx`, `src/engine/shaders.ts`, `src/engine/imageProcessor.ts`

## Context & Decision Drivers

- Pure 3-plane LDI slicing tears continuous perspective surfaces (floors, tables), while pure Parallax Occlusion Mapping (POM) stretches foreground-to-background disocclusion edges.
- Preview and automated verification run in headless Chromium on CPU SwiftShader without a hardware GPU; naive 60Hz `requestAnimationFrame` loops stall Playwright captures.

## Considered Options

1. **Hybrid POM raymarching + foreground-cut disocclusion inpainting/Clean Plate blend, alongside optional 3-layer LDI / Exploded 3D views** — smooth continuous planes with clean silhouettes.
2. **Pure 3-plane LDI only** — rejected due to visible horizontal seam tears across receding floors and workbenches.

## Decision

- `ParallaxViewport.tsx` mounts `THREE.WebGLRenderer` once (`useEffect(..., [])`), reads live React state via `stateRef`, updates CanvasTextures in place without tearing down the context, and switches to `fenceSync` `afterDraw()` pacing when `detectSoftwareGl()` is true.
- `POM_FRAGMENT_SHADER` blends `uInpaintedBgMap` (or HD Clean Plate) only across `uForegroundCut` depth drops so midground details stay sharp.

## Invariant (Do Not Break)

> **Critical:** Future agents must preserve this unless explicitly superseding this ADR.

- Never tear down/recreate `WebGLRenderer` on React state or scene updates; swap and dispose `THREE.Texture` instances instead.
- Never call React `setState` inside the per-frame WebGL `tick()` loop.
- Preserve software-GL detection (`detectSoftwareGl()`) and `afterDraw()` throttling so headless browser verification never hangs.
