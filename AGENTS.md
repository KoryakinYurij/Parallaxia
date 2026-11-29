# AGENTS.md — Universal Agent Workflow & Harness Contract

> Keep this file **domain-agnostic** and **under 90 lines**. Store project specifics in `docs/`. Load `templates/` and `guides/` only on demand (Progressive Disclosure).

## 1. Repository Memory Layout & Hard Caps (`docs/`)

| Path | Role | Hard Cap & Rollover |
| :--- | :--- | :--- |
| `docs/CONTEXT.md` | **Non-inferable** commands, verification contract, hidden coupling. | `<100` lines. Static project passport; update only when commands/coupling change. |
| `docs/MEMORY.md` | Accumulated operational lessons, tool pitfalls, user preferences + topic links. | `<150` lines. Update/replace stale rules (`(why)`); offload details to `docs/memory/<topic>.md`. |
| `docs/decisions/` | `INDEX.md` + immutable `NNNN-short-title.md` ADRs (**why** + invariants). | One file per ADR. If `INDEX.md > 50` lines, move old `Superseded` rows to `docs/archive/`. |
| `docs/ISSUES.md` | Queue (`open` \| `in-progress` \| `fixed-pending-review` \| `verified`). | `<200` lines. Move older `verified` items to `docs/archive/ISSUES-ARCHIVE.md`. |
| `docs/WORKLOG.md` | Chronological handoff log (**newest-first**). | `<300` lines. Move older bottom entries to `docs/archive/WORKLOG-YYYY-MM.md`. |

> Never load `docs/archive/` during normal startup—read it only when explicitly investigating past history. For large greenfield builds (10+ features), also load `guides/LONG_RUNNING_MODE.md`.

## 2. Session Startup Protocol (Mandatory Before Editing)

1. Read `AGENTS.md`.
2. **Cold-Start Init:** If `docs/` or any core file above is missing, initialize from `templates/` (if bundled; otherwise create the minimal `docs/` layout) and fill `docs/CONTEXT.md` strictly with **non-inferable** facts verified from config/code.
3. **Orient:** Read `docs/CONTEXT.md`, `docs/MEMORY.md` (open *only* `docs/memory/<topic>.md` files relevant to your task), `docs/decisions/INDEX.md` (open *only* `NNNN-*.md` ADRs touching your target area), `docs/ISSUES.md`, and the **top 2–3 entries** of `docs/WORKLOG.md`.
4. **Ground Truth:** If Git exists, run `git log -n 5 --oneline` and `git status -s`. **Code beats docs**—if `docs/` contradicts actual code or configs, trust the code and update `docs/`.
5. **Baseline Health Check:** Before making edits, run the baseline test/build/smoke check (or confirm known pre-existing failures) so old bugs are not confused with new regressions.

## 3. Execution, Safety & Self-Learning Rules

- **Sequential Atomic Execution:** You may complete multiple tasks in one session, but execute them **strictly one at a time**: finish, verify, and update `docs/ISSUES.md` for Task A before starting Task B. Never interleave unfinished edits or unrelated refactoring.
- **Respect ADRs:** Never silently break an active `Invariant (Do Not Break)`. To change one, add a new `NNNN-*.md` ADR and mark the old one `Superseded by ADR-NNNN`.
- **Blast Radius & Honest Verification:** Check coupled modules/views listed in `docs/CONTEXT.md`. Report only checks executed **after your final edit**. Visual/subjective fixes stay `fixed-pending-review` until user sign-off.
- **Circuit-Breaker:** After **two consecutive failed attempts** on the same issue, stop editing, log rejected hypotheses in `docs/WORKLOG.md`, and re-evaluate root cause.
- **Two-Tier Learning:** Promote non-architectural lessons to `docs/MEMORY.md` (or `docs/memory/<topic>.md`) only if repeated `>=2x`, hidden from code, or user-corrected; **replace or delete stale rules** when code changes (`Code > CONTEXT/ADRs > MEMORY`). If you spot a gap in the **universal workflow itself**, read `guides/WORKFLOW_EVOLUTION.md` and log a `Kit Feedback` proposal.
- **No Secrets:** Never write API keys, tokens, credentials, or private user data into `AGENTS.md` or `docs/`.

## 4. End-of-Task Checklist

1. Run verification commands and user-perspective checks from `docs/CONTEXT.md` (post-final-edit).
2. Update `docs/ISSUES.md` (status + new regressions), applying rollover if over cap.
3. Add `docs/decisions/NNNN-title.md` + update `INDEX.md` if an architectural rule/invariant changed.
4. Prepend one concise entry to `docs/WORKLOG.md` (and highlight any `Kit Feedback` in your final response to the user).
5. Update `docs/MEMORY.md` (or `docs/memory/<topic>.md`) if a durable lesson was learned or an old one became stale; update `docs/CONTEXT.md` only if commands, verification, or coupling changed.
