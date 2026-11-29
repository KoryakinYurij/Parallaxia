# ADR-0005: Living Atmospheric Effects & Deterministic WebCodecs MP4 Export

- **Status:** `Accepted`
- **Date:** `2026-11-24`
- **Scope:** `src/engine/videoExporter.ts`, `src/engine/shaders.ts`, `src/components/ParallaxViewport.tsx`, `src/components/ExportModal.tsx`

## Context

Users needed richer "living still" ambiance (volumetric light shafts, subtle depth-aware breeze, snowfall, and warm glowing embers) plus direct `.mp4` (H.264) downloads ready for iOS/Android/Telegram/Reels/Shorts without relying on real-time `MediaRecorder` WebM capture (which drops frames under heavy shaders or SwiftShader and requires transcoding for iOS/Reels).

## Decision

1. **Zero-Gutter-Bleed Living Effects in `POM_FRAGMENT_SHADER` & Particles:**
   - Added `uTime`, `uLightRays`, and `uAmbientSway` uniforms to `POM_FRAGMENT_SHADER`.
   - `uAmbientSway` modulates UV only on background/upper depth zones (keeping foreground subjects solid) and is clamped strictly inside `uPanelRects[k]` in comic mode so gutters remain 100% static.
   - `uLightRays` projects depth-modulated diagonal volumetric shafts strictly inside active image/panel bounds (never across comic gutters).
   - Extended 3D particle shaders (`PARTICLE_VERTEX_SHADER` / `PARTICLE_FRAGMENT_SHADER`) with mode `4` (`snow`) and mode `5` (`embers`).
2. **Deterministic Offline WebCodecs + `mp4-muxer` Export:**
   - Added `src/engine/videoExporter.ts` wrapping `VideoEncoder` + `mp4-muxer` (`ArrayBufferTarget`, `fastStart: 'in-memory'`).
   - Probes `MP4_CODEC_CANDIDATES` in priority order (`avc1.4d002a` Main -> `avc1.42001f` Baseline -> `avc1.640028` High -> `vp09.00.31.08` fallback) with `latencyMode: 'realtime'` and `bitrateMode: 'variable'` (falling back to minimal config if unsupported).
   - `ParallaxViewport` pauses its live `tick()` loop via `exportingRef.current = true`, steps `renderDeterministicFrame(timeSec)` at exact `1/30 s` intervals, copies the cropped matte to an opaque `{ alpha: false }` 2D canvas, and feeds `VideoFrame` into `VideoEncoder` with queue backpressure (`encodeQueueSize > 8`).
   - WebM (`MediaRecorder`) remains available as a fallback format in `ExportModal`.

## Invariant (Do Not Break)

- Never run live `requestAnimationFrame`/`afterDraw` renders concurrently with `exportCanvasSequenceToMp4` (keep `exportingRef` guard in `ParallaxViewport.tsx`).
- Never let `uAmbientSway` or `uLightRays` bleed across comic gutters (`inPanel` guard + panel UV clamp).
- Never include `recording` in `ExportModal`'s state-reset `useEffect` dependency array (it wipes completion/error banners immediately on export finish).
