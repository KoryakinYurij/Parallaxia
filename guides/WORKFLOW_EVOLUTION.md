# Workflow Evolution & Self-Learning Guide

> Load this guide when capturing recurring lessons, organizing `docs/MEMORY.md` / `docs/memory/`, or proposing an improvement to the universal `Agent Harness Kit`.

## 1. Where Does Each Type of Experience Go?

| Type of Lesson | Where It Belongs | Lifecycle |
| :--- | :--- | :--- |
| **Architectural choice & module invariant** | `docs/decisions/NNNN-title.md` + `INDEX.md` | Immutable; supersede with a new ADR if architecture changes. |
| **Operational pitfall, tool quirk, debugging heuristic, or user preference** | `docs/MEMORY.md` -> offload by domain to `docs/memory/<topic>.md` | Living memory: **update, merge, or delete** when code changes! |
| **One-off debugging trace** | `docs/WORKLOG.md` only | Ephemeral: rolls over to `docs/archive/` after ~300 lines. |
| **Universal flaw in the workflow/kit itself** | `Kit Feedback` in `docs/WORKLOG.md` + callout in user reply | Reviewed by user for inclusion in the master kit repo. |

## 2. The Audit Question Filter & Stale-Memory Hygiene

Before adding an entry to `docs/MEMORY.md` (or `docs/memory/<topic>.md`), verify **at least one** condition holds:
1. The mistake **repeated >= 2 times** or triggered a **Circuit-Breaker**;
2. It is a **hidden trap** in the environment, API, or build tool that cannot be inferred from reading code;
3. It came from an **explicit user correction** (*"always do X / never do Y"*).

**Anti-Drift Rules:**
- **Hierarchy of Truth:** Code > `CONTEXT.md` & active `decisions/` > `MEMORY.md` / `docs/memory/`.
- **Update/Replace, Don't Append:** Before writing a new bullet, check if an older rule covers the same area. If code changed, **replace or delete** the outdated bullet so contradictions never linger.
- **Keep `docs/memory/` Flat:** Name files `docs/memory/<topic>.md` (no nested subfolders). Load topic files **only** when working on that topic. If topic links ever exceed `MEMORY.md`'s 150-line cap, merge related topics or introduce `docs/memory/INDEX.md`—never archive away active lessons.
- **Automate Over Prose:** Once a pitfall is enforced by a unit test, typecheck, or linter, delete the prose rule.

## 3. Evolving the Universal `Agent Harness Kit` (`Kit Feedback`)

When an agent hits a failure caused by a gap in `AGENTS.md` or `templates/` itself (not a bug in the project):
1. Do **not** bloat the local project's `AGENTS.md` with ad-hoc paragraphs.
2. Add a concise `Kit Feedback` block inside the current `docs/WORKLOG.md` entry:
   - **Process Gap:** What went wrong and why existing rules didn't catch it.
   - **Proposed Kit Patch:** Exact 1–3 line change to `AGENTS.md`, `templates/`, or `guides/`.
   - **Line-Budget Check:** How `AGENTS.md` stays `< 90` lines (what to compress or replace).
3. Surface a short **`Kit Feedback`** note in the final message to the user so they can copy it back into the master `agent-harness-kit` repository.

## 4. Foundational Engineering Sources

- **Anthropic — *Effective Harnesses for Long-Running Agents* & Claude Code Auto-Memory (`MEMORY.md` + Topic Files):** Baseline health checks before edits, E2E user-perspective verification, `MEMORY.md` compact index (`<150`–`200` lines to avoid silent truncation) + lazy topic files, and `tasks.json` for long greenfield builds.
- **Anthropic — *Effective Context Engineering for AI Agents*:** Context rot at high token counts, Progressive Disclosure, and episodic-to-semantic memory distillation.
- **ETH Zurich & LogicStar.ai (*Evaluating AGENTS.md*):** Verbose/inferable context files hurt success rates (~-3%) and raise cost (>20%) via the *Obedience Trap*—keep startup instructions ultra-lean and strictly non-inferable.
- **MADR / Michael Nygard ADRs:** Immutable one-file-per-decision records prevent retroactive rewriting and allow lazy loading via `INDEX.md`.
