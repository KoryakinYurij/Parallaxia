# Project Context — <Project Name>

> **Hard Cap (`<100` lines):** Static project passport. Store **ONLY non-inferable facts** (commands, verification rules, hidden coupling). Operational lessons and user preferences belong in `docs/MEMORY.md`.

- **Goal:** <1–2 sentences on what the product does and who uses it.>
- **Runtime Constraints:** <Only non-obvious constraints, e.g., Node/Python version quirks, no GPU in container, SSR boundaries, static asset paths.>

## Commands (Verified in Repo Config)
- **Install:** `<cmd>`
- **Dev:** `<cmd>`
- **Unit / Integration Tests:** `<cmd>`
- **Typecheck / Lint:** `<cmd>`
- **Build:** `<cmd>`

## Verification & Smoke Contract (How to Judge "Done")
- **Baseline Check:** `<fastest command(s) confirming app builds and core logic passes before editing>`
- **E2E / Visual / Runtime Check:** `<e.g., start dev server on port X, verify 0 console/5xx errors, test critical flow A -> B -> C, capture required viewports/angles>`
- **Human Sign-Off Required:** `<e.g., visual polish, aesthetic layout, subjective UX; use status fixed-pending-review until approved>`

## Hidden Coupling & Blast Radius
- `<file/module A>` -> affects `<B, C, D>` -> **must also check** `<specific view/test>`

## Specialized Docs (Read Only When Relevant)
- `docs/decisions/INDEX.md` — Architecture Decision Records and module invariants.
- `<docs/SOME_DOMAIN_GUIDE.md>` — <1-line description of when to open it>
