# Milestone pilot

A **Pilot** split control (flag glyph plus a count badge) starts one goal-driven session for a whole milestone. It carries every open task of that milestone on a single `pilot/<milestone-id>-<slug>` branch through a fixed set of gates, and the human acts only where a decision is genuinely theirs.

Design: `docs/superpowers/specs/2026-12-02-milestone-pilot-design.md`. Plan: `docs/superpowers/plans/2026-12-02-milestone-pilot.md`.

## Where it lives

One labelled **Pilot** button sits first in the board toolbar — the only labelled control there, with an attention
count when a pilot is waiting for you. Every other tool stays icon-only with a tooltip and an accessible name.

Opening it shows the pilot panel as a **right-hand drawer** beside the Kanban columns: the selected pilot's strip,
the decision card it is waiting on, and a read-only Superpowers status. The compact board links to that one drawer
instead of mounting a second panel. **Project agents** and the Superpowers setup are project settings, not toolbar
actions: *Roadmap settings → Project agents → Manage* and *Roadmap settings → Superpowers skills*.

The board reads pilots on load and on a slow poll, so the count badge and a **Needs your decision** strip appear without opening
the drawer. Each row opens the pilot at its current gate; a blocked or disarmed pilot is listed with its reason. A failed read
keeps the last good list (and polls again promptly) so an active pilot's tickets never fall back into the lanes.

### Piloted milestones in Running

While a milestone's pilot is active (any step except `done` or `aborted`), its tickets leave every lane and the milestone
appears as **one card at the top of Running**, which counts it as one. The header shows the ID, title, step, `done / total`,
a progress bar (hatched while the pilot's own marks are not merged yet) and, while implementing, the current task. The
task list opens from the header, starts closed, and is remembered per milestone in this browser. Search opens the card
and highlights matching rows. Hiding the milestone chip hides the card.

A status block shows when the pilot needs you:

| Block | When | Buttons |
|---|---|---|
| Needs your input | `asking`, `awaiting_approval`, `awaiting_review` | Answer / Review plan / Review & merge (open the pilot drawer at that gate) |
| Blocked | `blocked` (with its reason), or a merge that returned to `implementing` | Open pilot, Resume |
| Stopped | `paused`, or a goal disarmed by a restart | Resume, Open pilot |
| Merged · cleanup kept items | `done` with a kept worktree, branch or session | Retry cleanup, Dismiss |

After a merge, the tickets go back to Done and a notice reports the teardown. The merge removes the pilot worktree and
deletes its branch, then the board archives the pilot session (never stopping a running one) and records each result on
the pilot row as `cleanup`. **Retry cleanup** retries only the kept items, without force: a worktree only when it is the
registered, clean checkout of the pilot branch, and a branch only when its tip is in the base. **Dismiss** deletes nothing.
Aborting keeps everything, as before.

## Steps

```mermaid
flowchart LR
  S[Pilot ▶] --> SP[spec] --> PL[plan] --> HA{{human approves}}
  HA -->|changes| PL
  HA -->|approve| IM[implement] --> LR[local code review] --> QA[blind QA]
  LR -->|findings| IM
  QA -->|reject| IM
  QA -->|approve| HR{{human review}}
  HR -->|changes| IM
  HR -->|approve| M[merge, clean up, tasks done]
```

| Step | Who | Leaves by |
|---|---|---|
| `spec` | pilot | `pilot_ask` (a question for the human), or `pilot_submit_spec` |
| `asking` | human | answering on the board |
| `planning` | pilot | `pilot_submit_plan` (spec + plan as one revision) |
| `awaiting_approval` | human | **Approve** or **Request changes** on that exact revision |
| `implementing` | pilot | `pilot_task_done` per task, then `pilot_finish_implementation` |
| `local_review` | pilot | `pilot_record_review` — a `changes` verdict returns to `implementing` |
| `qa` | blind QA subagent | `pilot_record_qa`; an approve needs a passing M5 QA report on the current HEAD for every open task |
| `awaiting_review` | human | **Approve & merge** (with the confirmation token) or **Request changes** |
| `merging` | board | a clean merge marks every task done; a conflict or failed check returns to `implementing` |

`paused`, `blocked` and `aborted` are reachable from any open step. Aborting keeps the branch, the worktree and the session.

## The goal

The pilot session gets a DSH goal (`ctx.goals`) whose objective tells it to work through `pilot_status`. Entering a human decision step pauses the goal; the human's decision resumes it and delivers one message. After a Host restart the goal is disarmed, and the board says so rather than resuming on its own: **Resume** re-arms it without changing the step.

## What the plugin enforces

- One active pilot per milestone, and no per-task claim or Start on a piloted milestone (`milestone-piloted`).
- Every step transition is validated by `src/features/pilot/model.mjs`; a tool call from the wrong step answers `pilot-wrong-phase`.
- Merge consent is a token over the exact reviewed state; a missing or stale token answers `integration-confirmation-required`.
- Blind QA files immutable M5 reports through `roadmap_report_qa` with an optional `task_id`, and only from a **descendant** of the pilot session, so the pilot cannot file its own QA evidence.
- A merge whose tasks could not be marked done keeps the branch and worktree, returns the pilot to `implementing`, and records why.

## Superpowers skills (optional)

`src/features/pilot/skills.mjs` detects the eight skills a pilot names in its step instructions at user level (`~/.agents/skills`, `~/.claude/skills`) and project level (`.agent/skills`).

- **All installed**: a toggle in Roadmap settings switches the step instructions from built-in text to the named skills.
- **Some missing**: the dialog offers an install for your user (runs now) or for the project (queued, then committed on the next pilot branch as `pilot: add superpowers skills`, so the main checkout stays clean for the merge).
- The source is pinned (`github.com/obra/superpowers` at `SUPERPOWERS_TAG`), an existing skill folder is never overwritten, and a failure leaves nothing partial and answers `pilot-skills-install-failed`.

## HTTP

| Method and path | Purpose |
|---|---|
| `POST /pilot/start` | `{ projectId, milestoneId }` |
| `GET /pilot/projects/:projectId` | The project's pilots, newest first; an active pilot carries its goal's `roundsStarted` / `maxGoalRounds`, and `roster: { ready }` counts delegation-ready project agents (`null` when unknown) |
| `GET /pilot/projects/:projectId/milestones/:milestoneId` | One pilot |
| `POST /pilot/runs/:pilotId/answer` | `{ text }` for a question step |
| `POST /pilot/runs/:pilotId/decide` | `{ gate, revision?, confirmation?, decision, text? }` |
| `POST /pilot/runs/:pilotId/pause` · `/resume` · `/abort` | Lifecycle; `/resume` re-arms a disarmed goal without changing the step |
| `POST /pilot/runs/:pilotId/cleanup` | Retry the kept teardown items of a merged pilot |
| `POST /pilot/runs/:pilotId/cleanup/dismiss` | Stop showing the kept items; deletes nothing |
| `GET /pilot/skills/:projectId` | Detection plus the project's choice |
| `POST /pilot/skills/install` | `{ projectId, scope: 'user'\|'project', baseConfigVersion? }` |
| `PUT /pilot/skills/enabled` | `{ projectId, enabled, baseConfigVersion }` |

## Errors

| Code | Status |
|---|---|
| `milestone-piloted` | 409 |
| `pilot-not-startable` | 409 |
| `pilot-wrong-phase` | 409 |
| `pilot-gate-unmet` | 409 |
| `pilot-not-owner` | 403 |
| `pilot-stale-revision` | 409 |
| `pilot-cleanup-not-needed` | 409 |
| `pilot-goal-unavailable` | 503 |
| `pilot-skills-install-failed` | 502 |
| `pilot-start-failed` | 500 |
| `unknown-pilot` | 404 |

## Tests

`tests/unit/pilot-{model,prompts,schema,skills,kernel,goal-port,client,revision-diff,consent-client,css,cleanup-model,cleanup-port,running-card-client}.test.mjs`,
`tests/unit/core-integrate-cleanup.test.mjs`, `tests/host/pilot-{tools,start,routes,merge,cleanup,skills-branch,list}.test.mjs`.
