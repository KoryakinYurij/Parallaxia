# Archived Issues & Historical Milestones

> Do not load during normal startup (per `AGENTS.md`). Kept strictly for historical traceability of pre-pivot milestones (`ISSUE-000`..`ISSUE-003`).

- **[ISSUE-003]** Legacy Stage 3: Global Living Effects & Direct H.264 `.mp4` Export
  - **Status:** `verified` *(partial — MP4 export retained)* / **Superseded by `ADR-0006` & `ISSUE-005`** *(2026-11-25)*
  - **Outcome:** Deterministic client-side `.mp4` (H.264 + VP9 fallback) export via WebCodecs `VideoEncoder` + `mp4-muxer` (`src/engine/videoExporter.ts`) was verified and **retained**. The flat global `uLightRays`, `uAmbientSway`, and unoccluded `PARTICLE_*` snow/embers overlays were rejected by the user during review because they paint over foreground subjects instead of integrating into 3D scene depth — replaced by the Agent-First VFX Compositing rebuild (`ISSUE-004`..`006`).

- **[ISSUE-002]** Multi-Panel Comic Auto-Detector & Dual Playback Modes (2+ scenes in one image)
  - **Status:** `verified` *(2026-11-24 — retained foundation)*
  - **Resolution:** Added gutter-aware `detectComicPanels`, per-panel ONNX depth estimation (`POST /api/depth-estimate` with `panels`), zero-bleed per-panel UV clamping in `POM_FRAGMENT_SHADER`, `Living Page` & `Cinema Tour` playback, pixel-locked imperative guide overlay, and `01-comic-two-scenes-9x16.json`.

- **[ISSUE-001]** Local AI Depth (Depth Anything V2 Small ONNX), Framing & `9:16` Pipeline
  - **Status:** `verified` *(2026-11-24 — ONNX depth & 9:16 framing retained; consumer mood presets to be retired in `ISSUE-006`)*
  - **Resolution:** Added server-side Depth Anything V2 Small q8 (`src/engine/depthService.ts`), longest-edge processing bounds, `Авто / 9:16 / 1:1 / 16:9` cover-crop framing, zero-letterbox `720×1280` exports, and `00-vertical-twilight-balcony.json`.

- **[ISSUE-000]** Agent Harness Kit Initialization & Baseline Health Verification
  - **Status:** `verified` *(2026-11-24)*
  - **Resolution:** Installed `AGENTS.md`, `templates/`, `guides/`, initialized `docs/` memory/ADR layout, and verified baseline tests/lint/build/browser smoke pass.
