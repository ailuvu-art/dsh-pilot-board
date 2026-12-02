# Milestone pilot

A **Pilot ▶** button on a milestone starts one goal-driven session that carries the whole milestone from a clear spec to a merged branch. It replaces "one session per task" for that milestone. The human acts only at three gates: answering spec questions (only when something is unclear), approving the spec and plan, and reviewing the finished branch.

Roadmap: one new milestone (§9). Every task follows AGENTS.md: code → code review → QA loop → human review.

## 1. Decisions

| Topic | Decision |
|---|---|
| Shape | One pilot session, one worktree and one branch per milestone. Tasks are done in dependency order on that branch. One merge at the end. |
| Driver | A DSH goal on the pilot session (`ctx.goals`). The plugin pauses the goal at every human gate and resumes it with the human's decision. |
| Enforcement | A plugin-owned state machine (`src/features/pilot/`). The agent advances with `pilot_*` tools, and the server refuses a skipped gate. |
| Spec step | The pilot drafts the spec from the milestone and its tasks. It asks the human on the board only when something is ambiguous. |
| Human approval | One approval of the spec and plan together, recorded against an exact immutable revision. "Request changes" sends the pilot back to planning. |
| Local review | Code review of the whole branch (`merge-base..HEAD`). Critical and Important findings send the pilot back to implementation. |
| Blind QA | A fresh subagent gets only the *Done when* items, the branch and how to run it. It does not get the plan, spec reasoning or chat. It files QA reports (M5) and returns APPROVE or REJECT. |
| Human review | Approve runs the M8 merge pipeline for the pilot branch, then marks every task done. Request changes sends the pilot back to implementation with the human's text. |
| Concurrency | One active pilot per milestone. While a pilot is active, the milestone's tasks cannot be claimed or started one by one. |
| Superpowers | Optional. Detected at user and project level. If they are installed the board offers an Enable toggle. If they are missing, it offers to install them at project or user level after the human confirms (§6). |
| Out of scope | Parallel task sessions inside a pilot; piloting several milestones in one session; automatic merge without a human click. |

Approving the final review is the human's approval for exactly the branch and worktree the confirmation names, as in M8.

## 2. Phases

```mermaid
stateDiagram-v2
  [*] --> spec
  spec --> asking: question
  asking --> spec: human answers
  spec --> planning: pilot_submit_spec
  planning --> awaiting_approval: pilot_submit_plan
  awaiting_approval --> planning: human requests changes
  awaiting_approval --> implementing: human approves revision
  implementing --> local_review: pilot_finish_implementation
  local_review --> implementing: review verdict = changes
  local_review --> qa: review verdict = clean
  qa --> implementing: QA REJECT
  qa --> awaiting_review: QA APPROVE
  awaiting_review --> implementing: human requests changes
  awaiting_review --> merging: human approves
  merging --> implementing: conflict / check failed
  merging --> done: merged, cleaned up, tasks done
  done --> [*]
```

Every non-final phase can also go to `paused` (human), `blocked` (agent, with a reason) or `aborted` (human). `paused` and `blocked` resume to the phase they left.

| Phase | Goal state | Who acts | Leaves by |
|---|---|---|---|
| `spec` | armed | pilot | `pilot_ask` → `asking`; `pilot_submit_spec` (stores the spec text as a draft; no human gate yet) |
| `asking` | paused | human | answer on the board |
| `planning` | armed | pilot | `pilot_submit_plan` (spec + plan revision) |
| `awaiting_approval` | paused | human | Approve / Request changes on that revision |
| `implementing` | armed | pilot | `pilot_task_done` per task (notes on the board); `pilot_finish_implementation` once every task is done |
| `local_review` | armed | pilot | `pilot_record_review` with a verdict and findings |
| `qa` | armed | pilot + blind QA subagent | `pilot_record_qa` (needs QA reports on the current HEAD for every task) |
| `awaiting_review` | paused | human | Approve & merge / Request changes |
| `merging` | paused | board | merge outcome |
| `done` | complete | — | — |

`pilot_status` returns the current phase, the next required step, and the phase instructions (§6). The goal objective tells the agent to call `pilot_status` whenever it is unsure what to do next.

## 3. Architecture

A new feature folder, `src/features/pilot/`, which imports only core and its own folder.

| Unit | Purpose |
|---|---|
| `index.mjs` | Descriptor: `id`, `routes`, `tools`, `extendService`, `errors`. |
| `model.mjs` | Pure state machine: phases, legal transitions, gate preconditions. No I/O. |
| `service.mjs` | `extendService`: start, transitions, human decisions, recovery after restart. Writes only inside `kernel.serialize`. |
| `starter.mjs` | Worktree → session → cwd → goal creation, using the same order and kept-on-failure rule as `start`. |
| `goal-port.mjs` | Thin adapter over `ctx.goals`: `create`, `pause`, `resume`, `complete`, `get`. Built in `index.mjs` and passed in as deps. |
| `prompts.mjs` | Goal objective and per-phase instructions, with and without superpowers skills. |
| `skills.mjs` | Detect superpowers skills and install them at project or user level (§6). |
| `routes.mjs` | Human HTTP routes (§5). |
| `tools.mjs` | `pilot_*` tools built with the ToolKit. Each checks that the caller is the pilot session of that milestone. |
| `errors.mjs` | Feature error codes (§7). |
| `client/655-pilot.js` | Pilot button, start dialog, pilot strip, gate cards, skills setup dialog. Copy in `client/100-copy.js` under `pilot.*`. |

**Persistence.** A `pilots` table, one row per pilot run, in its own storage domain: `{ id, projectId, milestoneId, sessionId, goalId, branch, worktree, phase, resumePhase, revisions[], reviews[], qa[], decisions[], taskProgress{}, superpowers, createdAt, updatedAt }`. Phase changes are also appended to the row's `history` so the board can show a timeline.

**Kernel changes** are kept to two small hooks, because a feature cannot reach into another feature and the merge pipeline and claims live in core today:

1. **Claim guard.** `kernel.addClaimGuard(fn)`. `assertClaimable` calls the registered guards, and the pilot refuses claims for tasks of a piloted milestone (`milestone-piloted`, 409).
2. **Generic merge pipeline.** Extract the rebase → check → merge → cleanup steps of `features/integration/service.mjs` into `src/core/integrate.mjs`, keyed by a target `{ key, branch, worktree, title }`. The integration feature keeps its task behaviour by calling it with the task's target. The pilot calls it with the milestone branch. Then a new kernel op, `completeTasks({ projectId, taskIds, merged, actor: 'human' })`, marks every task of the milestone done in one ledger commit. This lowers the line count of `integration/service.mjs` and adds no feature logic to `src/core/service.mjs`.

## 4. Start, goal and recovery

1. The human clicks **Pilot ▶** on a milestone. The dialog shows the milestone, its open tasks, the branch name `pilot/<milestone-id>-<slug>`, and the superpowers status.
2. Checks: the milestone is not dropped, it has tasks that are not done, none of them is claimed, every dependency outside the milestone is done, and no other pilot is active for it.
3. Create the worktree from the base branch, then a new session and its cwd. Then create the pilot row in phase `spec`.
4. `goals.create(session, { objective, maxGoalRounds })`. The objective names the milestone and tells the agent to work through `pilot_status`. `maxGoalRounds` comes from project config `pilot.maxGoalRounds` (default 200).
5. Deliver the kickoff message: milestone title, goal, tasks with *Done when*, the project-agent roster, and the `spec` instructions.

A failure after step 3 keeps the worktree and session and names them in the error, as `start` does.

**Gates.** Entering `asking`, `awaiting_approval`, `awaiting_review` or `merging` calls `goals.pause`. A human decision records the decision, calls `goals.resume`, and delivers one message with the decision and any feedback text.

**Restart.** On load, every pilot that is not `done` or `aborted` is reconciled against `goals.get`. In a human-wait phase the goal must be paused. In an agent phase an armed goal is left alone, and a disarmed goal shows **Resume** on the strip, because DSH requires a human-authorised resume after a session restart. The board never resumes a goal by itself.

## 5. Human surface

**Pilot strip** on the milestone (full and compact Kanban): phase, current task, last gate result, goal rounds used out of max, and the session link. It has **Pause**, **Resume** and **Abort** buttons.

**Gate cards** in the "Needs your attention" area:
- *Question*: the pilot's question with a reply box.
- *Spec + plan*: the revision (M3 diff view against the previous one) with **Approve** and **Request changes** (text required).
- *Final review*: branch, commits, the code-review verdict with deferred minors, the blind-QA verdict with links to its QA reports, and the merge confirmation naming the branch and worktree. Buttons: **Approve & merge** and **Request changes** (text required).
- *Merge outcome*: a conflict or check failure shows the M8 detail and returns the pilot to `implementing`.

Routes (all `BOARD_ACTOR`):

| Method + path | Purpose |
|---|---|
| `POST /pilot/start` | `{ projectId, milestoneId }` |
| `GET /pilot/projects/:projectId` | Active and latest pilot rows for a project |
| `GET /pilot/projects/:projectId/milestones/:milestoneId` | Pilot row and history for one milestone |
| `POST /pilot/runs/:pilotId/answer` | `{ text }` in `asking` |
| `POST /pilot/runs/:pilotId/decide` | `{ gate: 'plan'|'review', revision?, confirmation?, decision: 'approve'|'changes', text? }` |
| `POST /pilot/runs/:pilotId/pause` · `/resume` · `/abort` | Lifecycle |
| `GET /pilot/skills/:projectId` | Superpowers detection result and pilot config |
| `POST /pilot/skills/install` | `{ projectId, scope: 'project'|'user', baseConfigVersion? }` |
| `PUT /pilot/skills/enabled` | `{ projectId, enabled, baseConfigVersion }` |

Every change is published on the board SSE stream.

## 6. Superpowers skills (optional)

**Skill set** the pilot uses: `brainstorming` (spec), `writing-plans` (plan), `subagent-driven-development` and `test-driven-development` (implementation), `requesting-code-review` and `receiving-code-review` (local review), `verification-before-completion` (before each gate), and `using-git-worktrees` (reference only, because the board makes the worktree).

**Detection** checks, in order, for a `SKILL.md` per skill:
- user level: `~/.agents/skills/<name>/`, `~/.claude/skills/<name>/`
- project level: `<repo>/.agent/skills/<name>/`, which the M7 symlinks expose as `.agents/skills` and `.claude/skills`

The result is `installed` (all found, with where), `partial` (the missing names) or `missing`.

**Board behaviour:**
- `installed`: an **Enable superpowers** toggle in pilot settings, stored in project config `pilot.superpowers` (M12.4, with `baseConfigVersion`). Default off.
- `partial` or `missing`: a **Set up superpowers** button. The dialog lists the missing skills and offers two choices:
  - *Install at user level*: installs into `~/.agents/skills` immediately. Detection then runs again.
  - *Install at project level*: never writes to the main checkout, because a dirty main tree would block the M8 merge. The board stores `pilot.superpowersInstall = 'project'`, and the next pilot start copies the skills into the pilot worktree's `.agent/skills` as the branch's first commit (`pilot: add superpowers skills`). They are then reviewed and merged with the milestone. Until that merge, the toggle shows "will be installed on next pilot start".
- The dialog names the source, `github.com/obra/superpowers`, pinned to a tag. Nothing is downloaded before the human confirms, and existing skill folders are never overwritten.
- The install runs `git clone --depth 1 --branch <tag>` into a temp directory, then copies only the missing `skills/<name>` folders.

**Prompts.** With superpowers enabled, each phase instruction names its skill ("Use the `writing-plans` skill to …"). With it off, `prompts.mjs` supplies short built-in instructions for the same phases. The gates are identical either way, because the server enforces them, not the skills.

## 7. Errors

| Code | Status | When |
|---|---|---|
| `milestone-piloted` | 409 | A claim or Start on a task of a piloted milestone; a second pilot on the same milestone |
| `pilot-not-startable` | 409 | Dropped milestone, all tasks done, a task already claimed, or an outside dependency not done |
| `pilot-wrong-phase` | 409 | A tool or decision that the current phase does not allow; the message names the phase and the expected step |
| `pilot-gate-unmet` | 409 | A gate precondition failed, for example no QA report on the current HEAD for a task |
| `pilot-not-owner` | 403 | A `pilot_*` tool called from a session other than the pilot's |
| `pilot-stale-revision` | 409 | A decision on a revision that is no longer the latest |
| `pilot-goal-unavailable` | 503 | `ctx.goals` or the session controller is missing |
| `pilot-skills-install-failed` | 502 | The clone or copy failed; nothing partial is left in the target directory |

## 8. Testing

- `tests/unit/pilot-model.test.mjs`: every legal and illegal transition, and gate preconditions.
- `tests/unit/pilot-prompts.test.mjs`: the objective and per-phase text with and without superpowers.
- `tests/unit/pilot-skills.test.mjs`: detection over fake home and repo directories (installed, partial, missing), install with a fake clone, and no overwrite.
- `tests/unit/pilot-client.test.mjs`: button, strip, gate cards, setup dialog.
- `tests/host/pilot-start.test.mjs`: start order, kept-on-failure, claim guard, fake goal port pause and resume at each gate.
- `tests/host/pilot-merge.test.mjs`: core merge pipeline on a real temp repo (merge, conflict back to `implementing`, cleanup, every task done), plus the regression suite for task integration unchanged.
- The architecture test stays green, and `integration/service.mjs` shrinks.

## 9. Roadmap milestone (M14)

| Task | Done when | Depends |
|---|---|---|
| M14.1 Core merge pipeline and kernel hooks | `src/core/integrate.mjs` drives task integration with existing tests green; `addClaimGuard` and `completeTasks` exist and have tests. | — |
| M14.2 Pilot state machine, storage and tools | Model, `pilots` domain, `pilot_*` tools and service enforce §2 with unit and host tests. | M14.1 |
| M14.3 Start, goal and gate decisions | Start, goal pause and resume at each gate, human routes, restart reconciliation, and merge at approval work against a fake goal port and a real temp repo. | M14.2 |
| M14.4 Superpowers detection and setup | Detection, toggle, and project- or user-level install per §6, with tests. | M14.2 |
| M14.5 Board UI | Pilot button, strip, gate cards and setup dialog work on the live board; QA drives one sample milestone to merge. | M14.3, M14.4 |
