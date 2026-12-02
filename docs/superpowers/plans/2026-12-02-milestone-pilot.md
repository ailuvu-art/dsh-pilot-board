# Milestone Pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Milestone Pilot (`Pilot ▶`) workflow that runs an entire milestone on one goal-driven session and branch through server-enforced gates (`spec` → `planning` → human approval → `implementing` → `local_review` → blind `qa` → human review → M8 merge & worktree cleanup & bulk task completion), with optional Superpowers skill detection, toggle, and user/project installation.

**Architecture:** Extract the generic rebase → check → merge → cleanup pipeline into `src/core/integrate.mjs` and add two narrow kernel hooks (`addClaimGuard`, `completeTasks`) in `src/core/service.mjs` while shrinking `src/core/service.mjs` by moving pure feedback message helpers into `src/core/feedback-text.mjs`. Build `src/features/pilot/` (`model`, `schema`, `prompts`, `skills`, `goal-port`, `starter`, `merge`, `service`, `tools`, `routes`, `errors`, `index`) backed by its own `roadmap-board-pilots` storage domain and wired to DSH `ctx.goals`, `sessions`, `spawner`, and M5 `qa-reports` through `pilotPorts` in `index.mjs`. Add the board UI in `client/655-pilot.js` + `client/105-copy-pilot.js` (and split `client/630-task-chat.js` into `630-task-chat.js` + `635-kanban-board.js` so every client file is under 600 lines).

**Tech Stack:** Node ESM (`.mjs`), `node:test`, `node:assert/strict`, Git CLI (`execFile`), DSH Cordis services (`ctx.goals`, `sessionController`, `workingDirectory`, `subagents`, `storageDomain`), Zod storage schemas, React (`h = React.createElement`) in concatenated `client/*.js` fragments.

Spec: `docs/superpowers/specs/2026-12-02-milestone-pilot-design.md`.

## Global Constraints

- Follow `AGENTS.md` and `ARCHITECTURE.md` strictly:
  - `src/core/**` imports ONLY `src/core/**`.
  - `src/features/pilot/**` imports ONLY `src/core/**` and `src/features/pilot/**`. Never import another feature; wire cross-feature ports (`qa-reports`, `agents`, `spawner`, `sessions`, `goals`) through `pilotPorts` in `index.mjs`.
  - Register `'pilot'` in `src/features/index.mjs` in alphabetical order (`integration`, `master`, `milestone-feedback`, `pilot`, `qa-reports`, `roadmap-store`, `start`).
- **Size ratchet (`tests/unit/architecture.test.mjs`):**
  - No new file over **600 lines**.
  - Legacy caps may ONLY shrink: `src/core/service.mjs` (1223), `client/630-task-chat.js` (774), `src/core/git.mjs` (687 — do not add lines to `src/core/git.mjs`).
  - `client/100-copy.js` is 568 lines and `client/620-kanban.js` is 590 lines: keep both under 600 lines (`client/105-copy-pilot.js` holds `pilot.*` copy inside the `Object.freeze({ ... })` table; `client/630-task-chat.js` splits `KanbanBoard` into `client/635-kanban-board.js`, removing `client/630-task-chat.js` from `LEGACY_CAPS`).
- **Generated bundle (`client.js`):** Never edit `client.js` directly. Edit `client/NNN-*.js` and run `npm run build`.
- **Client CSS & DOM rules (`tests/unit/client.test.mjs`):**
  - No hex (`#...`), `rgb()`, `hsl()`, or CSS colour words (`red`, `green`, etc.). Use ONLY `--dsw-alias-*` colour tokens and `--dsw-radius-(xs|sm|md|lg|xl)` radius tokens.
  - Never use `.innerHTML`, `.outerHTML`, `.insertAdjacentHTML`, or `.dangerouslySetInnerHTML`.
- **Terminology guard (`tests/unit/terms.test.mjs`):** `terms.test.mjs` bans `phase` and `plan` (outside `explain`) unless explicitly exempted for legitimate domain identifiers (`GoalView.phase`, pilot workflow steps `planning`, immutable revision `plan`, superpowers skill `writing-plans`, and `'pilot.*'` copy keys). Update `tests/unit/terms.test.mjs` with a narrow, documented pilot exemption alongside `REVISION_COPY` / `LINK_PREVIEW_FILES` so general milestone/task terminology stays protected.
- **Router overlap (`src/core/http.mjs`):** Never register two routes with the same HTTP method and segment count where every segment either matches or is `:param`. All pilot HTTP routes use distinct static second segments: `/pilot/start`, `/pilot/projects/...`, `/pilot/runs/...`, `/pilot/skills/...`.
- **Worktree & repo hygiene (`AGENTS.md`):** Work on task branches in `../dsh-roadmap-board-worktrees/<id>`, never directly on `main`. Run `npm run build && npm run check && npm test` before every commit, and go through code review → blind QA → `roadmap_submit` on each `M14.x` task.

## File Map

| File | Responsibility | Roadmap Task |
|---|---|---|
| `ROADMAP.md` (modify on branch) | Add `## M14: Milestone pilot` (`M14.1`–`M14.5`) | Task 0 |
| `src/core/feedback-text.mjs` (modify) | Hold `feedbackMessage`, `approvalMessage`, `collectFeedback` extracted from `src/core/service.mjs` | M14.1 |
| `src/core/errors.mjs` (modify) | Add `'milestone-piloted': 409` to `STATUS_BY_CODE` | M14.1 |
| `src/core/service.mjs` (modify, net < 0 lines) | Re-export feedback helpers; add `addClaimGuard`, `completeTasks`, and `setIntegrating` on `Kernel` | M14.1 |
| `src/core/integrate.mjs` (create) | Generic rebase → check → merge → cleanup pipeline (`runMergePipeline`, `runCheck`, `tail`, `notReady`) | M14.1 |
| `src/features/integration/service.mjs` (modify, shrinks) | Delegate task merge execution to `src/core/integrate.mjs` | M14.1 |
| `tests/unit/architecture.test.mjs` (modify) | Lower `src/core/service.mjs` cap (M14.1) and drop `client/630-task-chat.js` cap (M14.5) | M14.1, M14.5 |
| `tests/unit/pilot-kernel.test.mjs` (create) | Unit tests for `addClaimGuard` and `completeTasks` (topological order, claims, summaries, merge events) | M14.1 |
| `src/features/pilot/errors.mjs` (create) | `defineErrors` for `pilot-*` and `unknown-pilot` codes | M14.2 |
| `src/features/pilot/schema.mjs` (create) | `pilotRowSchema(z)` and `pilotRowParser()` | M14.2 |
| `src/features/pilot/model.mjs` (create) | Pure state machine, startability checks, gate preconditions, confirmation token | M14.2 |
| `src/features/pilot/prompts.mjs` (create) | Goal objective, stage instructions (with/without superpowers), kickoff, blind QA prompt, gate messages | M14.2 |
| `src/core/store.mjs` & `src/domain.mjs` (modify) | `PILOTS_DOMAIN_SPEC`, `lazyPilotsTable`, `roadmapPilotsDomainSpec`, `pilotConfig` on `projectRecordSchema` | M14.2 |
| `src/features/qa-reports/service.mjs` & `tools.mjs` (modify) | Optional `task_id` on `roadmap_report_qa` + `pilotTarget` port so blind QA files M5 reports per task | M14.2 |
| `src/features/pilot/service.mjs` (create) | `extendService`: pilot storage, claim guard, state transitions, blind QA dispatch & verification | M14.2, M14.3, M14.4 |
| `src/features/pilot/tools.mjs` (create) | `pilot_*` agent tools (`pilot_status`, `pilot_ask`, `pilot_submit_spec`, `pilot_submit_plan`, `pilot_task_done`, `pilot_finish_implementation`, `pilot_record_review`, `pilot_start_blind_qa`, `pilot_record_qa`, `pilot_block`) | M14.2 |
| `src/features/pilot/index.mjs` & `src/features/index.mjs` (create/modify) | Feature descriptor and sorted registry entry | M14.2 |
| `tests/unit/terms.test.mjs` (modify) | Narrow allow-rule for `src/features/pilot/**` and `'pilot.*'` copy keys | M14.2 |
| `tests/unit/pilot-model.test.mjs`, `pilot-prompts.test.mjs`, `tests/host/pilot-tools.test.mjs` (create) | State machine, prompt, and tool/storage tests | M14.2 |
| `src/features/pilot/goal-port.mjs` (create) | Adapter over `ctx.goals` + `sessionController.resolveAgent` (`get`, `create`, `pause`, `resume`, `complete`, `clear`) | M14.3 |
| `src/features/pilot/starter.mjs` (create) | Worktree (`pilot/<id>-<slug>`) → optional superpowers commit → session → `setCwd` → row → `goals.create` → kickoff | M14.3 |
| `src/features/pilot/merge.mjs` (create) | Final review `Approve & merge` via `runMergePipeline` + `completeTasks` + `goals.complete` (conflict/check-failed → `implementing`) | M14.3 |
| `src/features/pilot/routes.mjs` (create) | Human HTTP routes (`/pilot/start`, `/pilot/projects/...`, `/pilot/runs/...`, `/pilot/skills/...`) | M14.3, M14.4 |
| `index.mjs` & `src/api.mjs` (modify) | Open `pilots` table, wire `pilotPorts` (`goals`, `sessions`, `spawner`, `agents`, `qa`), reconcile on boot | M14.3 |
| `tests/host/pilot-start.test.mjs` & `tests/host/pilot-merge.test.mjs` (create) | Start order, kept-on-failure, goal pause/resume, reconciliation, real-Git merge & conflict fallback | M14.3 |
| `src/features/pilot/skills.mjs` (create) | Detect Superpowers in user & project dirs; pinned `git clone` install (user immediate, project queued for next pilot worktree commit) | M14.4 |
| `tests/unit/pilot-skills.test.mjs` & `tests/host/pilot-skills-branch.test.mjs` (create) | Detection (`installed`/`partial`/`missing`), no-overwrite install, cleanup on failure, first-commit on pilot branch | M14.4 |
| `client/100-copy.js` (modify) & `client/105-copy-pilot.js` (create) | Keep `COPY` frozen under 600 lines per file; add `pilot.*` and `error.pilot-*` strings | M14.5 |
| `client/500-styles.js` (modify) | Add `.rb-pilot-*` styles using only `--dsw-alias-*` and `--dsw-radius-*` tokens | M14.5 |
| `client/630-task-chat.js` (modify) & `client/635-kanban-board.js` (create) | Split `TaskChatPane` and `KanbanBoard` (<600 lines each); mount `PilotBoardSection`, `PilotChatPane`, and `Pilot` trigger | M14.5 |
| `client/655-pilot.js` (create) & `client/950-render.js` (modify) | Pilot bar, Start dialog, Pilot strip, Gate cards (Question, Spec+Plan diff, Final Review & Merge), Superpowers setup dialog, testHooks | M14.5 |
| `docs/features/pilot.md`, `README.md`, `SPEC.md`, `CONTRACTS.md` | Feature documentation + 1-line links | M14.5 |
| `tests/unit/pilot-client.test.mjs` (create) | Unit & render tests for Pilot button, strip, gate cards, diff view, and Superpowers setup dialog | M14.5 |

---

## Task 0: Put M14 on the roadmap (worktree branch `docs/m14-milestone-pilot`)

**Files:**
- Modify: `ROADMAP.md` (append `## M14: Milestone pilot`)
- Include: `docs/superpowers/specs/2026-12-02-milestone-pilot-design.md`, `docs/superpowers/plans/2026-12-02-milestone-pilot.md`

- [ ] **Step 1: Create a docs worktree from `main` and copy the spec and plan into it**

```bash
git worktree add -b docs/m14-milestone-pilot ../dsh-roadmap-board-worktrees/docs-m14 main
cp docs/superpowers/specs/2026-12-02-milestone-pilot-design.md ../dsh-roadmap-board-worktrees/docs-m14/docs/superpowers/specs/
cp docs/superpowers/plans/2026-12-02-milestone-pilot.md ../dsh-roadmap-board-worktrees/docs-m14/docs/superpowers/plans/
```

- [ ] **Step 2: Append M14 to `../dsh-roadmap-board-worktrees/docs-m14/ROADMAP.md`**

```markdown

## M14: Milestone pilot

Design: `docs/superpowers/specs/2026-12-02-milestone-pilot-design.md`. Plan: `docs/superpowers/plans/2026-12-02-milestone-pilot.md`. One goal-driven pilot session per milestone carries all open tasks on a single `pilot/<id>-<slug>` branch through spec, plan approval, implementation, local review, blind QA, human review, and merge.

### M14.1: Core merge pipeline and kernel hooks
Extract the generic rebase, check, merge, and worktree/branch cleanup pipeline into `src/core/integrate.mjs` so task integration and milestone pilot share one implementation, and add `addClaimGuard` and `completeTasks` to the `Kernel` port while lowering the `src/core/service.mjs` line cap.
- Done when: `src/core/integrate.mjs` drives `src/features/integration/service.mjs` with all existing integration tests green; `kernel.addClaimGuard` blocks claims and hides guarded tasks from `claimable`; `kernel.completeTasks` atomically completes milestone tasks in dependency order with session links and merge commit metadata; `npm run check` and `npm test` pass
- Depends: —

### M14.2: Pilot state machine, storage and tools
Implement `src/features/pilot/` (`errors`, `schema`, `model`, `prompts`, `service`, `tools`, `index`), the lazy `roadmap-board-pilots` storage domain, the claim guard for piloted milestones, and optional `task_id` pilot support on `roadmap_report_qa` so blind QA files immutable M5 reports per task.
- Done when: unit and host tests cover every legal and illegal transition in `model.mjs`, `pilot_*` tool ownership and preconditions, M5 QA report verification on `HEAD` before `qa -> awaiting_review`, and `milestone-piloted` claim refusal; `npm run check` and `npm test` pass
- Depends: M14.1

### M14.3: Start, goal and gate decisions
Implement `goal-port.mjs`, `starter.mjs`, `merge.mjs`, `routes.mjs`, and Host wiring in `index.mjs`: create worktree + session + DSH goal on start, pause/resume the goal across human gates, reconcile active pilots on restart without auto-resuming disarmed goals, and run M8 merge + `completeTasks` on final review approval (returning to `implementing` on conflict or check failure).
- Done when: host tests against a fake goal port and real temporary Git repos verify start order, kept-on-failure error reporting, goal pause/resume at `asking`/`awaiting_approval`/`awaiting_review`, restart reconciliation, clean merge + worktree cleanup + all tasks marked `done`, and merge conflict fallback to `implementing`; `npm run check` and `npm test` pass
- Depends: M14.2

### M14.4: Superpowers detection and setup
Implement `src/features/pilot/skills.mjs` and its `/pilot/skills/*` routes to detect Superpowers skills across user (`~/.agents/skills`, `~/.claude/skills`) and project (`.agent/skills`) directories, toggle `pilotConfig.superpowers` with `baseConfigVersion` optimistic concurrency, install missing skills immediately at user level from pinned `obra/superpowers`, or queue project-level installation as the first commit on the next pilot branch without dirtying `main`.
- Done when: unit and host tests verify `installed`, `partial`, and `missing` detection, non-overwriting user install, temp cleanup on clone failure, 409 `config-version-conflict` on stale toggle writes, and project-level skill commit on pilot start; `npm run check` and `npm test` pass
- Depends: M14.2

### M14.5: Board UI and end-to-end pilot verification
Add `client/655-pilot.js`, `client/105-copy-pilot.js`, `.rb-pilot-*` styles, `client/635-kanban-board.js` split, and `docs/features/pilot.md`: render the `Pilot ▶` start action and dialog, active pilot strip (stage, task progress, goal rounds, Pause/Resume/Abort, session chat), human gate cards (Question, Spec+Plan diff approval, Final Review & Merge), and Superpowers setup dialog on full and compact boards.
- Done when: unit client tests and live GUI QA verify starting a milestone pilot, answering a question or approving spec+plan, viewing blind QA evidence, approving & merging to mark all tasks `done` and clean up the worktree, and toggling/setting up Superpowers in light and dark themes; `npm run build`, `npm run check`, and `npm test` pass
- Depends: M14.3, M14.4
```

- [ ] **Step 3: Verify `ROADMAP.md` parses cleanly and commit on `docs/m14-milestone-pilot`**

Run in `../dsh-roadmap-board-worktrees/docs-m14`:
```bash
node --input-type=module -e "import fs from 'node:fs'; import { parseRoadmap } from './src/core/parser.mjs'; const p = parseRoadmap(fs.readFileSync('ROADMAP.md', 'utf8')); console.log(p.errors, p.milestones.at(-1).tasks.map(t => t.id));"
```
Expected: `[] [ 'M14.1', 'M14.2', 'M14.3', 'M14.4', 'M14.5' ]`

Ask the human to confirm merging `docs/m14-milestone-pilot` into `main` (or propose M14 via the Master agent on the board) so `M14.1` becomes claimable.

---

# M14.1 — Core merge pipeline and kernel hooks (`task/m14-1-core-merge-and-kernel-hooks`)

### Task 1.1: Extract pure feedback helpers from `src/core/service.mjs` and add `addClaimGuard` + `completeTasks`

**Files:**
- Modify: `src/core/feedback-text.mjs`
- Modify: `src/core/errors.mjs`
- Modify: `src/core/service.mjs`
- Modify: `tests/unit/architecture.test.mjs`
- Test: `tests/unit/pilot-kernel.test.mjs`

**Interfaces:**
- Produces on `STATUS_BY_CODE` (`src/core/errors.mjs`): `'milestone-piloted': 409`.
- Produces on `Kernel` (`src/core/service.mjs`):
  - `addClaimGuard(guard: (info: { projectId: string, view: BoardView, task: TaskView, milestone: MilestoneView|null, sessionId?: string }) => void): void`
  - `completeTasks(input: { projectId: string, taskIds: string[], sessionId: string, branch: string, worktree?: string|null, summary: string, merged: { base: string, commit: string, summary: string, detail?: string } }): Promise<BoardView>`
  - `setIntegrating(projectId: string, value: { taskId: string, step: string } | null): BoardView`

- [ ] **Step 1: Write the failing test `tests/unit/pilot-kernel.test.mjs`**

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRoadmapService } from '../../src/core/service.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { fail } from '../../src/core/errors.mjs'
import { memoryTable } from '../../src/core/store.mjs'

const ROADMAP = `# Roadmap: Demo

## M1: Piloted
### M1.1: Second in list, depends on M1.2
- Done when: M1.1 works
- Depends: M1.2

### M1.2: First in dep order
- Done when: M1.2 works

## M2: Separate
### M2.1: Independent
- Done when: M2.1 works
`

function makeFakeGit(roadmapText = ROADMAP) {
  return {
    resolveProject: async (cwd) => ({ projectId: 'proj-1', commonDir: `${cwd}/.git`, toplevel: cwd, repoName: 'demo' }),
    currentBranch: async () => 'main',
    baseHead: async () => 'a'.repeat(40),
    readFileAtBranch: async () => roadmapText,
    fileExistsAtBranch: async () => true,
    unmergedBranches: async () => [],
    mainWorktreeRoot: (commonDir) => commonDir.replace(/\/\.git$/, ''),
  }
}

test('addClaimGuard blocks claims and removes guarded tasks from status.claimable', async () => {
  let pilotedMilestone = 'M1'
  const service = createRoadmapService({
    table: memoryTable(),
    config: resolveConfig({}),
    git: makeFakeGit(),
    extensions: [(kernel) => {
      kernel.addClaimGuard(({ milestone }) => {
        if (milestone?.id === pilotedMilestone) {
          throw fail('milestone-piloted', `Milestone ${milestone.id} is managed by an active pilot.`)
        }
      })
      return {}
    }],
  })

  const status = await service.status({ sessionId: 'sess-a', cwd: '/repo' })
  assert.deepEqual(status.claimable, ['M2.1'])

  await assert.rejects(
    () => service.claim({ sessionId: 'sess-a', cwd: '/repo', taskId: 'M1.2' }),
    (err) => err.code === 'milestone-piloted' && err.status === 409,
  )
  await assert.rejects(
    () => service.checkClaimable({ projectId: 'proj-1', taskId: 'M1.2' }),
    (err) => err.code === 'milestone-piloted' && err.status === 409,
  )

  pilotedMilestone = null
  const unlocked = await service.status({ sessionId: 'sess-a', cwd: '/repo' })
  assert.deepEqual(unlocked.claimable, ['M1.2', 'M2.1'])
})

test('completeTasks marks tasks done in topological dependency order with pilot session and merge metadata', async () => {
  let kernelRef
  const service = createRoadmapService({
    table: memoryTable(),
    config: resolveConfig({}),
    git: makeFakeGit(),
    extensions: [(kernel) => {
      kernelRef = kernel
      return {}
    }],
  })

  await service.status({ sessionId: 'sess-observer', cwd: '/repo' })
  const commitSha = 'b'.repeat(40)
  const view = await kernelRef.completeTasks({
    projectId: 'proj-1',
    taskIds: ['M1.1', 'M1.2'],
    sessionId: 'sess-pilot',
    branch: 'pilot/m1-piloted',
    worktree: '/worktrees/pilot-m1',
    summary: 'Completed via milestone pilot M1.',
    merged: {
      base: 'main',
      commit: commitSha,
      summary: `Merged pilot/m1-piloted into main as ${commitSha.slice(0, 7)}.`,
      detail: 'Removed worktree /worktrees/pilot-m1.',
    },
  })

  const m1 = view.milestones.find((m) => m.id === 'M1')
  assert.deepEqual(m1.progress, { done: 2, total: 2 })
  for (const task of m1.tasks) {
    assert.equal(task.status, 'done')
    assert.deepEqual(task.chatSessionIds, ['sess-pilot'])
    assert.equal(task.lastSummary, 'Completed via milestone pilot M1.')
    assert.deepEqual(task.target, { branch: 'pilot/m1-piloted', worktree: '/worktrees/pilot-m1' })
    assert.equal(task.integration?.outcome, 'merged')
    assert.equal(task.integration?.commit, commitSha)
  }
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/pilot-kernel.test.mjs`
Expected: FAIL (`kernel.addClaimGuard is not a function`).

- [ ] **Step 3: Move feedback helpers to `src/core/feedback-text.mjs`, add `'milestone-piloted'` to `src/core/errors.mjs`, and add `addClaimGuard` + `completeTasks` + `setIntegrating` to `src/core/service.mjs`**

Update `src/core/errors.mjs` — add `'milestone-piloted': 409` to `STATUS_BY_CODE`:
```js
  'milestone-dropped': 409,
  'milestone-piloted': 409,
```

Append `feedbackMessage`, `approvalMessage`, and `collectFeedback` to `src/core/feedback-text.mjs`:
```js
/**
 * Text of the SPEC §7 follow-up message delivered to a claimant session.
 * @param {{ id: string, title: string }} task @param {string} text human feedback
 * @returns {string}
 */
export function feedbackMessage(task, text) {
  return `[Roadmap review] Feedback on ${task.id} "${task.title}":\n${text}\nAddress it, then call roadmap_submit again.`
}

/**
 * Text of the follow-up message delivered to the claimant when a human approves its task.
 * @param {{ id: string, title: string }} task
 * @param {{ base: string, commit: string, notes?: string[] }} [merged]
 * @returns {string}
 */
export function approvalMessage(task, merged) {
  const head = `[Roadmap review] Approved ${task.id} "${task.title}": the task is done and your claim is released. Do not change this task further.`
  if (merged === undefined || merged === null) return head
  return [head, `Merged into ${merged.base} as ${String(merged.commit).slice(0, 7)}.`, ...(merged.notes ?? [])].join('\n')
}

/**
 * Every feedback text recorded on one task, oldest first, including texts carried onto a system release.
 * @param {{ events?: Array<{ kind?: string, actor?: string, text?: string }> } | undefined} state
 * @param {{ kind?: string, text?: string }} [precedingEvent]
 * @returns {string[]}
 */
export function collectFeedback(state, precedingEvent) {
  const out = []
  const events = Array.isArray(state?.events) ? state.events : []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    if (event?.kind === 'feedback' && typeof event.text === 'string' && event.text.trim()) out.push(event.text)
    if (event?.kind !== 'release' || event.actor !== 'system') continue
    const carried = markedFeedback(event.text)
    if (carried === null || !carried.trim()) continue
    const previous = i === 0 ? precedingEvent : events[i - 1]
    const alreadyListed = previous?.kind === 'feedback' && previous.text === carried
    if (!alreadyListed) out.push(carried)
  }
  return out
}
```

In `src/core/service.mjs`:
1. Replace the inline `feedbackMessage`, `approvalMessage`, `collectFeedback` definitions with:
```js
import { approvalMessage, collectFeedback, feedbackMessage, markedFeedback, undeliverableMarker } from './feedback-text.mjs'
export { approvalMessage, collectFeedback, feedbackMessage, isPlainString }
```
2. Add `const claimGuards = []` and `function addClaimGuard(fn) { if (typeof fn === 'function') claimGuards.push(fn) }`.
3. In `assertClaimable(view, taskId, sessionId)` (right after `if (target.task.status === 'dropped') ...`):
```js
    for (const guard of claimGuards) guard({ projectId: view.project.projectId, view, task: target.task, milestone: target.milestone, sessionId })
```
4. In `claimableOf(view, sessionId)`: skip any task where a `claimGuards` callback throws:
```js
        if (claimGuards.some((guard) => {
          try { guard({ projectId: view.project.projectId, view, task, milestone, sessionId }); return false } catch { return true }
        })) continue
```
5. Add `completeTasks({ projectId, taskIds, sessionId, branch, worktree = null, summary, merged })` (topologically orders `taskIds` by `depends`, skips already-`done` tasks, and emits `[claim, submit, integrate, approve]` commands in one `commit(projectId, commands)` call):
```js
  async function completeTasks({ projectId, taskIds, sessionId, branch, worktree = null, summary, merged }) {
    const record = requireRecord(projectId)
    const view = viewOf(record, await readRoadmap(record))
    const wanted = new Set(taskIds)
    const tasks = new Map()
    for (const id of wanted) tasks.set(id, findTask(view, id).task)
    const ordered = []
    const visiting = new Set()
    const visit = (id) => {
      if (ordered.includes(id)) return
      if (visiting.has(id)) throw fail('invalid-transition', `Dependency cycle in milestone tasks at ${id}.`)
      visiting.add(id)
      for (const dep of tasks.get(id)?.depends ?? []) if (wanted.has(dep)) visit(dep)
      visiting.delete(id)
      ordered.push(id)
    }
    for (const id of wanted) visit(id)
    const commands = []
    for (const taskId of ordered) {
      const task = tasks.get(taskId)
      if (task.status === 'done') continue
      if (task.status === 'todo') {
        commands.push({ kind: 'claim', taskId, actor: 'agent', sessionId, branch, ...(worktree ? { worktree } : {}) })
        commands.push({ kind: 'submit', taskId, actor: 'agent', sessionId, branch, ...(worktree ? { worktree } : {}), text: summary })
      } else if (task.status === 'in_progress') {
        commands.push({ kind: 'submit', taskId, actor: 'agent', sessionId: task.claim?.sessionId ?? sessionId, text: summary })
      }
      commands.push({
        kind: 'integrate', taskId, actor: 'human', outcome: 'merged', text: merged.summary, commit: merged.commit,
        verificationPending: false, ...(merged.detail ? { detail: merged.detail } : {}),
      })
      commands.push({ kind: 'approve', taskId, actor: 'human', mergedCommit: merged.commit })
    }
    if (commands.length === 0) return publish(projectId, view)
    return commit(projectId, commands)
  }
```
6. Expose `addClaimGuard`, `completeTasks`, and `setIntegrating: (projectId, value) => api.setIntegrating(projectId, value)` on `kernel`.
7. Update `LEGACY_CAPS` for `'src/core/service.mjs'` in `tests/unit/architecture.test.mjs` down to the new exact line count (≤ 1218).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/unit/pilot-kernel.test.mjs tests/unit/architecture.test.mjs`
Expected: PASS.

---

### Task 1.2: Extract generic merge pipeline into `src/core/integrate.mjs` and rewire `src/features/integration/service.mjs`

**Files:**
- Create: `src/core/integrate.mjs`
- Modify: `src/features/integration/service.mjs`
- Test: `tests/host/integrate.test.mjs` and `tests/host/git-integrate.test.mjs` (existing suites + new `tests/unit/core-integrate.test.mjs`)

**Interfaces:**
- Produces in `src/core/integrate.mjs`:
  - `tail(text: unknown, max?: number): string`
  - `runCheck(command: string, cwd: string, opts: { timeoutMs: number, signal?: AbortSignal }): Promise<{ ok: boolean, output: string }>`
  - `runMergePipeline(opts: { project: { commonDir: string, baseBranch: string, verifyCommand: string }, target: { branch: string, worktree: string|null, mergeTitle: string }, verificationPending?: boolean, config: { gitTimeoutMs: number, verifyTimeoutMs: number }, git?: object, check?: typeof runCheck, checks?: Set<AbortController>, halted?: (before: string) => boolean, onStep?: (step: 'preflight'|'rebase'|'check'|'merge'|'cleanup') => void, onPendingVerification?: () => Promise<void>, mergedEarlier?: (root: string, base: string) => Promise<{ commit: string }|null>, missingBranchMessage?: string, revalidate: () => Promise<boolean>, onVerifiedMerge?: (info: { commit: string, summary: string, notes: string[], already: boolean }) => Promise<boolean> }): Promise<{ outcome: 'halted'|'merged'|'already-merged'|'conflict'|'check-failed'|'blocked', text?: string, detail?: string, commit?: string, base?: string, notes?: string[], verificationPending?: boolean }>`

- [ ] **Step 1: Write `tests/unit/core-integrate.test.mjs` testing `tail`, `runCheck`, and `runMergePipeline` conflict & halted paths**

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tail, runCheck, runMergePipeline } from '../../src/core/integrate.mjs'

test('tail trims CR/LF and clamps to max characters with a leading ellipsis', () => {
  assert.equal(tail('hello\r\nworld\n', 100), 'hello\nworld')
  assert.equal(tail('abcdefghij', 5), '…ghij')
})

test('runCheck runs a shell command and returns ok/output', async () => {
  const ok = await runCheck('echo ready', process.cwd(), { timeoutMs: 5000 })
  assert.equal(ok.ok, true)
  assert.match(ok.output, /ready/)

  const bad = await runCheck('echo boom >&2; exit 2', process.cwd(), { timeoutMs: 5000 })
  assert.equal(bad.ok, false)
  assert.match(bad.output, /boom/)
})

test('runMergePipeline stops cleanly when halted before preflight', async () => {
  const result = await runMergePipeline({
    project: { commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: '' },
    target: { branch: 'pilot/m1', worktree: '/wt', mergeTitle: 'Merge M1' },
    config: { gitTimeoutMs: 1000, verifyTimeoutMs: 1000 },
    halted: () => true,
    revalidate: async () => true,
  })
  assert.equal(result.outcome, 'halted')
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/core-integrate.test.mjs`
Expected: FAIL (`Cannot find module '../../src/core/integrate.mjs'`).

- [ ] **Step 3: Create `src/core/integrate.mjs` and refactor `src/features/integration/service.mjs` to delegate to it**

Create `src/core/integrate.mjs` containing `tail`, `runCheck`, `notReady`, `conflictDetail`, and `runMergePipeline` (extracted verbatim from `src/features/integration/service.mjs` lines 16–278, parameterized by `target: { branch, worktree, mergeTitle }`, `mergedEarlier`, `onPendingVerification`, `revalidate`, and `onVerifiedMerge` so zero git or TOCTOU checks change). Update `src/features/integration/service.mjs` to re-export `tail` and `runCheck` from `../../core/integrate.mjs` and call `runMergePipeline` inside `run(...)`, shrinking `src/features/integration/service.mjs` from 324 lines to ~145 lines.

- [ ] **Step 4: Run unit, host integration, and architecture tests**

Run: `npm run check && npm test`
Expected: PASS (all existing `tests/host/integrate.test.mjs` and `tests/host/git-integrate.test.mjs` cases pass unchanged).

- [ ] **Step 5: Commit M14.1**

```bash
git add src/core/errors.mjs src/core/feedback-text.mjs src/core/service.mjs src/core/integrate.mjs src/features/integration/service.mjs tests/unit/architecture.test.mjs tests/unit/pilot-kernel.test.mjs tests/unit/core-integrate.test.mjs
git commit -m "M14.1: extract core merge pipeline and add kernel claim guard and completeTasks"
```

---

# M14.2 — Pilot state machine, storage and tools (`task/m14-2-pilot-state-machine-and-tools`)

### Task 2.1: Pilot errors, Zod schema, and lazy `roadmap-board-pilots` storage domain

**Files:**
- Create: `src/features/pilot/errors.mjs`
- Create: `src/features/pilot/schema.mjs`
- Modify: `src/core/store.mjs`
- Modify: `src/domain.mjs`
- Modify: `tests/unit/terms.test.mjs`
- Test: `tests/unit/domain-schema.test.mjs` (keep passing) + `tests/unit/pilot-schema.test.mjs`

**Interfaces:**
- Produces in `src/features/pilot/errors.mjs`:
  `errors` and `fail` for:
  - `'unknown-pilot': 404`
  - `'pilot-not-startable': 409`
  - `'pilot-wrong-phase': 409`
  - `'pilot-gate-unmet': 409`
  - `'pilot-not-owner': 403`
  - `'pilot-stale-revision': 409`
  - `'pilot-goal-unavailable': 503`
  - `'pilot-skills-install-failed': 502`
- Produces in `src/features/pilot/schema.mjs`: `PILOT_PHASES`, `pilotRowSchema(z)`, `pilotRowParser()`.
- Produces in `src/core/store.mjs` & `src/domain.mjs`: `PILOTS_DOMAIN_SPEC`, `memoryPilotsTable`, `lazyPilotsTable`, `roadmapPilotsDomainSpec()`, and optional `pilotConfig` on `projectRecordSchema(z)`:
  `pilotConfig: z.object({ superpowers: z.boolean().optional(), superpowersInstall: z.enum(['project']).nullable().optional(), maxGoalRounds: z.number().int().positive().optional() }).optional()`.

- [ ] **Step 1: Write failing schema test `tests/unit/pilot-schema.test.mjs`**

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pilotRowSchema } from '../../src/features/pilot/schema.mjs'
import { projectRecordSchema } from '../../src/domain.mjs'

const require = createRequire(import.meta.url)
const zod = require('zod')
const z = zod.z ?? zod

test('pilotRowSchema validates a full pilot record and rejects invalid phases', () => {
  const schema = pilotRowSchema(z)
  const valid = {
    id: '00000000-0000-4000-8000-000000000001',
    projectId: 'proj-1',
    milestoneId: 'M14',
    milestoneTitle: 'Milestone pilot',
    taskIds: ['M14.1', 'M14.2'],
    sessionId: 'session-1',
    goalId: 'goal-1',
    branch: 'pilot/m14-milestone-pilot',
    worktree: '/tmp/wt',
    phase: 'spec',
    resumePhase: null,
    blockerReason: null,
    draftSpec: null,
    pendingQuestion: null,
    revisions: [],
    reviews: [],
    qaRuns: [],
    decisions: [],
    taskProgress: {},
    lastMerge: null,
    superpowers: false,
    history: [{ phase: 'spec', actor: 'human', text: 'Pilot started', at: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
  }
  assert.deepEqual(schema.parse(valid), valid)
  assert.throws(() => schema.parse({ ...valid, phase: 'bogus' }))
})

test('projectRecordSchema accepts optional pilotConfig', () => {
  const schema = projectRecordSchema(z)
  const parsed = schema.parse({
    projectId: 'proj-1',
    commonDir: '/repo/.git',
    repoName: 'repo',
    baseBranch: 'main',
    roadmapPath: 'ROADMAP.md',
    events: [],
    updatedAt: 1000,
    pilotConfig: { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 150 },
  })
  assert.deepEqual(parsed.pilotConfig, { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 150 })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/pilot-schema.test.mjs`
Expected: FAIL (`Cannot find module '../../src/features/pilot/schema.mjs'`).

- [ ] **Step 3: Implement `errors.mjs`, `schema.mjs`, `store.mjs` (`PILOTS_DOMAIN_SPEC` + `lazyPilotsTable`), `domain.mjs` (`roadmapPilotsDomainSpec` + `pilotConfig`), and update `tests/unit/terms.test.mjs`**

Create `src/features/pilot/errors.mjs`:
```js
import { defineErrors } from '../../core/errors.mjs'

export const errors = Object.freeze({
  'unknown-pilot': 404,
  'pilot-not-startable': 409,
  'pilot-wrong-phase': 409,
  'pilot-gate-unmet': 409,
  'pilot-not-owner': 403,
  'pilot-stale-revision': 409,
  'pilot-goal-unavailable': 503,
  'pilot-skills-install-failed': 502,
})

export const fail = defineErrors(errors)
```

Create `src/features/pilot/schema.mjs`:
```js
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const PILOT_PHASES = /** @type {const} */ ([
  'spec',
  'asking',
  'planning',
  'awaiting_approval',
  'implementing',
  'local_review',
  'qa',
  'awaiting_review',
  'merging',
  'paused',
  'blocked',
  'done',
  'aborted',
])

export function pilotRowSchema(z) {
  const question = z.object({
    id: z.string(),
    question: z.string(),
    askedAt: z.number().int(),
    answer: z.string().nullable(),
    answeredAt: z.number().int().nullable(),
  })
  const revision = z.object({
    number: z.number().int().positive(),
    spec: z.string(),
    plan: z.string(),
    summary: z.string().nullable(),
    at: z.number().int(),
  })
  const review = z.object({
    commit: z.string(),
    verdict: z.enum(['clean', 'changes']),
    summary: z.string(),
    deferredMinors: z.array(z.string()),
    at: z.number().int(),
  })
  const qaRun = z.object({
    commit: z.string(),
    subagentSessionId: z.string().nullable(),
    verdict: z.enum(['pending', 'approve', 'reject']),
    summary: z.string().nullable(),
    reportIds: z.array(z.string()),
    at: z.number().int(),
  })
  const decision = z.object({
    gate: z.enum(['plan', 'review']),
    revision: z.number().int().positive().nullable(),
    decision: z.enum(['approve', 'changes']),
    text: z.string().nullable(),
    at: z.number().int(),
  })
  const taskEntry = z.object({
    done: z.boolean(),
    note: z.string().nullable(),
    commit: z.string().nullable(),
    at: z.number().int(),
  })
  const mergeOutcome = z.object({
    outcome: z.enum(['merged', 'conflict', 'check-failed', 'blocked']),
    text: z.string(),
    commit: z.string().nullable(),
    detail: z.string().nullable(),
    verificationPending: z.boolean().optional(),
    at: z.number().int(),
  })
  const historyEntry = z.object({
    phase: z.enum(PILOT_PHASES),
    actor: z.enum(['agent', 'human', 'system']),
    text: z.string(),
    at: z.number().int(),
  })
  return z.object({
    id: z.string(),
    projectId: z.string(),
    milestoneId: z.string(),
    milestoneTitle: z.string(),
    taskIds: z.array(z.string()),
    sessionId: z.string(),
    goalId: z.string().nullable(),
    branch: z.string(),
    worktree: z.string(),
    phase: z.enum(PILOT_PHASES),
    resumePhase: z.enum(PILOT_PHASES).nullable(),
    blockerReason: z.string().nullable(),
    draftSpec: z.string().nullable(),
    pendingQuestion: question.nullable(),
    revisions: z.array(revision),
    reviews: z.array(review),
    qaRuns: z.array(qaRun),
    decisions: z.array(decision),
    taskProgress: z.record(z.string(), taskEntry),
    lastMerge: mergeOutcome.nullable(),
    superpowers: z.boolean(),
    history: z.array(historyEntry),
    createdAt: z.number().int(),
    updatedAt: z.number().int(),
  })
}

export function pilotRowParser() {
  const zod = require('zod')
  const schema = pilotRowSchema(zod.z ?? zod)
  return row => schema.parse(row)
}
```

In `src/core/store.mjs`: add `export const PILOTS_DOMAIN_SPEC = Object.freeze({ name: 'roadmap-board-pilots', version: 1 })`, `export function pilotsTable(raw)` (`get`, `put`, `entries`, `listByProject(projectId)`), `lazyPilotsTable(pilotsDomain)`, and pass `pilotsDomain` as the 7th parameter of `fromDomain` (closing `await pilots?.close()` in `close()`).
In `src/domain.mjs`: import `PILOTS_DOMAIN_SPEC` and `pilotRowSchema`, add `pilotConfig` to `projectRecordSchema(z)`, and export `roadmapPilotsDomainSpec()`.
In `src/core/view.mjs`: expose `pilotConfig: { superpowers: record.pilotConfig?.superpowers === true, superpowersInstall: record.pilotConfig?.superpowersInstall ?? null, maxGoalRounds: record.pilotConfig?.maxGoalRounds ?? 200 }` on `view.project`.
In `tests/unit/terms.test.mjs`: add a narrow, documented exemption for `src/features/pilot/` files, `pilotConfig` in `src/domain.mjs` / `src/core/view.mjs`, and `const PILOT_COPY = /^["'](?:pilot\.|error\.pilot-)[\w.-]+["']: /` so `terms.test.mjs` continues enforcing milestone/task terminology everywhere else.

- [ ] **Step 4: Run tests**

Run: `node --test tests/unit/pilot-schema.test.mjs tests/unit/domain-schema.test.mjs tests/unit/terms.test.mjs`
Expected: PASS.

---

### Task 2.2: Pure state machine (`src/features/pilot/model.mjs`) and prompts (`src/features/pilot/prompts.mjs`)

**Files:**
- Create: `src/features/pilot/model.mjs`
- Create: `src/features/pilot/prompts.mjs`
- Test: `tests/unit/pilot-model.test.mjs`
- Test: `tests/unit/pilot-prompts.test.mjs`

**Interfaces:**
- Produces in `src/features/pilot/model.mjs`:
  - `ACTIVE_PILOT_PHASES`, `HUMAN_WAIT_PHASES` (`new Set(['asking', 'awaiting_approval', 'awaiting_review', 'merging', 'paused', 'blocked'])`), `TERMINAL_PHASES` (`new Set(['done', 'aborted'])`)
  - `isPilotActive(row): boolean`
  - `checkMilestoneStartable(view, milestoneId, activePilots): { milestone, openTasks }` (throws `milestone-piloted` if already piloted; `pilot-not-startable` if dropped, empty/all-done, any task already claimed/active, or any dependency outside the milestone is not `done`)
  - `pilotBranchName(milestoneId, title): string` (`pilot/<id-lower>-<slug>`)
  - `pilotConfirmationToken(record, pilot): string` (SHA-256 over `projectId`, `commonDir`, `baseBranch`, `verifyCommand`, `pilot.id`, `pilot.phase`, `pilot.branch`, `pilot.worktree`, latest QA `commit`)
  - Pure transition reducers: `applyAsk`, `applyAnswer`, `applySubmitSpec`, `applySubmitPlan`, `applyPlanDecision`, `applyTaskDone`, `applyFinishImplementation`, `applyRecordReview`, `applyStartBlindQa`, `applyRecordQa`, `applyReviewDecision`, `applyMergeOutcome`, `applyPause`, `applyResume`, `applyBlock`, `applyAbort` (each validates current `phase` — throwing `pilot-wrong-phase`, `pilot-stale-revision`, or `pilot-gate-unmet` — and appends a `history` entry).
- Produces in `src/features/pilot/prompts.mjs`:
  - `pilotGoalObjective(milestone): string`
  - `pilotPhaseInstructions(pilot, milestone, { superpowers }): string`
  - `pilotKickoffMessage({ pilot, milestone, openTasks, agentsText, superpowers }): string`
  - `blindQaPrompt({ pilot, milestone, openTasks, headCommit, verifyCommand }): string` (strictly excludes `draftSpec`, `revisions`, `decisions`, and chat!)
  - `gateResumeMessage(kind, payload): string`

- [ ] **Step 1: Write failing unit tests `tests/unit/pilot-model.test.mjs` and `tests/unit/pilot-prompts.test.mjs`**

`tests/unit/pilot-model.test.mjs` tests:
1. `checkMilestoneStartable`: refuses dropped milestone, all-done milestone, milestone with a claimed task, milestone with an undone external dependency, and milestone with an active pilot (`milestone-piloted`). Allows intra-milestone dependencies!
2. Full happy-path state machine: `spec -> asking -> spec -> planning -> awaiting_approval -(changes)-> planning -> awaiting_approval -(approve)-> implementing -> (task_done all) -> local_review -(changes)-> implementing -> local_review -(clean)-> qa -(reject)-> implementing -> local_review -> qa -(approve with M5 QA pass on HEAD for every open task)-> awaiting_review -(changes)-> implementing -> ... -> awaiting_review -(approve)-> merging -> done`.
3. Gate enforcement:
   - `applyFinishImplementation` throws `pilot-gate-unmet` until every `openTaskId` is marked `done: true` in `taskProgress`.
   - `applyPlanDecision` throws `pilot-stale-revision` when `revision !== latest.number`, and requires non-empty `text` when `decision === 'changes'`.
   - `applyRecordQa` with `verdict: 'approve'` throws `pilot-gate-unmet` if any open task lacks a `latest` QA report on `headCommit` with `verdict === 'pass'`.
   - `applyPause` / `applyBlock` save `resumePhase`, and `applyResume` restores `resumePhase`.
   - Illegal transitions from every phase throw `pilot-wrong-phase` naming the current phase and expected step.

`tests/unit/pilot-prompts.test.mjs` tests:
1. With `superpowers: true`, `pilotPhaseInstructions` names `brainstorming` in `spec`, `writing-plans` in `planning`, `subagent-driven-development` and `test-driven-development` in `implementing`, `requesting-code-review` and `receiving-code-review` in `local_review`, and `verification-before-completion` before gates.
2. With `superpowers: false`, `pilotPhaseInstructions` never mentions superpowers skill names and gives self-contained phase instructions.
3. `blindQaPrompt` includes every task's `id`, `title`, and `doneWhen`, `headCommit`, `branch`, and `verifyCommand`, and NEVER contains `draftSpec` or `plan` text even if present on `pilot`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/unit/pilot-model.test.mjs tests/unit/pilot-prompts.test.mjs`
Expected: FAIL (`Cannot find module`).

- [ ] **Step 3: Implement `src/features/pilot/model.mjs` and `src/features/pilot/prompts.mjs`**

Implement every pure reducer and prompt builder cleanly (<250 lines per file). Ensure `pilotBranchName('M14', 'Milestone pilot!')` produces `'pilot/m14-milestone-pilot'`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/unit/pilot-model.test.mjs tests/unit/pilot-prompts.test.mjs`
Expected: PASS.

---

### Task 2.3: Optional `task_id` pilot support in `qa-reports`, `pilot` service & `pilot_*` tools

**Files:**
- Modify: `src/features/qa-reports/service.mjs`
- Modify: `src/features/qa-reports/tools.mjs`
- Create: `src/features/pilot/service.mjs`
- Create: `src/features/pilot/tools.mjs`
- Create: `src/features/pilot/index.mjs`
- Modify: `src/features/index.mjs`
- Test: `tests/host/pilot-tools.test.mjs`

**Interfaces:**
- Modifies `src/features/qa-reports/tools.mjs` & `service.mjs`:
  - `roadmap_report_qa` accepts optional `task_id?: string`.
  - `QaPort` gains optional `pilotTarget?: (projectId: string, lineage: string[], taskId: string) => Promise<{ id: string, branch: string } | null>`. When `taskOfLineage(view, lineage)` is `null` and `input.taskId` is provided, `qa-reports` calls `service.pilotTarget(projectId, lineage, input.taskId)` (re-checked inside `serialize(projectId, ...)`!) so a blind QA subagent delegated from the pilot session in `phase === 'qa'` can file immutable M5 QA reports per milestone task.
- Produces in `src/features/pilot/tools.mjs`:
  - `pilot_status`
  - `pilot_ask` (`{ question }`)
  - `pilot_submit_spec` (`{ spec }`)
  - `pilot_submit_plan` (`{ plan, spec?, summary? }`)
  - `pilot_task_done` (`{ task_id, note, commit? }`)
  - `pilot_finish_implementation` (`{ summary }`)
  - `pilot_record_review` (`{ commit, verdict: 'clean'|'changes', summary, deferred_minors?: string[] }`)
  - `pilot_start_blind_qa` (`{ commit }` — resolves commit SHA, builds server-owned `blindQaPrompt`, spawns fresh subagent via `pilotPorts.spawner` when available)
  - `pilot_record_qa` (`{ commit, verdict: 'approve'|'reject', summary }`)
  - `pilot_block` (`{ reason }`)

- [ ] **Step 1: Write failing host test `tests/host/pilot-tools.test.mjs`**

Test a full `createRoadmapService` + `createTools` setup in memory:
1. Seed an active pilot row for milestone `M1` owned by `sess-pilot`.
2. Verify `roadmap_claim` by another session on `M1.1` fails with `milestone-piloted` (409), while `M2.1` remains claimable.
3. Verify any `pilot_*` tool called by `sess-other` fails with `pilot-not-owner` (403).
4. Drive `sess-pilot` through `pilot_status` → `pilot_submit_spec` → `pilot_submit_plan` (transitions to `awaiting_approval`).
5. Call `service.pilotDecide({ pilotId, gate: 'plan', revision: 1, decision: 'approve' })` → transitions to `implementing`.
6. Verify `pilot_finish_implementation` fails with `pilot-gate-unmet` before `pilot_task_done` is called for `M1.1` and `M1.2`, then succeeds after both are marked done (`implementing -> local_review`).
7. Drive `pilot_record_review({ commit: headSha, verdict: 'clean', summary: '0 Critical/Important' })` (`local_review -> qa`).
8. Verify `pilot_record_qa({ commit: headSha, verdict: 'approve', summary: 'All pass' })` fails with `pilot-gate-unmet` before M5 QA reports exist on `headSha`; then file M5 QA reports via `roadmap_report_qa` with `task_id: 'M1.1'` and `'M1.2'` from a child subagent (`parent: 'sess-pilot'`), and verify `pilot_record_qa` transitions `qa -> awaiting_review`!

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/host/pilot-tools.test.mjs`
Expected: FAIL (`Cannot find module`).

- [ ] **Step 3: Implement `qa-reports` optional `task_id`, `src/features/pilot/service.mjs`, `tools.mjs`, `index.mjs`, and register in `src/features/index.mjs`**

Wire `pilotPorts` in `createRoadmapService` options (`pilotPorts.qaReportsOf = projectId => service.listQaReports({ projectId })`, and `qa-reports` reads `deps.pilotPorts?.pilotTarget`). Register `pilot` in alphabetical order in `src/features/index.mjs`.

- [ ] **Step 4: Run tests**

Run: `npm run check && npm test`
Expected: PASS (including `architecture.test.mjs`, `terms.test.mjs`, `qa-reports.test.mjs`, and `pilot-tools.test.mjs`).

- [ ] **Step 5: Commit M14.2**

```bash
git add src/core/store.mjs src/core/view.mjs src/domain.mjs src/features/index.mjs src/features/qa-reports/service.mjs src/features/qa-reports/tools.mjs src/features/pilot/ tests/unit/terms.test.mjs tests/unit/pilot-schema.test.mjs tests/unit/pilot-model.test.mjs tests/unit/pilot-prompts.test.mjs tests/host/pilot-tools.test.mjs
git commit -m "M14.2: pilot state machine, storage domain, claim guard, and pilot_* tools"
```

---

# M14.3 — Start, goal and gate decisions (`task/m14-3-pilot-start-goal-and-merge`)

### Task 3.1: DSH Goal port (`src/features/pilot/goal-port.mjs`) and Pilot starter (`src/features/pilot/starter.mjs`)

**Files:**
- Create: `src/features/pilot/goal-port.mjs`
- Create: `src/features/pilot/starter.mjs`
- Test: `tests/host/pilot-start.test.mjs`

**Interfaces:**
- Produces in `src/features/pilot/goal-port.mjs`:
  `createGoalPort(ctx)` returning:
  - `available(): boolean` (`ctx.get('goals') !== undefined && typeof ctx.get('sessionController')?.resolveAgent === 'function'`)
  - `get(sessionId): Promise<GoalView | null>`
  - `create(sessionId, { objective, maxGoalRounds }): Promise<GoalView>`
  - `pause(sessionId, goalId?): Promise<GoalView | null>` (idempotent if already `'paused'`)
  - `resume(sessionId, goalId?): Promise<GoalView | null>` (idempotent if already `'active'` and `activation === 'armed'`)
  - `complete(sessionId, goalId?): Promise<GoalView | null>` (idempotent if already `'complete'`)
  - `clear(sessionId, goalId?): Promise<void>`
- Produces in `src/features/pilot/starter.mjs`:
  `createPilotStarter({ service, git, sessions, goals, gitOptions, rosterText, installProjectSkills })`
  - Order: check startable → `git.addWorktree` (`pilot/<milestone-id>-<slug>`) → optional project-level Superpowers commit (`pilot: add superpowers skills`) → `sessions.create(root)` → `sessions.setCwd(session, worktree)` → `service.pilotCreateRow(...)` → `goals.create(session, { objective, maxGoalRounds })` → `service.pilotAttachGoal(pilotId, goal.id)` → `sessions.deliver(session, kickoff)`.
  - Any failure after `addWorktree` wraps the error keeping its `RoadmapError` code/status (or `'pilot-start-failed'`/500) and naming the kept `worktree` and `sessionId` (never deletes!).

- [ ] **Step 1: Write failing host test `tests/host/pilot-start.test.mjs`**

Test against a real temporary Git repository + fake `sessions` & `goals` ports:
1. Happy path: creates `pilot/m1-...` worktree & branch, creates session, sets cwd to worktree, creates pilot row in `spec`, creates armed goal with `maxGoalRounds: 200`, delivers kickoff with milestone tasks and roster.
2. Failure after worktree creation (e.g., `goals.create` throws): keeps worktree on disk and names both `worktree` and `sessionId` in the error message.
3. Gate transitions pause and resume the goal:
   - `pilot_ask` pauses the goal; `POST /pilot/runs/:pilotId/answer` records the answer, resumes the goal, and delivers the answer message to the session.
   - `pilot_submit_plan` pauses the goal; `POST /pilot/runs/:pilotId/decide` (`approve` or `changes`) resumes the goal and delivers the decision.
4. Restart reconciliation (`service.pilotReconcile()`):
   - Pilot in `awaiting_approval` whose goal was somehow `'active'` has `goals.pause` called.
   - Pilot in `implementing` whose goal has `activation: 'disarmed'` after a Host restart is NOT auto-resumed; `pilotGet` reports `goalDisarmed: true` so the board shows **Resume**, and `POST /pilot/runs/:pilotId/resume` calls `goals.resume`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/host/pilot-start.test.mjs`
Expected: FAIL (`Cannot find module '../../src/features/pilot/goal-port.mjs'`).

- [ ] **Step 3: Implement `goal-port.mjs`, `starter.mjs`, and goal pause/resume + reconciliation in `src/features/pilot/service.mjs`**

Ensure every gate entry (`asking`, `awaiting_approval`, `awaiting_review`, `merging`, `paused`, `blocked`) calls `pilotPorts.goals?.pause(row.sessionId, row.goalId)`, every human resume/decision (`answer`, `decide`, `resume`) calls `pilotPorts.goals?.resume(row.sessionId, row.goalId)` and `pilotPorts.sessions?.deliver(row.sessionId, message)`, and `abort` calls `pilotPorts.goals?.clear(row.sessionId, row.goalId)` while keeping worktree, branch, and session intact.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/host/pilot-start.test.mjs`
Expected: PASS.

---

### Task 3.2: Final review merge (`src/features/pilot/merge.mjs`), HTTP routes (`src/features/pilot/routes.mjs`), and Host wiring (`index.mjs`)

**Files:**
- Create: `src/features/pilot/merge.mjs`
- Create: `src/features/pilot/routes.mjs`
- Modify: `src/features/pilot/index.mjs`
- Modify: `src/api.mjs`
- Modify: `index.mjs`
- Test: `tests/host/pilot-merge.test.mjs`

**Interfaces:**
- Produces in `src/features/pilot/merge.mjs`:
  `createPilotMerger({ service, kernel, config, git, check, logger })`
  - Reserves project integration mutex (`kernel.assertNotIntegrating` + `kernel.setIntegrating(projectId, { taskId: pilot.milestoneId, step: 'preflight' })`), checks `confirmation === pilotConfirmationToken(record, pilot)`, transitions pilot to `'merging'`, and runs `runMergePipeline` (`src/core/integrate.mjs`).
  - On `'merged'` / `'already-merged'`: calls `kernel.completeTasks` for all milestone `taskIds`, transitions pilot to `'done'`, calls `goals.complete`, and cleans up the pilot worktree & branch.
  - On `'conflict'`, `'check-failed'`, or `'blocked'`: records `lastMerge` on the pilot row, transitions pilot back to `'implementing'`, resumes the goal, and delivers the conflict/check failure output to the pilot session so it can rebase/fix and re-run review & QA!
  - Exposes `stop()` and `settledAll()` for graceful Host unload in `index.mjs`.
- Produces in `src/features/pilot/routes.mjs`:
  - `POST /pilot/start`
  - `GET /pilot/projects/:projectId`
  - `GET /pilot/projects/:projectId/milestones/:milestoneId`
  - `POST /pilot/runs/:pilotId/answer`
  - `POST /pilot/runs/:pilotId/decide`
  - `POST /pilot/runs/:pilotId/pause`
  - `POST /pilot/runs/:pilotId/resume`
  - `POST /pilot/runs/:pilotId/abort`
  - `GET /pilot/skills/:projectId`
  - `POST /pilot/skills/install`
  - `PUT /pilot/skills/enabled`

- [ ] **Step 1: Write failing real-Git host test `tests/host/pilot-merge.test.mjs`**

Test against real temporary Git repositories via the HTTP API (`createApiHandler`):
1. Full milestone merge: pilot branch commits two files across `M1.1` and `M1.2`, reaches `awaiting_review`, human `POST /pilot/runs/:pilotId/decide` with `{ gate: 'review', decision: 'approve', confirmation }` rebases onto `main`, runs `verifyCommand`, merges `--no-ff`, deletes the pilot worktree and `pilot/m1-...` branch, marks `M1.1` and `M1.2` `done` on `BoardView`, marks pilot `done`, and completes the goal!
2. Stale/missing `confirmation` token returns 409 `integration-confirmation-required` and changes nothing.
3. Merge conflict (conflicting commit on `main`): aborts rebase cleanly, transitions pilot from `merging` back to `implementing` with `lastMerge.outcome === 'conflict'`, resumes the goal, delivers conflict details to the pilot session, and leaves `main` and the pilot worktree clean.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/host/pilot-merge.test.mjs`
Expected: FAIL (`404 No route POST /pilot/start`).

- [ ] **Step 3: Implement `merge.mjs`, `routes.mjs`, and wire `pilots`, `pilotPorts`, `pilotStarter`, and `pilotMerger` in `index.mjs` and `src/api.mjs`**

Ensure `routes.mjs` does NOT touch `deps` at route registration time (so `createApiRouter({ service: {}, streams: {} })` in `architecture.test.mjs` succeeds!). In `index.mjs`, stop and settle `host.pilotMerger` alongside `host.integrator` on unload, open `store.pilots` lazily via `roadmapPilotsDomainSpec`, populate `pilotPorts`, and run `service.pilotReconcile()` once `goals` / `sessionController` are available.

- [ ] **Step 4: Run full check & test suite**

Run: `npm run check && npm test`
Expected: PASS.

- [ ] **Step 5: Commit M14.3**

```bash
git add src/features/pilot/ src/api.mjs index.mjs tests/host/pilot-start.test.mjs tests/host/pilot-merge.test.mjs
git commit -m "M14.3: pilot start, DSH goal lifecycle, HTTP routes, and milestone merge"
```

---

# M14.4 — Superpowers detection and setup (`task/m14-4-pilot-superpowers-skills`)

### Task 4.1: Superpowers detection, toggle, user install, and queued project-branch install (`src/features/pilot/skills.mjs`)

**Files:**
- Create: `src/features/pilot/skills.mjs`
- Modify: `src/features/pilot/service.mjs`
- Modify: `src/features/pilot/starter.mjs`
- Test: `tests/unit/pilot-skills.test.mjs`
- Test: `tests/host/pilot-skills-branch.test.mjs`

**Interfaces:**
- Produces in `src/features/pilot/skills.mjs`:
  - `SUPERPOWERS_REPO = 'https://github.com/obra/superpowers.git'`
  - `SUPERPOWERS_TAG = 'v4.3.1'` (pinned release tag; overridable in tests)
  - `PILOT_SKILLS = Object.freeze(['brainstorming', 'writing-plans', 'subagent-driven-development', 'test-driven-development', 'requesting-code-review', 'receiving-code-review', 'verification-before-completion', 'using-git-worktrees'])`
  - `detectSuperpowers({ homeDir, projectRoot }): Promise<{ status: 'installed'|'partial'|'missing', skills: Array<{ name: string, location: 'user'|'project'|null, path: string|null }>, missing: string[], source: { repo: string, tag: string } }>`
    - Checks `<homeDir>/.agents/skills/<name>/SKILL.md`, `<homeDir>/.claude/skills/<name>/SKILL.md`, then `<projectRoot>/.agent/skills/<name>/SKILL.md`.
  - `installSuperpowersToDir({ targetSkillsDir, missingOnly, cloneRepo }): Promise<{ installed: string[], skipped: string[] }>`
    - Clones `SUPERPOWERS_REPO` at `--depth 1 --branch <tag>` into a fresh temp directory under `os.tmpdir()`, validates all missing `skills/<name>/SKILL.md` exist in the clone before copying any into `targetSkillsDir` via staging + rename (so a failure leaves NOTHING partial in `targetSkillsDir` and throws `pilot-skills-install-failed` 502!), never overwrites existing skill folders, and always removes the temp clone in `finally`.
  - `commitProjectSuperpowersInWorktree({ worktree, cloneRepo, execGit }): Promise<{ commit: string|null, installed: string[] }>`
    - Runs `ensureAgentLinks` / creates `.agent/skills` + `.agents/skills` & `.claude/skills` symlinks if absent in `worktree`, installs missing skills into `<worktree>/.agent/skills`, stages `.agent/skills` (and created skill symlinks), and commits `pilot: add superpowers skills` on the pilot branch!

- [ ] **Step 1: Write failing tests `tests/unit/pilot-skills.test.mjs` and `tests/host/pilot-skills-branch.test.mjs`**

`tests/unit/pilot-skills.test.mjs` tests:
1. `detectSuperpowers`: returns `missing` on empty dirs, `partial` with exact `missing` list when some skills exist in `~/.agents/skills` or `<repo>/.agent/skills`, and `installed` when the union of user + project dirs covers all `PILOT_SKILLS`.
2. `installSuperpowersToDir`: copies only missing skills into `~/.agents/skills`, preserves existing custom `SKILL.md` byte-for-byte (never overwrites), and when `cloneRepo` fails, leaves zero partial directories behind and throws `pilot-skills-install-failed` (502).
3. `PUT /pilot/skills/enabled`: updates `pilotConfig.superpowers`, increments `configVersion`, publishes SSE view, and rejects stale `baseConfigVersion` with 409 `config-version-conflict`.

`tests/host/pilot-skills-branch.test.mjs` tests:
1. `POST /pilot/skills/install` with `{ projectId, scope: 'project' }` does NOT touch `main` checkout (leaves `git status` on `main` completely clean!) and sets `pilotConfig.superpowersInstall = 'project'` + `pilotConfig.superpowers = true`.
2. Starting the next pilot (`POST /pilot/start`) installs the missing skills into `<pilot-worktree>/.agent/skills`, creates commit `pilot: add superpowers skills` on `pilot/<id>-<slug>`, clears `pilotConfig.superpowersInstall`, and delivers kickoff with `superpowers: true`!

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/unit/pilot-skills.test.mjs tests/host/pilot-skills-branch.test.mjs`
Expected: FAIL (`Cannot find module '../../src/features/pilot/skills.mjs'`).

- [ ] **Step 3: Implement `src/features/pilot/skills.mjs` and wire into `service.mjs` and `starter.mjs`**

Implement `detectSuperpowers`, `defaultCloneRepo` (`execFile('git', ['clone', '--depth', '1', '--branch', tag, repo, tempDir])` with `GIT_TERMINAL_PROMPT: '0'`), `installSuperpowersToDir`, and `commitProjectSuperpowersInWorktree`. Wire `pilotSkillsStatus`, `pilotSkillsInstall`, and `pilotSetSuperpowers` in `src/features/pilot/service.mjs` inside `kernel.serialize(projectId, ...)`.

- [ ] **Step 4: Run tests**

Run: `npm run check && npm test`
Expected: PASS.

- [ ] **Step 5: Commit M14.4**

```bash
git add src/features/pilot/skills.mjs src/features/pilot/service.mjs src/features/pilot/starter.mjs tests/unit/pilot-skills.test.mjs tests/host/pilot-skills-branch.test.mjs
git commit -m "M14.4: superpowers skill detection, toggle, and user/project installation"
```

---

# M14.5 — Board UI and documentation (`task/m14-5-pilot-board-ui`)

### Task 5.1: Split `client/630-task-chat.js` and add `pilot.*` copy + CSS styles

**Files:**
- Modify: `client/100-copy.js` (keep `const COPY = Object.freeze({` open at bottom; move `t` + `scheduleFor` to `client/105-copy-pilot.js` after closing `})`)
- Create: `client/105-copy-pilot.js`
- Modify: `client/500-styles.js`
- Modify: `client/630-task-chat.js` (keep `TaskChatPane` ~230 lines)
- Create: `client/635-kanban-board.js` (move `KanbanBoard` ~545 lines)
- Modify: `tests/unit/architecture.test.mjs` (remove `'client/630-task-chat.js'` from `LEGACY_CAPS`!)

**Interfaces:**
- Keeps `COPY` as a single `Object.freeze({ ... })` literal in generated `client.js` while keeping both `client/100-copy.js` (~550 lines) and `client/105-copy-pilot.js` (~110 lines) well below 600 lines.
- Removes `client/630-task-chat.js` from `LEGACY_CAPS` in `tests/unit/architecture.test.mjs` so both `630-task-chat.js` and `635-kanban-board.js` are governed by the strict 600-line limit.

- [ ] **Step 1: Add `client/105-copy-pilot.js`, split `client/630-task-chat.js` → `client/635-kanban-board.js`, add `.rb-pilot-*` styles (using only `--dsw-alias-*` and `--dsw-radius-*` tokens) in `client/500-styles.js`, and remove `630-task-chat.js` from `LEGACY_CAPS`**

Add `pilot.*` and `error.pilot-*` / `error.milestone-piloted` keys in `client/105-copy-pilot.js`:
- Button & start dialog: `pilot.button` (`'Pilot'`), `pilot.startMilestone` (`'Pilot {id}'`), `pilot.dialog.title` (`'Pilot milestone {id}: {title}'`), `pilot.dialog.branch` (`'Branch: {branch}'`), `pilot.dialog.openTasks` (`'{count} open tasks in dependency order'`), `pilot.dialog.start` (`'Start pilot'`), `pilot.dialog.starting` (`'Starting pilot…'`)
- Strip & phases: `pilot.phase.spec` (`'Clear spec'`), `pilot.phase.asking` (`'Waiting for your answer'`), `pilot.phase.planning` (`'Planning'`), `pilot.phase.awaiting_approval` (`'Review spec & plan'`), `pilot.phase.implementing` (`'Implementing'`), `pilot.phase.local_review` (`'Local code review'`), `pilot.phase.qa` (`'Blind QA review'`), `pilot.phase.awaiting_review` (`'Ready for human review'`), `pilot.phase.merging` (`'Merging'`), `pilot.phase.paused` (`'Paused'`), `pilot.phase.blocked` (`'Blocked'`), `pilot.phase.done` (`'Merged'`), `pilot.phase.aborted` (`'Aborted'`), `pilot.rounds` (`'Rounds {used}/{max}'`), `pilot.tasksDone` (`'Tasks {done}/{total}'`), `pilot.chat` (`'Pilot chat'`), `pilot.pause` (`'Pause'`), `pilot.resume` (`'Resume'`), `pilot.abort` (`'Abort'`), `pilot.abortConfirm` (`'Abort pilot (keeps branch & session)'`), `pilot.disarmed` (`'Session restarted — click Resume to re-arm goal'`)
- Gate cards: `pilot.gate.questionTitle`, `pilot.gate.answerPlaceholder`, `pilot.gate.sendAnswer`, `pilot.gate.planTitle`, `pilot.gate.revisionLabel`, `pilot.gate.diffShow`, `pilot.gate.diffHide`, `pilot.gate.approvePlan`, `pilot.gate.requestChanges`, `pilot.gate.changesPlaceholder`, `pilot.gate.reviewTitle`, `pilot.gate.approveMerge`, `pilot.gate.confirmMerge` (`'Rebase and merge {branch} into {base}, remove worktree {worktree}, and mark {count} tasks done.'`)
- Superpowers: `pilot.skills.title` (`'Superpowers skills'`), `pilot.skills.enable` (`'Use Superpowers skills in pilot runs'`), `pilot.skills.setup` (`'Set up Superpowers'`), `pilot.skills.pendingProject` (`'Queued: will be committed on the next pilot branch'`), `pilot.skills.installUser` (`'Install at user level (~/.agents/skills)'`), `pilot.skills.installProject` (`'Install at project level (next pilot branch)'`), `pilot.skills.source` (`'Source: {repo} @ {tag} (existing skills are never overwritten)'`)
- Error copy: `error.milestone-piloted`, `error.pilot-not-startable`, `error.pilot-wrong-phase`, `error.pilot-gate-unmet`, `error.pilot-not-owner`, `error.pilot-stale-revision`, `error.pilot-goal-unavailable`, `error.pilot-skills-install-failed`, `error.unknown-pilot`.

- [ ] **Step 2: Rebuild `client.js` and verify `architecture.test.mjs`, `terms.test.mjs`, and `client.test.mjs`**

Run: `npm run build && node --test tests/unit/architecture.test.mjs tests/unit/terms.test.mjs tests/unit/client.test.mjs`
Expected: PASS.

---

### Task 5.2: Implement `client/655-pilot.js` (Pilot bar, Start dialog, Pilot strip, Gate cards, Embedded Pilot Chat, Superpowers setup dialog) and docs

**Files:**
- Create: `client/655-pilot.js`
- Modify: `client/635-kanban-board.js` (wire `PilotToolbarButton`, `PilotBoardSection`, and `PILOT_CHAT_PREFIX` pane)
- Modify: `client/620-kanban.js` (optional 4-line `Pilot ▶` action in `kanbanFilterPopover` if under 600 lines, else keep in `PilotBoardSection` / toolbar dialog)
- Modify: `client/950-render.js` (expose `pilot` in `testHooks()`)
- Create: `docs/features/pilot.md`
- Modify: `README.md`, `SPEC.md`, `CONTRACTS.md` (add one link line each to `docs/features/pilot.md`)
- Test: `tests/unit/pilot-client.test.mjs`

**Interfaces:**
- Produces in `client/655-pilot.js` (<550 lines):
  - `pilotRequests`: `list(projectId)`, `get(projectId, milestoneId)`, `start(projectId, milestoneId)`, `answer(pilotId, text)`, `decide(pilotId, body)`, `pause(pilotId)`, `resume(pilotId)`, `abort(pilotId)`, `skills(projectId)`, `installSkills(projectId, scope, baseConfigVersion)`, `setSuperpowers(projectId, enabled, baseConfigVersion)`.
  - `useProjectPilots(projectId, refreshKey)`: fetches active pilots + skills status on load and whenever `view.updatedAt` / `view.project.configVersion` updates on SSE.
  - `PilotStartDialog`: lists startable milestones (or pre-selects a clicked milestone), shows open tasks in dependency order, branch `pilot/<id>-<slug>`, and Superpowers status (`Enable` toggle if `status === 'installed'`, or `Set up Superpowers` chooser for `user` vs `project` install if `partial`/`missing`), plus **Start pilot**.
  - `PilotStrip`: rendered on both full and compact Kanban boards for every active pilot — shows milestone badge, current stage, task count (`done/total`), goal rounds (`roundsStarted/maxGoalRounds` or disarmed notice), **Pilot chat** / **Open in DSH**, **Pause** / **Resume**, and two-step **Abort**.
  - `PilotGateCard`: rendered in the attention area when the pilot is in:
    - `asking`: question + reply box + **Send answer**
    - `awaiting_approval`: Spec + Plan Markdown viewer, line-by-line diff toggle against revision `N - 1` when `revisions.length > 1`, **Approve**, and **Request changes** (requires non-blank feedback)
    - `awaiting_review`: branch, HEAD commit, local code-review summary & deferred minors, blind-QA verdict & links to M5 QA reports, merge confirmation box naming `branch`, `baseBranch`, and `worktree`, **Approve & merge**, and **Request changes**
    - `implementing` with `lastMerge && lastMerge.outcome !== 'merged'`: banner showing the conflict / failed-check output that returned the pilot to `implementing`.
  - `PilotChatPane`: reuses `createChatTarget` (`client/625-chat-target.js`) to embed the live pilot session conversation right inside the board pane, just like `MasterPane` (`client/660-master.js`)!

- [ ] **Step 1: Write failing unit test `tests/unit/pilot-client.test.mjs`**

Test via `hooks.pilot` and `hooks.renderSnapshot`:
1. Startable milestone renders `Pilot ▶` and `PilotStartDialog` builds `POST /pilot/start` request; non-startable milestones explain why.
2. Superpowers UI:
   - When `skills.status === 'installed'`, shows the **Enable** toggle (`PUT /pilot/skills/enabled` with `baseConfigVersion`) and no install prompt.
   - When `skills.status === 'missing'` or `'partial'`, lists missing skill names and offers **Install at user level** and **Install at project level** (`POST /pilot/skills/install`), naming `github.com/obra/superpowers` and the pinned tag.
3. `PilotStrip` renders stage label, task progress, goal rounds, disarmed warning when `goalDisarmed: true`, and Pause/Resume/Abort actions on both full and compact boards.
4. `PilotGateCard` renders:
   - Question reply form in `asking`
   - Spec + Plan view and revision diff in `awaiting_approval` (disabling Request changes when reason is blank)
   - Final review summary, blind QA report links, and explicit `branch` + `worktree` confirmation in `awaiting_review`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build && node --test tests/unit/pilot-client.test.mjs`
Expected: FAIL (`hooks.pilot is undefined`).

- [ ] **Step 3: Implement `client/655-pilot.js`, wire into `client/635-kanban-board.js` and `client/950-render.js`, write `docs/features/pilot.md` + 1-line doc links, and run `npm run build`**

- [ ] **Step 4: Run the entire build, check, and test suite**

Run: `npm run build && npm run check && npm test`
Expected: PASS (every unit test, host test, `architecture.test.mjs`, `terms.test.mjs`, and `client.test.mjs` green; zero stale artifacts; every file ≤ 600 lines).

- [ ] **Step 5: Commit M14.5**

```bash
git add client/ client.js docs/features/pilot.md README.md SPEC.md CONTRACTS.md tests/unit/architecture.test.mjs tests/unit/pilot-client.test.mjs
git commit -m "M14.5: milestone pilot board UI, gate cards, superpowers setup dialog, and docs"
```
