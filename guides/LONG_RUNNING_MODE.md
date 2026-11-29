# Long-Running Mode (Multi-Session Harness)

> Load this guide only for large greenfield builds or multi-session epics (10+ features). Adapted from Anthropic's *Effective Harnesses for Long-Running Agents*.

## Why Markdown Task Lists Fail at Scale
Over many sessions, free-form Markdown checklists suffer from **Markdown corruption** (models accidentally reformat, reorder, or drop lines). When tracking dozens of atomic features, use a structured JSON file (`docs/tasks.json`) alongside `docs/WORKLOG.md`.

## Two-Phase Architecture

### Phase 1: Initializer Pass (Runs Once)
1. Parse the product specification into discrete, user-verifiable features in `docs/tasks.json` (using `templates/tasks.json`), all starting with `"passes": false`.
2. Ensure an executable startup/smoke command exists in `docs/CONTEXT.md`.
3. Create the baseline app skeleton and verify it builds and runs cleanly before finishing.
4. Record baseline status in `docs/WORKLOG.md`.

### Phase 2: Worker Loop (Repeatable)
Within each session, execute tasks **sequentially and atomically** (you may finish multiple tasks in one session, but never interleave unfinished tasks):
1. **Orient & Health Check:** Read `docs/CONTEXT.md`, top of `docs/WORKLOG.md`, and `docs/tasks.json`. Run the baseline smoke test *before* editing anything. If the baseline is broken, fix it first.
2. **Pick Next Atomic Feature:** Select the highest-priority item with `"passes": false`.
3. **Implement & Verify E2E:** Verify from a real user's perspective (headless browser, API round-trip, CLI execution)—not just unit tests or mocks.
4. **Update `docs/tasks.json` Safely:**
   - **NEVER** delete, rename, or reorder existing entries in `docs/tasks.json`.
   - **ONLY** flip `"passes": true` (and fill `"verifiedAt"` / `"evidence"`) after post-final-edit E2E checks pass.
5. **Archive at Scale:** If `docs/tasks.json` exceeds ~50 tasks across completed milestones, archive completed phases to `docs/archive/tasks-phase-N.json` to keep active context lean.
