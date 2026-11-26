# Milestone/Task model and Start from the board

Two roadmap items, delivered in order:

1. **P3.1 — Milestone/Task rename** (board model).
2. **P3.2 — Start a task from the board** (new session or this session), built on the new names.

## Why

- `P1` (phase) and `P1.1` (plan) share the `P` prefix, so the hierarchy is unreadable at a glance.
- "Plan" collides with implementation plans agents write (`docs/superpowers/plans/…`), so "claim plan P3.1" is ambiguous.
- Starting work today needs a manual session, worktree, and claim. The board should do it in one click.

## 1. Board model: Milestone → Task (P3.1)

| Element | Syntax | Notes |
|---|---|---|
| Milestone | `## M<digits>: <title>` | group with a goal and progress; file order = display order |
| Task | `### M<n>.<digits>: <title>` | the unit one agent claims; must sit under its milestone |
| Done criteria / Depends / Description | unchanged | `Depends` lists task IDs |

Rules:

- The new terms apply consistently across the whole plugin. There are no aliases and no dual syntax.
  - parser and domain types: `milestones`, `tasks`, `milestoneId`, `taskId`
  - ledger event fields
  - agent tools: `roadmap_status(milestone_id?)`, and `task_id` on `roadmap_claim`, `roadmap_note`, `roadmap_block`, `roadmap_unblock`, `roadmap_submit`
  - tool output text
  - HTTP API routes and JSON keys
  - client UI strings in the `en` and `vi` locales
  - `SPEC.md`, `CONTRACTS.md`, `README.md`, and tests
- Validation errors: `task-outside-milestone` replaces `plan-outside-phase`. A heading in the old `P` form (`## P1:` or `### P1.1:`) is reported as `legacy-id` with the hint "use M-ids". The rest of the file stays readable.
- "Removed plans" becomes **Removed tasks**.
- No migration code is written. The package is not published, so there are no other users.

**Board reset for this repository (part of P3.1):**

- The persisted ledger schema stores `planId`, so renamed code cannot open the old records. The reset therefore uses new storage domain names, `dsh_roadmap_board_v2` and `dsh_roadmap_board_archive_v2`.
- The new code starts with an empty board. The old domains are left untouched on disk and nothing is deleted.
- In the same cutover commit, rewrite `ROADMAP.md` in `M` format so that it lists only the remaining work: Start becomes `M1.1` and Publish becomes `M1.2`.
- Finished history stays in git, in the old `ROADMAP.md` and the docs.

Ordering constraint: the installed parser accepts only `P` IDs. Until the rename is installed, `ROADMAP.md` on the base branch must stay in `P` format.

## 2. Start a task from the board (P3.2)

> **Superseded** by `2026-11-26-start-and-activity-design.md` (M1.1 Start + Claim here, M1.2 agent activity). Kept for history.

A **todo** task whose dependencies are all done shows a **Start ▾** button with two choices.

```mermaid
sequenceDiagram
  participant U as Human (board)
  participant P as Plugin
  participant G as git
  participant S as Session
  U->>P: Start ▸ New session
  P->>P: check the task is claimable
  P->>G: worktree add -b task/<id>-<slug> <repo>-worktrees/<id> <base>
  P->>S: sessionController createSession({ cwd: worktree })
  P->>P: claim task for the new session
  P->>S: kickoff message
  P-->>U: open the new session
```

**Start ▸ New session**

- The plugin runs `git worktree add` itself, extending `src/git.mjs`. It does not depend on the experimental DSH worktree service.
- Branch name: `task/<id>-<slug>`, for example `task/m1-1-start-session`. The slug is the lower-cased title, limited to 40 characters.
- Path: `<parent of main worktree>/<repoName>-worktrees/<id>`, for example `…/dsh-roadmap-board-worktrees/m1-1`.
- The worktree is based on the base branch.

**Start ▸ This session**

- Claims the task for the session the board sidebar is attached to and sends the kickoff message.
- No worktree is created.
- Disabled, with a tooltip giving the reason, when that session already holds a claim, is archived, or is busy.

**Kickoff message**

The plugin sends it into the session, which starts the agent:

> Work on roadmap task `<id>: <title>` (claimed for this session).
> Description: … Done when: …
> Follow AGENTS.md: code → code review → QA loop; call `roadmap_submit` only after QA approves. Record each gate with `roadmap_note`.

**Errors and safety**

- Check that the task is claimable before any side effect. If it is not, report the reason and do nothing.
- If the branch or path already exists, fail with a clear message.
- If session creation or the claim fails after the worktree was created, keep the worktree and report its path. The plugin never deletes worktrees, branches, or sessions automatically.
- The kickoff message is sent only after a successful claim.
- When `sessionController` is unavailable, the Start button is hidden.
- The HTTP endpoint validates `taskId` and `mode` (`new` or `current`), and for `current` also `sessionId`. It returns the error codes already used by the board error locale keys.

## 3. Testing

- **Parser unit tests:** `M` syntax, `task-outside-milestone`, `legacy-id`.
- **Tool tests:** the renamed parameters and the renamed output text.
- **Start service unit tests**, using a fake git and a fake session controller:
  - success for `new` and for `current`
  - not claimable: no side effects
  - branch or path conflict
  - claim fails after the worktree is created: worktree kept, no kickoff
  - "this session" disabled cases
- **Live GUI check on this repository:** Start ▸ New session opens a new session in a new worktree with the task claimed and the agent working. Start ▸ This session does the same in the sidebar session.
