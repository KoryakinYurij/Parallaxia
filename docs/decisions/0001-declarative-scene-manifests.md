# ADR-0001: Declarative JSON Scene Registry

- **Status:** `Accepted`
- **Date:** 2026-11-24
- **Scope:** `src/scenes/`, `src/engine/depthPipeline.ts`, `vite.config.ts`, `SCENE_WORKFLOW.md`

## Context & Decision Drivers

- Hardcoding scene presets and depth blueprints inside TypeScript files slows iteration and risks breaking runtime code whenever new photography is added.
- Production builds must continue resolving root-relative image URLs (`/src/assets/images/...`) referenced inside JSON manifests.

## Considered Options

1. **Auto-discovered `src/scenes/*.json` via `import.meta.glob` + runtime schema validation** — zero TypeScript edits per scene, validated in both runtime registry and unit tests.
2. **Hardcoded TypeScript preset array** — rejected because every new scene requires editing TS source and duplicates validation logic.

## Decision

- `src/scenes/registry.ts` eagerly globs `./*.json`, validates each entry via `parseAndValidateSceneManifest()`, and sorts by `order` then `id`.
- `vite.config.ts` copies `src/assets` into `dist/src/assets` in `closeBundle` so JSON `imageUrl` / `depthMapUrl` / `cleanPlateUrl` paths work identically in dev and prod.

## Invariant (Do Not Break)

> **Critical:** Future agents must preserve this unless explicitly superseding this ADR.

- Every file in `src/scenes/*.json` must validate cleanly under `parseAndValidateSceneManifest` with a unique `id` and non-empty `blueprint.regions` (enforced by `src/engine/depthPipeline.test.ts`).
- Do not remove the `copy-unbundled-src-assets` plugin in `vite.config.ts` while manifests reference `/src/assets/...`.
