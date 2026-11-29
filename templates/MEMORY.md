# Project Memory & Learned Rules

> **Hard Cap (`<150` lines):** Read at startup. Holds durable operational lessons, hidden tool/API traps, and user preferences.
> **Rules:**
> 1. **Hierarchy of Truth:** Code > `CONTEXT.md` & active ADRs (`docs/decisions/`) > `MEMORY.md`.
> 2. **Filter Before Writing:** Add a rule only if repeated `>=2x`, hidden from code, or user-corrected—always include `(why)`.
> 3. **Update/Replace, Never Duplicate:** When code changes make an old lesson obsolete or wrong, **update or delete** the old bullet instead of appending a second version.
> 4. **Lazy Offload (`docs/memory/`):** When this file approaches ~120–150 lines, group domain-specific lessons into flat kebab-case files (`docs/memory/<topic>.md`) and leave a 1-line link below. If topic links themselves ever grow large (>30–40), merge related topics or add `docs/memory/INDEX.md`.

## Global Lessons & User Preferences
- `<Example: Restart dev server before browser captures (HMR is disabled in preview)>`

## Topic Files (`docs/memory/` — Open Only When Relevant)
<!-- Create docs/memory/<topic>.md only once a domain accumulates multiple lessons. -->
- `<Example: [build-and-ci.md](./memory/build-and-ci.md) — Docker, env flags, and CI runner quirks>`
