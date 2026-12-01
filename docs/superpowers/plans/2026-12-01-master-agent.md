# Master Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project-level Master chat on the board that reports board status, proposes milestone add/drop/restore and agent/model changes (applied only after a human Confirm), and supervises running sessions on request.

**Architecture:** One new feature `src/features/master/` (session, proposals, roadmap edits, tools, routes), one new core module `src/core/git-commit.mjs` (pinned single-file commit to the base branch), one new core module `src/core/dropped.mjs` plus a parser marker for dropped milestones, and new client fragments `client/625-chat-target.js`, `client/615-dropped.js`, `client/660-master.js`. Host services the feature needs (agents, activity, sessions, models) reach it through a late-bound `masterPorts` object passed by `index.mjs`.

**Tech Stack:** Node ESM (`.mjs`), `node:test`, git CLI, DSH Cordis plugin APIs, React via `h = React.createElement` in concatenated client fragments, zod storage schemas.

Spec: `docs/superpowers/specs/2026-12-01-master-agent-design.md`.

## Global Constraints

- Follow AGENTS.md and ARCHITECTURE.md. A feature imports only `src/core/**` and its own folder; wiring only in `index.mjs`, `src/api.mjs`, `src/tools.mjs`, `src/service.mjs`, `src/domain.mjs`, `src/features/index.mjs`.
- No source file over 600 lines. Legacy caps (`tests/unit/architecture.test.mjs`) may only go down: `src/core/service.mjs` 1366, `client/630-task-chat.js` 971, `client/600-components.js` 898, `client/610-milestone-feedback-ui.js` 832, `src/core/git.mjs` 687. `service.mjs` and `git.mjs` are AT cap: any line added there must be paid for by an extraction in the same commit.
- Never edit `client.js` or `locale/*.json`; edit `client/NNN-*.js` and `locale/src/{en,vi}/<file>.json` (same keys in both), then `npm run build`.
- New tests go in new files: `tests/unit/master*.test.mjs`, `tests/unit/dropped*.test.mjs`, `tests/host/master*.test.mjs`, `tests/host/git-commit*.test.mjs`.
- Error codes unique across core and features; feature codes via `defineErrors`.
- Routes must not touch `deps` at registration time (the architecture test builds the router with `{ service: {}, streams: {} }`).
- Chat text never applies a change: only the human HTTP routes `.../confirm` and `.../reject` do; no tool calls them.
- Every gate: `npm run build && npm run check && npm test` green before each commit.
- Each roadmap task (M10.x) runs on its own branch `task/m10-x-<slug>` in `../dsh-roadmap-board-worktrees/<id>` and goes through code review → QA → `roadmap_submit` (AGENTS.md). Plan tasks are grouped by M10.x below.

## File map

| File | Responsibility | Task |
|---|---|---|
| `src/core/parser.mjs` (modify) | `DROPPED_MARKER`; `milestone.dropped` | 1 |
| `src/core/dropped.mjs` (new) | `dropView(dropped, tasks)` status override | 2 |
| `src/core/feedback-text.mjs` (new) | extracted `undeliverableMarker` / `markedFeedback` (frees service.mjs lines) | 2 |
| `src/core/service.mjs` (modify, net ≤ 0 lines) | uses `dropView`; `milestone-dropped` claim refusal | 2 |
| `src/core/errors.mjs` (modify) | `'milestone-dropped': 409` | 2 |
| `client/615-dropped.js` (new) | `droppedMilestones`, `DroppedGroup` | 3 |
| `client/625-chat-target.js` (new) | `createChatTarget` moved out of 630 | 3 |
| `client/300-helpers.js`, `client/600-components.js`, `client/630-task-chat.js` (modify) | exclude dropped, badge, render group | 3 |
| `src/core/git-commit.mjs` (new) | `commitFileToBase` | 4 |
| `src/features/master/roadmap-edit.mjs` (new) | add/drop/restore text edits, diff, validation | 5 |
| `src/features/master/schema.mjs`, `proposals.mjs` (new) | storage rows; proposal store + state machine | 6 |
| `src/core/store.mjs`, `src/domain.mjs`, `index.mjs` (modify) | tables + memory fallback + `masterPorts` | 6, 7 |
| `src/core/lifecycle.mjs` (modify) | sessions port `cancel`, `selectModel` | 7 |
| `src/features/master/{errors,session,read,prompt,service,tools,routes,index}.mjs` (new) | session, read tools, gate | 7 |
| `src/features/master/apply.mjs` (new) | confirm/reject appliers | 8, 9 |
| `src/features/master/supervise.mjs` (new) | message/stop | 9 |
| `client/660-master.js` (new), `locale/src/{en,vi}/master.json` (new) | pane, proposal cards, master model row | 10 |
| `docs/features/master.md`, `ROADMAP.md` | feature doc, M10 tasks | 0, 11 |

---

## Task 0: Put M10 on the roadmap (this docs branch)

**Files:** Modify `ROADMAP.md` (append), commit with spec and plan on `docs/master-agent`.

- [ ] **Step 1: Append M10** to the end of `ROADMAP.md`:

```markdown

## M10: Master agent

Design: `docs/superpowers/specs/2026-12-01-master-agent-design.md`. Plan: `docs/superpowers/plans/2026-12-01-master-agent.md`. One project-level Master chat reports board status and proposes milestone and agent changes; a human Confirm on the board applies them.

### M10.1: Dropped milestones
- Done when: a `<!-- roadmap-dropped: YYYY-MM-DD | reason -->` line under a milestone heading marks it dropped; its todo tasks show `dropped` and a claim is refused with `milestone-dropped`; claimed, review and done tasks keep their status; the milestone leaves overall progress, Kanban columns and chips and shows in a collapsed Dropped group with date and reason. Evidence: unit tests and GUI captures.
- Depends: —

### M10.2: Master session and read tools
- Done when: opening the Master creates one persistent session per project (reused after reload, New conversation replaces it, an unavailable session shows Retry / Start new and is never replaced silently); the `master` model mapping applies to new sessions; `master_board_status`, `master_activity` and `master_list_agents` answer in the Master session and every other session gets `not-master`. Evidence: host tests with session ids.
- Depends: M7.2

### M10.3: Roadmap proposals and confirmed commit
- Done when: add, drop and restore proposals are validated by re-parsing and shown with their exact diff; Confirm commits exactly that diff to the base branch; a moved base, changed file, dirty tree or running merge refuses with nothing changed; proposals survive a restart and New conversation stales the old ones. Evidence: real-Git fixture tests and commit ids.
- Depends: M10.1, M10.2, M8.1

### M10.4: Agent and model proposals and supervision
- Done when: agent upsert/remove and model mapping (including `master`) apply through the M7 services only after Confirm, and an outside edit marks the proposal stale; message and stop work only on sessions in the project's activity tree. Evidence: host tests and agent files before and after.
- Depends: M10.2, M1.2

### M10.5: Master pane on the board
- Done when: the Master button opens the pane on full and compact boards with header, model, New conversation, proposal cards (Confirm / Reject with reason) and error states; the `master` row shows in Subagent configuration; independent QA runs the full flow in en and vi, light and dark, and after a reload. Evidence: recording with proposal, commit and session ids.
- Depends: M10.3, M10.4
```

- [ ] **Step 2: Verify it parses**

Run: `node -e "import('./src/core/parser.mjs').then(m=>{const p=m.parseRoadmap(require('fs').readFileSync('ROADMAP.md','utf8'));console.log(p.errors, p.milestones.at(-1).tasks.map(t=>t.id))})"`
Expected: `[] [ 'M10.1', 'M10.2', 'M10.3', 'M10.4', 'M10.5' ]`

- [ ] **Step 3: Commit**

```bash
git add ROADMAP.md docs/superpowers/plans/2026-12-01-master-agent.md docs/superpowers/specs/2026-12-01-master-agent-design.md
git commit -m "docs: M10 master agent roadmap, spec refinements and plan"
```

The human merges `docs/master-agent` into `main`; then M10.1 can be claimed.

---

# M10.1 — Dropped milestones (branch `task/m10-1-dropped-milestones`)

### Task 1: Parser records the dropped marker

**Files:**
- Modify: `src/core/parser.mjs` (stays ≤ 600 lines; it is 555)
- Test: `tests/unit/dropped-parser.test.mjs`

**Interfaces:**
- Produces: `export const DROPPED_MARKER: RegExp`; each `ParsedMilestone` gains `dropped: { date: string, reason: string, line: number } | null`.

- [ ] **Step 1: Write the failing test** `tests/unit/dropped-parser.test.mjs`:

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseRoadmap, DROPPED_MARKER } from '../../src/core/parser.mjs'

const ROADMAP = `# Roadmap: Demo

## M1: Kept
### M1.1: One
- Done when: x
- Depends: —

## M2: Gone
<!-- roadmap-dropped: 2026-12-01 | Out of scope | after redesign -->
Goal text.

### M2.1: Two
- Done when: y
- Depends: M1.1
<!-- roadmap-dropped: 2026-12-02 | inside a task: ignored -->
`

test('a marker under the milestone heading marks it dropped; the reason keeps later pipes', () => {
  const parsed = parseRoadmap(ROADMAP)
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.milestones[0].dropped, null)
  assert.deepEqual(parsed.milestones[1].dropped, { date: '2026-12-01', reason: 'Out of scope | after redesign', line: 9 })
  assert.equal(parsed.milestones[1].description, 'Goal text.')
})

test('a marker inside a task, a fenced block or before any milestone is ignored, never content', () => {
  const parsed = parseRoadmap(ROADMAP)
  assert.equal(parsed.milestones[1].tasks[0].description, '')
  const fenced = parseRoadmap('## M1: A\n```\n<!-- roadmap-dropped: 2026-12-01 | x -->\n```\n')
  assert.equal(fenced.milestones[0].dropped, null)
  const outside = parseRoadmap('<!-- roadmap-dropped: 2026-12-01 | x -->\n## M1: A\n')
  assert.equal(outside.milestones[0].dropped, null)
})

test('the first marker wins; a malformed marker is plain content', () => {
  const twice = parseRoadmap('## M1: A\n<!-- roadmap-dropped: 2026-12-01 | first -->\n<!-- roadmap-dropped: 2026-12-03 | second -->\n')
  assert.equal(twice.milestones[0].dropped.reason, 'first')
  assert.equal(DROPPED_MARKER.test('<!-- roadmap-dropped: 12/01/2026 | x -->'), false)
  assert.equal(DROPPED_MARKER.test('<!-- roadmap-dropped: 2026-12-01 |  -->'), false)
})
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/unit/dropped-parser.test.mjs`
Expected: FAIL — `DROPPED_MARKER` is not exported / `dropped` is `undefined`.

- [ ] **Step 3: Implement.** In `src/core/parser.mjs`:

After `FEEDBACK_MARKER` (line 60) add:

```js
/** `<!-- roadmap-dropped: YYYY-MM-DD | reason -->` under a milestone heading: the milestone is dropped (spec 2026-12-01-master-agent §4). */
export const DROPPED_MARKER = /^ {0,3}<!--[ \t]*roadmap-dropped:[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*\|[ \t]*(\S(?:.*?\S)?)[ \t]*-->[ \t]*$/
```

In the typedef `ParsedMilestone` add `@property {{ date: string, reason: string, line: number }|null} dropped`.

Right after the `FEEDBACK_MARKER` branch in the loop (after line 348) add:

```js
    const drop = indented ? null : DROPPED_MARKER.exec(line)
    if (drop) {
      if (target?.kind === 'milestone' && target.node.dropped === null) target.node.dropped = { date: drop[1], reason: drop[2], line: lineNo }
      continue
    }
```

In the milestone literal (line 421) add `dropped: null`:
`const milestone = { id, title: milestoneTitle, line: lineNo, lines: [], tasks: [], dropped: null }`, and in the inline `@type` of `milestones` (line 265) add `dropped: { date: string, reason: string, line: number }|null`.

In the return mapping (line 517-521) add `dropped: milestone.dropped,` after `line: milestone.line,`.

- [ ] **Step 4: Run the new and existing parser tests**

Run: `node --test tests/unit/dropped-parser.test.mjs tests/unit/parser.test.mjs`
Expected: PASS. If an existing `deepEqual` on a whole milestone fails because of the new `dropped: null` key, update that expected object to include `dropped: null` (the field is part of the contract now).

- [ ] **Step 5: Commit**

```bash
git add src/core/parser.mjs tests/unit/dropped-parser.test.mjs tests/unit/parser.test.mjs
git commit -m "M10.1: parser records the roadmap-dropped milestone marker"
```

### Task 2: Dropped status in the view and claim refusal

**Files:**
- Create: `src/core/dropped.mjs`, `src/core/feedback-text.mjs`
- Modify: `src/core/service.mjs` (net line count must not grow), `src/core/errors.mjs`, `src/core/ledger.mjs` (typedef comment only)
- Test: `tests/unit/dropped-view.test.mjs`

**Interfaces:**
- Consumes: `ParsedMilestone.dropped` (Task 1).
- Produces: `dropView(dropped, tasks) → { dropped: {date, reason}|null, tasks }`; `MilestoneView.dropped: { date, reason }|null`; `TaskView.status` may be `'dropped'`; claim throws `RoadmapError` code `milestone-dropped` (409).

- [ ] **Step 1: Write the failing test** `tests/unit/dropped-view.test.mjs`. Build the service like `tests/unit/service.test.mjs` does (read its first 80 lines for the `makeService`/fixture helper and copy the minimal version: `createRoadmapService({ table: memoryTable(), config: resolveConfig({}), git: <stub> })` with a stub git module whose `readBaseFile` returns the roadmap text). Then:

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dropView } from '../../src/core/dropped.mjs'

test('dropView marks only todo tasks dropped and keeps the reason', () => {
  const tasks = [{ id: 'M2.1', status: 'todo' }, { id: 'M2.2', status: 'in_progress' }, { id: 'M2.3', status: 'done' }]
  const out = dropView({ date: '2026-12-01', reason: 'scope', line: 4 }, tasks)
  assert.deepEqual(out.dropped, { date: '2026-12-01', reason: 'scope' })
  assert.deepEqual(out.tasks.map(t => t.status), ['dropped', 'in_progress', 'done'])
})

test('dropView leaves a milestone without a marker untouched', () => {
  const tasks = [{ id: 'M1.1', status: 'todo' }]
  const out = dropView(null, tasks)
  assert.equal(out.dropped, null)
  assert.equal(out.tasks, tasks)
})
```

Add a service-level test in the same file using the copied fixture: roadmap with `## M2: Gone` + marker + `### M2.1`; assert `view.milestones[1].dropped.reason === 'scope'`, `view.milestones[1].tasks[0].status === 'dropped'`, `claimable` does not contain `M2.1`, and `service.claim({ sessionId: 's1', cwd, taskId: 'M2.1' })` rejects with `{ code: 'milestone-dropped' }`.

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/unit/dropped-view.test.mjs`
Expected: FAIL — cannot find module `src/core/dropped.mjs`.

- [ ] **Step 3: Implement `src/core/dropped.mjs`:**

```js
/**
 * Dropped milestones (spec 2026-12-01-master-agent §4). A milestone with a
 * `roadmap-dropped` marker keeps its tasks in place: `todo` tasks become
 * `dropped` (not claimable); claimed, in-review and done tasks keep their
 * status so running work is never broken.
 * @template {{ status: string }} T
 * @param {{ date: string, reason: string }|null|undefined} dropped parser value
 * @param {T[]} tasks
 * @returns {{ dropped: { date: string, reason: string }|null, tasks: T[] }}
 */
export function dropView(dropped, tasks) {
  if (dropped === null || dropped === undefined) return { dropped: null, tasks }
  return {
    dropped: { date: dropped.date, reason: dropped.reason },
    tasks: tasks.map(task => (task.status === 'todo' ? { ...task, status: 'dropped' } : task)),
  }
}
```

- [ ] **Step 4: Free lines in `service.mjs`.** Move `undeliverableMarker` and `markedFeedback` (lines 92-117, with their JSDoc) verbatim into new `src/core/feedback-text.mjs` as `export function undeliverableMarker(...)` / `export function markedFeedback(...)`, and add to service.mjs imports: `import { markedFeedback, undeliverableMarker } from './feedback-text.mjs'` (merge into one import line). Check nothing outside imports them: `grep -rn "undeliverableMarker\|markedFeedback" src tests`. If a test imports them from service.mjs, re-export with one line `export { undeliverableMarker } from './feedback-text.mjs'` only if needed.

- [ ] **Step 5: Use `dropView` and refuse the claim.** In `src/core/service.mjs`:
  - Import: `import { dropView } from './dropped.mjs'`.
  - Typedef line 17: `@typedef {'todo'|'in_progress'|'blocked'|'review'|'done'|'dropped'} Status`; line 24 add `dropped: { date: string, reason: string }|null` to `MilestoneView`.
  - `deriveView` milestone map (lines 284-291):

```js
  const milestones = parsed.milestones.map((milestone) => {
    const { dropped, tasks } = dropView(milestone.dropped, milestone.tasks.map(taskView))
    return {
      id: milestone.id,
      title: milestone.title,
      description: milestone.description,
      progress: { done: tasks.filter((task) => task.status === 'done').length, total: tasks.length },
      dropped,
      tasks,
    }
  })
```

  - `assertClaimable` first line after `const target = findTask(view, taskId)`:

```js
    if (target.task.status === 'dropped') throw fail('milestone-dropped', `task ${taskId} is in dropped milestone ${target.milestone?.id ?? ''}; restore the milestone first`)
```

  - In `src/core/errors.mjs` `STATUS_BY_CODE` add `'milestone-dropped': 409,` (the kernel throws it).
  - `src/core/ledger.mjs:11` typedef unchanged (ledger never stores `dropped`); add nothing there.

- [ ] **Step 6: Verify size and tests**

Run: `wc -l src/core/service.mjs && node --test tests/unit/dropped-view.test.mjs tests/unit/service.test.mjs tests/unit/architecture.test.mjs`
Expected: service.mjs ≤ 1366; all PASS. Then lower the `src/core/service.mjs` cap in `tests/unit/architecture.test.mjs` to the new line count.

- [ ] **Step 7: Commit**

```bash
git add src/core tests/unit/dropped-view.test.mjs tests/unit/architecture.test.mjs
git commit -m "M10.1: dropped milestones in the board view; claims refused with milestone-dropped"
```

### Task 3: Dropped milestones on the board client

**Files:**
- Create: `client/615-dropped.js`, `client/625-chat-target.js`, `locale/src/en/dropped.json`, `locale/src/vi/dropped.json`
- Modify: `client/300-helpers.js` (`usableMilestones`, `overallProgress`), `client/600-components.js` (`StatusBadge`, net 0 lines), `client/500-styles.js`, `client/630-task-chat.js` (move out `createChatTarget`; render group), `client/950-render.js` (test hooks), `locale/src/{en,vi}/status.json`, `tests/unit/architecture.test.mjs` (lower 630 cap)
- Test: `tests/unit/dropped-client.test.mjs`

**Interfaces:**
- Produces (client scope): `droppedMilestones(view) → MilestoneView[]`; `DroppedGroup({ milestones, t })`; `createChatTarget` unchanged signature, now in 625. Test hooks `droppedGroup`, `droppedMilestones`.

- [ ] **Step 1: Write the failing test** `tests/unit/dropped-client.test.mjs`. Copy the loader preamble from `tests/unit/kanban.test.mjs:1-44` (stub React, `new Function(clientSource)()`, `hooks = face.testHooks()`). Then:

```js
const view = {
  v: 1, project: { projectId: 'p' }, errors: [], removedTasks: [],
  milestones: [
    { id: 'M1', title: 'Kept', progress: { done: 1, total: 2 }, dropped: null,
      tasks: [{ id: 'M1.1', title: 'a', status: 'done', depends: [] }, { id: 'M1.2', title: 'b', status: 'todo', depends: [] }] },
    { id: 'M2', title: 'Gone', progress: { done: 0, total: 1 }, dropped: { date: '2026-12-01', reason: 'scope' },
      tasks: [{ id: 'M2.1', title: 'c', status: 'dropped', depends: [] }] },
  ],
}

test('dropped milestones leave the Kanban columns, chips and progress', () => {
  const model = hooks.kanbanModel(view, {})
  assert.deepEqual(model.chips.map(chip => chip.id), ['M1'])
  assert.equal(model.cards.has('M2.1'), false)
  assert.deepEqual(hooks.droppedMilestones(view).map(m => m.id), ['M2'])
})

test('DroppedGroup is collapsed by default and lists date and reason when opened', () => {
  const t = (key, vars) => `${key}${vars ? JSON.stringify(vars) : ''}`
  const harness = hookHarness()           // copy hookHarness from tests/unit/client.test.mjs:2939
  const tree = harness.render(() => hooks.droppedGroup({ milestones: hooks.droppedMilestones(view), t }))
  assert.match(JSON.stringify(tree), /dropped\.title/)
  assert.doesNotMatch(JSON.stringify(tree), /scope/)
})

test('an empty list renders nothing', () => {
  assert.equal(hooks.droppedGroup({ milestones: [], t: k => k }), null)
})
```

Also assert `overallProgress` via a hook if exposed (add `overallProgress` to testHooks): `{ done: 1, total: 2, percent: 50 }`.

- [ ] **Step 2: Run to verify failure**

Run: `npm run build && node --test tests/unit/dropped-client.test.mjs`
Expected: FAIL — `hooks.droppedMilestones is not a function`.

- [ ] **Step 3: Move `createChatTarget`.** Cut `client/630-task-chat.js` lines 27-123 (JSDoc + `createChatTarget`) into new `client/625-chat-target.js` with header comment `/* ── retained chat target (shared by task chat and Master) ── */`. Keep `CHAT_SOURCE`, `IDLE_CHAT` in 630 only if used solely there; `createChatTarget` uses both, so move `CHAT_SOURCE` and `IDLE_CHAT` (lines 3-4, 8) into 625 too. Fragments share one function scope and `const` is evaluated in file order, so 625 must precede every use at call time (it does: calls happen at render).

- [ ] **Step 4: Implement `client/615-dropped.js`:**

```js
    /* ── dropped milestones (spec 2026-12-01-master-agent §4) ───────────── */

    /** Milestones archived with a `roadmap-dropped` marker, in file order. */
    function droppedMilestones(view) {
      return (Array.isArray(view?.milestones) ? view.milestones : []).filter(milestone => (
        milestone !== null && typeof milestone === 'object' && typeof milestone.id === 'string' && milestone.id !== ''
        && milestone.dropped !== null && typeof milestone.dropped === 'object'
      ))
    }

    /** A collapsed group under the board: one line per dropped milestone with its date and reason. */
    function DroppedGroup({ milestones, t }) {
      const [open, setOpen] = useState(false)
      if (!Array.isArray(milestones) || milestones.length === 0) return null
      return h('section', { className: 'rb-card rb-dropped', 'data-roadmap-dropped': '' },
        h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': open, onClick: () => setOpen(value => !value) },
          h(Glyph, { name: 'chevron', size: 12 }), t('dropped.title', { count: milestones.length })),
        !open ? null : h('ul', { className: 'rb-dropped-list' }, milestones.map(milestone => h('li', { key: milestone.id },
          h('span', { className: 'rb-kb-tag' }, milestone.id), ' ', String(milestone.title ?? ''), ' ',
          h('span', { className: 'rb-caption' }, t('dropped.meta', { date: milestone.dropped.date, reason: milestone.dropped.reason }))))))
    }
```

- [ ] **Step 5: Exclude dropped elsewhere.**
  - `client/300-helpers.js` `usableMilestones`: add `&& (milestone.dropped === null || milestone.dropped === undefined)` to the filter predicate (this removes dropped milestones from Kanban, chips, timeline filter and the project-tools rows in one place).
  - `overallProgress`: iterate `usableMilestones(view)` instead of `view.milestones`.
  - `client/600-components.js` `StatusBadge`: change the list to `['todo', 'in_progress', 'blocked', 'review', 'done', 'dropped']` (same line).
  - `client/500-styles.js`: after the `.rb-st-done` rule add `.rb-st-dropped{color:var(--dsw-alias-label-tertiary)}` and `.rb-dropped{margin:8px 12px}.rb-dropped-list{margin:6px 0 0;padding-left:18px}`.
  - `client/630-task-chat.js`: in `KanbanBoard`'s final return, right after the `rb-kb-board` element (before `selected === undefined || chatOpen ? null : h(KanbanDrawer…`), add `h(DroppedGroup, { milestones: droppedMilestones(view), t }),`.
  - `client/950-render.js` `testHooks`: add `droppedMilestones, droppedGroup: DroppedGroup, overallProgress,`.
  - Locale: `locale/src/en/status.json` add `"status.dropped": "Dropped"`; vi `"status.dropped": "Đã bỏ"`. `locale/src/en/dropped.json`: `{ "dropped.title": "Dropped milestones ({count})", "dropped.meta": "dropped {date}: {reason}" }`; vi: `{ "dropped.title": "Milestone đã bỏ ({count})", "dropped.meta": "bỏ ngày {date}: {reason}" }`. Check the placeholder syntax used by existing keys (e.g. `kanban.progress` in `locale/src/en/kanban.json`) and match it.

- [ ] **Step 6: Run everything**

Run: `npm run build && wc -l client/630-task-chat.js && npm run check && npm test`
Expected: PASS. Lower the `client/630-task-chat.js` cap in `tests/unit/architecture.test.mjs` to the printed count. Update `tests/unit/kanban.test.mjs:147` only if it now fails (it should not: unknown statuses still fall to `locked`).

- [ ] **Step 7: Commit**

```bash
git add client locale/src tests/unit/dropped-client.test.mjs tests/unit/architecture.test.mjs client.js locale/*.json
git commit -m "M10.1: dropped milestones leave the board and show in a collapsed Dropped group"
```

Then M10.1 gate: code review → QA (live GUI capture of a dropped milestone, light/dark, en/vi) → `roadmap_submit`.

---

# M10.2 — Master session and read tools (branch `task/m10-2-master-session-and-read-tools`)

### Task 4: Pinned single-file commit to the base branch (core)

Tasks 4 and 5 are groundwork for M10.3 (no UI, no tool). They come first because Tasks 6–8 build on them. Ship them on the M10.2 branch, or move them to the M10.3 branch if M10.2 must stay smaller; either way, run them in this order.

**Files:**
- Create: `src/core/git-commit.mjs`
- Test: `tests/host/git-commit.test.mjs`

**Interfaces:**
- Consumes: `worktreeStatus(dir, opts)`, `branchHead(dir, branch, opts)`, `checkoutMatches(dir, commonDir, branch, tip, opts)` from `src/core/git.mjs`.
- Produces:

```js
/**
 * @returns {Promise<{ ok: true, commit: string, warnings: string[] }
 *   | { ok: false, code: 'busy'|'moved', reason: string }>}
 */
export async function commitFileToBase(root, { commonDir, baseBranch, filePath, text, expected, message }, opts)
```

- [ ] **Step 1: Write the failing test** `tests/host/git-commit.test.mjs`:

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { commitFileToBase } from '../../src/core/git-commit.mjs'

const OPTS = { timeoutMs: 20_000 }
function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rb-commit-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim()
  run('init', '-qb', 'main'); run('config', 'user.email', 'a@b'); run('config', 'user.name', 't'); run('config', 'commit.gpgsign', 'false')
  fs.writeFileSync(path.join(dir, 'ROADMAP.md'), '# Roadmap: x\n')
  fs.writeFileSync(path.join(dir, 'other.txt'), 'keep\n')
  run('add', '.'); run('commit', '-qm', 'init')
  return { dir, run, commonDir: path.join(dir, '.git'), head: run('rev-parse', 'HEAD') }
}
const input = (f, extra = {}) => ({ commonDir: f.commonDir, baseBranch: 'main', filePath: 'ROADMAP.md', text: '# Roadmap: x\n\n## M1: New\n', expected: f.head, message: 'roadmap: add M1 — New', ...extra })

test('commits exactly the file on the pinned base and updates the checkout', async (t) => {
  const f = fixture(t)
  const result = await commitFileToBase(f.dir, input(f), OPTS)
  assert.equal(result.ok, true)
  assert.equal(f.run('rev-parse', 'main'), result.commit)
  assert.equal(f.run('rev-parse', `${result.commit}^`), f.head)
  assert.equal(f.run('log', '-1', '--format=%s'), 'roadmap: add M1 — New')
  assert.equal(f.run('diff', '--name-only', f.head, result.commit), 'ROADMAP.md')
  assert.equal(fs.readFileSync(path.join(f.dir, 'ROADMAP.md'), 'utf8'), '# Roadmap: x\n\n## M1: New\n')
  assert.equal(f.run('status', '--porcelain'), '')
})

test('a moved base refuses with moved and changes nothing', async (t) => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.dir, 'other.txt'), 'moved\n'); f.run('commit', '-qam', 'move')
  const tip = f.run('rev-parse', 'main')
  const result = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([result.ok, result.code], [false, 'moved'])
  assert.equal(f.run('rev-parse', 'main'), tip)
})

test('a dirty tracked file or a running merge refuses with busy', async (t) => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.dir, 'other.txt'), 'dirty\n')
  const dirty = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([dirty.ok, dirty.code], [false, 'busy'])
  f.run('checkout', '--', 'other.txt')
  fs.writeFileSync(path.join(f.commonDir, 'MERGE_HEAD'), `${f.head}\n`)
  const merging = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([merging.ok, merging.code], [false, 'busy'])
  assert.equal(f.run('rev-parse', 'main'), f.head)
})

test('a checkout on another branch refuses with busy', async (t) => {
  const f = fixture(t)
  f.run('checkout', '-qb', 'side')
  const result = await commitFileToBase(f.dir, input(f), OPTS)
  assert.deepEqual([result.ok, result.code], [false, 'busy'])
})
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/host/git-commit.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/core/git-commit.mjs`:**

```js
/**
 * Commit one file to the base branch, pinned to the commit the change was
 * drafted on (spec 2026-12-01-master-agent §4). The commit is built with
 * plumbing in a scratch index, the branch moves by compare-and-swap from
 * `expected`, then the clean main checkout is fast-forwarded with a two-tree
 * read-tree. Nothing changes when the base moved or the checkout is busy.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { branchHead, checkoutMatches, worktreeStatus } from './git.mjs'

/** @returns {Promise<{ ok: boolean, stdout: string, stderr: string }>} */
function run(cwd, args, { timeoutMs = 20_000, input, env } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, timeout: timeoutMs, env: env === undefined ? process.env : { ...process.env, ...env }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ ok: error === null, stdout: String(stdout).trim(), stderr: String(stderr).trim() }))
    if (input !== undefined) child.stdin.end(input)
  })
}

const refusal = (code, reason) => ({ ok: false, code, reason })

/** Why the main checkout cannot take a commit now, or null. */
function busyReason(status, baseBranch) {
  if (!status.exists) return 'the main working tree is missing'
  if (status.operation !== null) return `a ${status.operation} is in progress in the main working tree`
  if (status.branch !== baseBranch) return `the main working tree is on ${status.branch ?? 'a detached HEAD'}, not ${baseBranch}`
  if (status.dirty.length > 0) return `the main working tree has uncommitted changes: ${status.dirty.slice(0, 5).join(', ')}`
  return null
}

export async function commitFileToBase(root, { commonDir, baseBranch, filePath, text, expected, message }, opts = {}) {
  const busy = busyReason(await worktreeStatus(root, opts), baseBranch)
  if (busy !== null) return refusal('busy', busy)
  const tip = await branchHead(root, baseBranch, opts)
  if (tip !== expected) return refusal('moved', `${baseBranch} moved from ${String(expected).slice(0, 7)} to ${String(tip).slice(0, 7)}`)
  if (!checkoutMatches(root, commonDir, baseBranch, expected, opts)) return refusal('busy', `the main working tree is not at ${baseBranch} ${String(expected).slice(0, 7)}`)
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-commit-'))
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') }
    const blob = await run(root, ['hash-object', '-w', '--stdin'], { ...opts, input: text })
    if (!blob.ok) return refusal('busy', `git hash-object failed: ${blob.stderr}`)
    const read = await run(root, ['read-tree', expected], { ...opts, env })
    const add = read.ok ? await run(root, ['update-index', '--add', '--cacheinfo', `100644,${blob.stdout},${filePath}`], { ...opts, env }) : read
    const tree = add.ok ? await run(root, ['write-tree'], { ...opts, env }) : add
    const commit = tree.ok ? await run(root, ['commit-tree', tree.stdout, '-p', expected, '-m', message], opts) : tree
    if (!commit.ok) return refusal('busy', `building the commit failed: ${commit.stderr}`)
    const moved = await run(root, ['update-ref', '-m', message, `refs/heads/${baseBranch}`, commit.stdout, expected], opts)
    if (!moved.ok) return refusal('moved', `${baseBranch} moved while committing: ${moved.stderr}`)
    const warnings = []
    const sync = await run(root, ['read-tree', '-m', '-u', expected, commit.stdout], opts)
    if (!sync.ok) warnings.push(`Committed ${commit.stdout.slice(0, 7)}, but updating the main checkout failed: ${sync.stderr}. Run \`git reset --keep HEAD\` in ${root} after checking it.`)
    return { ok: true, commit: commit.stdout, warnings }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}
```

Check `checkoutMatches`'s real signature in `src/core/git.mjs:272` (sync or async) and `await` it if it is async.

- [ ] **Step 4: Run**

Run: `node --test tests/host/git-commit.test.mjs tests/unit/architecture.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/git-commit.mjs tests/host/git-commit.test.mjs
git commit -m "core: pinned single-file commit to the base branch"
```

### Task 5: Roadmap edits (pure)

**Files:**
- Create: `src/features/master/roadmap-edit.mjs`
- Test: `tests/unit/master-roadmap-edit.test.mjs`

**Interfaces:**
- Consumes: `parseRoadmap`, `taskIndex` from `src/core/parser.mjs`.
- Produces:

```js
/** @typedef {{ title: string, goal?: string, tasks: { title: string, description?: string, doneWhen: string, depends?: string[] }[] }} MilestoneDraft */
export function nextMilestoneId(parsed) // → 'M<n>'
export function addMilestone(text, draft) // → { text, milestoneId, taskIds }
export function dropMilestone(text, milestoneId, { date, reason }) // → { text }
export function restoreMilestone(text, milestoneId) // → { text }
export function lineDiff(before, after, path = 'ROADMAP.md') // → unified diff string
export function validateEdit(before, after) // → string[] new parse errors (empty = valid)
// every function throws Error with `.code = 'proposal-invalid'` on bad input
```

`depends` entries are existing task ids (`M7.2`) or `+N` meaning the N-th task (1-based) of the same draft.

- [ ] **Step 1: Write the failing test** `tests/unit/master-roadmap-edit.test.mjs`:

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addMilestone, dropMilestone, restoreMilestone, lineDiff, validateEdit, nextMilestoneId } from '../../src/features/master/roadmap-edit.mjs'
import { parseRoadmap } from '../../src/core/parser.mjs'

const BASE = '# Roadmap: x\n\n## M1: First\n\n### M1.1: One\n- Done when: a\n- Depends: —\n\n## M3: Third\n\n### M3.1: Three\n- Done when: c\n- Depends: M1.1\n'

test('add allocates the next id, renders tasks and resolves +N depends', () => {
  const draft = { title: 'Master', goal: 'Board chat.', tasks: [
    { title: 'Session', doneWhen: 'works', depends: ['M1.1'] },
    { title: 'Pane', description: 'UI part.', doneWhen: 'shows', depends: ['+1'] },
  ] }
  const out = addMilestone(BASE, draft)
  assert.equal(out.milestoneId, 'M4')
  assert.deepEqual(out.taskIds, ['M4.1', 'M4.2'])
  assert.ok(out.text.startsWith(BASE))
  assert.ok(out.text.endsWith('## M4: Master\n\nBoard chat.\n\n### M4.1: Session\n- Done when: works\n- Depends: M1.1\n\n### M4.2: Pane\nUI part.\n- Done when: shows\n- Depends: M4.1\n'))
  assert.deepEqual(validateEdit(BASE, out.text), [])
  assert.equal(nextMilestoneId(parseRoadmap(out.text)), 'M5')
})

test('add rejects unknown depends, bad +N, empty tasks, multi-line titles and markers', () => {
  const bad = [
    { title: 'X', tasks: [{ title: 'a', doneWhen: 'b', depends: ['M9.9'] }] },
    { title: 'X', tasks: [{ title: 'a', doneWhen: 'b', depends: ['+2'] }] },
    { title: 'X', tasks: [] },
    { title: 'X\nY', tasks: [{ title: 'a', doneWhen: 'b' }] },
    { title: 'X', tasks: [{ title: 'a', doneWhen: 'b <!-- x -->' }] },
  ]
  for (const draft of bad) assert.throws(() => addMilestone(BASE, draft), { code: 'proposal-invalid' })
})

test('drop inserts one marker line under the heading; restore removes it', () => {
  const dropped = dropMilestone(BASE, 'M3', { date: '2026-12-01', reason: 'Out of scope' })
  assert.equal(dropped.text, BASE.replace('## M3: Third\n', '## M3: Third\n<!-- roadmap-dropped: 2026-12-01 | Out of scope -->\n'))
  assert.deepEqual(parseRoadmap(dropped.text).milestones[1].dropped, { date: '2026-12-01', reason: 'Out of scope', line: 10 })
  assert.equal(restoreMilestone(dropped.text, 'M3').text, BASE)
})

test('drop and restore refuse unknown, already dropped, not dropped and bad reasons', () => {
  assert.throws(() => dropMilestone(BASE, 'M9', { date: '2026-12-01', reason: 'x' }), { code: 'proposal-invalid' })
  assert.throws(() => dropMilestone(BASE, 'M1', { date: '2026-12-01', reason: ' ' }), { code: 'proposal-invalid' })
  assert.throws(() => dropMilestone(BASE, 'M1', { date: '2026-12-01', reason: 'a -->' }), { code: 'proposal-invalid' })
  const once = dropMilestone(BASE, 'M1', { date: '2026-12-01', reason: 'x' }).text
  assert.throws(() => dropMilestone(once, 'M1', { date: '2026-12-01', reason: 'y' }), { code: 'proposal-invalid' })
  assert.throws(() => restoreMilestone(BASE, 'M1'), { code: 'proposal-invalid' })
})

test('lineDiff shows one hunk with context; validateEdit reports only new errors', () => {
  const after = dropMilestone(BASE, 'M3', { date: '2026-12-01', reason: 'x' }).text
  const diff = lineDiff(BASE, after)
  assert.match(diff, /^--- a\/ROADMAP.md\n\+\+\+ b\/ROADMAP.md\n@@ -/)
  assert.match(diff, /\n\+<!-- roadmap-dropped: 2026-12-01 \| x -->\n/)
  assert.deepEqual(validateEdit(BASE, BASE + '\n### M3.1: Dup\n'), ['duplicate-id: Duplicate task id M3.1.'])
})
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/unit/master-roadmap-edit.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/features/master/roadmap-edit.mjs`:**

```js
/**
 * Pure ROADMAP.md edits for Master proposals (spec 2026-12-01-master-agent §4):
 * add a whole milestone, drop one with a marker line, restore it, and render
 * the exact diff the human confirms. Nothing here touches the disk.
 */
import { parseRoadmap, taskIndex } from '../../core/parser.mjs'

const invalid = (message) => Object.assign(new Error(message), { code: 'proposal-invalid' })
const MARKER_LIKE = /<!--|-->/
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** One trimmed, nonblank, marker-free line. */
function line(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(`${field} must be nonblank text.`)
  const text = value.trim()
  if (/[\r\n]/.test(text)) throw invalid(`${field} must be a single line.`)
  if (MARKER_LIKE.test(text)) throw invalid(`${field} must not contain "<!--" or "-->".`)
  return text
}

/** Optional multi-line text: trimmed lines, blank lines kept as paragraph breaks, no markers or headings. */
function block(value, field) {
  if (value === undefined || value === null || String(value).trim() === '') return ''
  if (typeof value !== 'string') throw invalid(`${field} must be text.`)
  if (MARKER_LIKE.test(value)) throw invalid(`${field} must not contain "<!--" or "-->".`)
  const lines = value.replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd())
  if (lines.some(l => /^ {0,3}#{1,3}\s/.test(l) || /^\s*[-*+]\s+(\*\*|__)?\s*(done when|depends)/i.test(l))) throw invalid(`${field} must not contain headings or Done when / Depends bullets.`)
  return lines.join('\n').trim()
}

const normalize = text => String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

export function nextMilestoneId(parsed) {
  let max = 0
  for (const m of parsed.milestones) max = Math.max(max, Number(m.id.slice(1)))
  for (const id of taskIndex(parsed).keys()) max = Math.max(max, Number(id.slice(1).split('.')[0]))
  return `M${max + 1}`
}

export function addMilestone(text, draft) {
  const before = normalize(text)
  const parsed = parseRoadmap(before)
  const title = line(draft?.title, 'Milestone title')
  const goal = block(draft?.goal, 'Goal')
  const tasks = Array.isArray(draft?.tasks) ? draft.tasks : []
  if (tasks.length === 0 || tasks.length > 30) throw invalid('A milestone needs 1 to 30 tasks.')
  const milestoneId = nextMilestoneId(parsed)
  const taskIds = tasks.map((_, i) => `${milestoneId}.${i + 1}`)
  const known = taskIndex(parsed)
  const parts = [`## ${milestoneId}: ${title}`, '']
  if (goal !== '') parts.push(goal, '')
  tasks.forEach((task, i) => {
    const depends = (Array.isArray(task?.depends) ? task.depends : []).map((dep) => {
      const ref = String(dep).trim()
      if (/^\+\d+$/.test(ref)) {
        const n = Number(ref.slice(1))
        if (n < 1 || n > tasks.length || n === i + 1) throw invalid(`Task ${i + 1}: ${ref} is not another task of this milestone.`)
        return taskIds[n - 1]
      }
      if (!known.has(ref)) throw invalid(`Task ${i + 1}: unknown dependency ${ref}.`)
      return ref
    })
    parts.push(`### ${taskIds[i]}: ${line(task?.title, `Task ${i + 1} title`)}`)
    const description = block(task?.description, `Task ${i + 1} description`)
    if (description !== '') parts.push(description)
    parts.push(`- Done when: ${line(task?.doneWhen, `Task ${i + 1} Done when`)}`)
    parts.push(`- Depends: ${depends.length === 0 ? '—' : depends.join(', ')}`, '')
  })
  const head = before === '' || before.endsWith('\n\n') ? before : before.endsWith('\n') ? `${before}\n` : `${before}\n\n`
  return { text: `${head}${parts.join('\n').replace(/\n+$/, '')}\n`, milestoneId, taskIds }
}

function milestoneOf(parsed, milestoneId) {
  const milestone = parsed.milestones.find(m => m.id === milestoneId)
  if (milestone === undefined) throw invalid(`Unknown milestone ${String(milestoneId)}.`)
  return milestone
}

export function dropMilestone(text, milestoneId, { date, reason } = {}) {
  const before = normalize(text)
  const milestone = milestoneOf(parseRoadmap(before), milestoneId)
  if (milestone.dropped !== null) throw invalid(`${milestoneId} is already dropped.`)
  if (!DATE.test(String(date))) throw invalid('date must be YYYY-MM-DD.')
  const why = line(reason, 'Reason')
  const lines = before.split('\n')
  lines.splice(milestone.line, 0, `<!-- roadmap-dropped: ${date} | ${why} -->`)
  return { text: lines.join('\n') }
}

export function restoreMilestone(text, milestoneId) {
  const before = normalize(text)
  const milestone = milestoneOf(parseRoadmap(before), milestoneId)
  if (milestone.dropped === null) throw invalid(`${milestoneId} is not dropped.`)
  const lines = before.split('\n')
  lines.splice(milestone.dropped.line - 1, 1)
  return { text: lines.join('\n') }
}

export function lineDiff(before, after, file = 'ROADMAP.md') {
  const a = normalize(before).split('\n')
  const b = normalize(after).split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1 }
  const from = Math.max(0, start - 3)
  const toA = Math.min(a.length, endA + 3)
  const toB = Math.min(b.length, endB + 3)
  const out = [`--- a/${file}`, `+++ b/${file}`, `@@ -${from + 1},${toA - from} +${from + 1},${toB - from} @@`]
  for (let i = from; i < start; i += 1) out.push(` ${a[i]}`)
  for (let i = start; i < endA; i += 1) out.push(`-${a[i]}`)
  for (let i = start; i < endB; i += 1) out.push(`+${b[i]}`)
  for (let i = endA; i < toA; i += 1) out.push(` ${a[i]}`)
  return `${out.join('\n')}\n`
}

export function validateEdit(before, after) {
  const key = error => `${error.code}: ${error.message}`
  const seen = new Set(parseRoadmap(normalize(before)).errors.map(key))
  return parseRoadmap(normalize(after)).errors.map(key).filter(k => !seen.has(k))
}
```

- [ ] **Step 4: Run**

Run: `node --test tests/unit/master-roadmap-edit.test.mjs`
Expected: PASS. (If the `validateEdit` duplicate message differs, copy the parser's exact message `Duplicate task id M3.1.` from `parser.mjs:447`.)

- [ ] **Step 5: Commit**

```bash
git add src/features/master/roadmap-edit.mjs tests/unit/master-roadmap-edit.test.mjs
git commit -m "master: pure roadmap edits (add, drop, restore), diff and validation"
```

The architecture test requires every folder under `src/features/` to be registered. So in this task also create `src/features/master/index.mjs` containing only `export const id = 'master'`, and register it in `src/features/index.mjs` (import after `integration`, entry `master,` after `integration,`). Later tasks add the other exports to this file. Run `node --test tests/unit/architecture.test.mjs` before committing and add both files to the commit.

### Task 6: Master storage and proposal store

**Files:**
- Create: `src/features/master/schema.mjs`, `src/features/master/proposals.mjs`
- Modify: `src/domain.mjs` (two tables), `src/core/store.mjs` (`fromDomain`: two tables), `index.mjs` (memory fallback + service options)
- Test: `tests/unit/master-proposals.test.mjs`

**Interfaces:**
- Produces:

```js
// schema.mjs
export const PROPOSAL_KINDS // ['milestone-add','milestone-drop','milestone-restore','agent-upsert','agent-remove','model-map']
export const PROPOSAL_STATES // ['pending','applied','rejected','stale']
export function masterSessionSchema(z)
export function masterProposalSchema(z)
// proposals.mjs
export function createProposalStore({ table, now, createId }) → {
  create({ projectId, sessionId, kind, payload, summary, diff, baseCommit, fileHash, afterHash, warnings }) → Proposal
  get(projectId, id) → Proposal  // throws unknown-proposal
  list(projectId, { status? }) → Proposal[] newest first
  close(projectId, id, { status, reason?, commit? }) → Proposal  // pending → applied|rejected|stale, else proposal-closed
  staleAllOf(projectId, sessionId, reason) → number
}
```

Row `Proposal`: `{ id, projectId, sessionId, kind, payload (JSON string), summary, diff, baseCommit: string|null, fileHash: string|null, afterHash: string|null, warnings: string[], status, reason: string|null, commit: string|null, createdAt, closedAt: number|null }`. Row `MasterSession`: `{ projectId, sessionId: string|null, previous: string[], model: { kind: 'default' } | { kind: 'route', provider, model, reasoningEffort? }, sessionModel: same|null, updatedAt }`. Key for both tables: proposals `id`, sessions `projectId`.

- [ ] **Step 1: Write the failing test** `tests/unit/master-proposals.test.mjs`:

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryTable } from '../../src/core/store.mjs'
import { createProposalStore } from '../../src/features/master/proposals.mjs'
import { masterProposalSchema, masterSessionSchema } from '../../src/features/master/schema.mjs'

const z = (await import('zod')).z
let n = 0
const fixture = () => createProposalStore({ table: memoryTable(), now: () => 1000, createId: () => `00000000-0000-4000-8000-00000000000${n++}` })
const input = { projectId: 'p', sessionId: 's1', kind: 'milestone-drop', payload: { milestoneId: 'M2', reason: 'x', date: '2026-12-01' },
  summary: 'Drop M2', diff: '--- a\n', baseCommit: 'abc', fileHash: 'h1', afterHash: 'h2', warnings: [] }

test('create → pending; close once; a second close is proposal-closed', async () => {
  const store = fixture()
  const p = await store.create(input)
  assert.equal(p.status, 'pending')
  assert.deepEqual(JSON.parse(p.payload), input.payload)
  const done = await store.close('p', p.id, { status: 'applied', commit: 'def' })
  assert.deepEqual([done.status, done.commit, done.closedAt], ['applied', 'def', 1000])
  await assert.rejects(store.close('p', p.id, { status: 'rejected' }), { code: 'proposal-closed' })
})

test('get checks the project; unknown ids are unknown-proposal', async () => {
  const store = fixture()
  const p = await store.create(input)
  assert.throws(() => store.get('other', p.id), { code: 'unknown-proposal' })
  assert.throws(() => store.get('p', 'nope'), { code: 'unknown-proposal' })
})

test('staleAllOf closes only pending proposals of that session', async () => {
  const store = fixture()
  const a = await store.create(input)
  const b = await store.create({ ...input, sessionId: 's2' })
  assert.equal(await store.staleAllOf('p', 's1', 'New conversation'), 1)
  assert.equal(store.get('p', a.id).status, 'stale')
  assert.equal(store.get('p', b.id).status, 'pending')
})

test('schemas accept stored rows unchanged', async () => {
  const store = fixture()
  const p = await store.create(input)
  assert.deepEqual(masterProposalSchema(z).parse(p), p)
  const session = { projectId: 'p', sessionId: 's1', previous: [], model: { kind: 'default' }, sessionModel: null, updatedAt: 1 }
  assert.deepEqual(masterSessionSchema(z).parse(session), session)
})
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/unit/master-proposals.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `schema.mjs`:**

```js
/** Storage rows of the master feature (spec 2026-12-01-master-agent §4, §5). */
export const PROPOSAL_KINDS = Object.freeze(['milestone-add', 'milestone-drop', 'milestone-restore', 'agent-upsert', 'agent-remove', 'model-map'])
export const PROPOSAL_STATES = Object.freeze(['pending', 'applied', 'rejected', 'stale'])

function selection(z) {
  return z.union([
    z.object({ kind: z.literal('default') }),
    z.object({ kind: z.literal('route'), provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() }),
  ])
}

export function masterSessionSchema(z) {
  return z.object({
    projectId: z.string(),
    sessionId: z.string().nullable(),
    previous: z.array(z.string()),
    model: selection(z),
    sessionModel: selection(z).nullable(),
    updatedAt: z.number().int(),
  })
}

export function masterProposalSchema(z) {
  return z.object({
    id: z.string().uuid(),
    projectId: z.string(),
    sessionId: z.string(),
    kind: z.enum(PROPOSAL_KINDS),
    payload: z.string(),
    summary: z.string(),
    diff: z.string(),
    baseCommit: z.string().nullable(),
    fileHash: z.string().nullable(),
    afterHash: z.string().nullable(),
    warnings: z.array(z.string()),
    status: z.enum(PROPOSAL_STATES),
    reason: z.string().nullable(),
    commit: z.string().nullable(),
    createdAt: z.number().int(),
    closedAt: z.number().int().nullable(),
  })
}
```

- [ ] **Step 4: Implement `proposals.mjs`** (errors come from `./errors.mjs`, created here):

`src/features/master/errors.mjs`:

```js
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'not-master': 403,
  'proposal-invalid': 400,
  'proposal-stale': 409,
  'proposal-closed': 409,
  'unknown-proposal': 404,
  'base-busy': 409,
  'session-not-supervisable': 403,
  'master-unavailable': 503,
  'master-session-unavailable': 409,
})
export const errors = fail.codes
```

`src/features/master/proposals.mjs`:

```js
/** Pending Master proposals and their one-way state machine: pending → applied | rejected | stale. */
import { randomUUID } from 'node:crypto'
import { fail } from './errors.mjs'

export function createProposalStore({ table, now = Date.now, createId = randomUUID }) {
  function get(projectId, id) {
    const row = table.get(id)
    if (row === undefined || row.projectId !== projectId) throw fail('unknown-proposal', `unknown proposal ${String(id)}`)
    return row
  }
  return {
    get,
    list(projectId, { status } = {}) {
      const rows = []
      for (const [, row] of table.entries()) if (row.projectId === projectId && (status === undefined || row.status === status)) rows.push(row)
      return rows.sort((a, b) => b.createdAt - a.createdAt)
    },
    async create({ projectId, sessionId, kind, payload, summary, diff, baseCommit = null, fileHash = null, afterHash = null, warnings = [] }) {
      const row = {
        id: createId(), projectId, sessionId, kind, payload: JSON.stringify(payload), summary, diff,
        baseCommit, fileHash, afterHash, warnings: [...warnings], status: 'pending', reason: null, commit: null,
        createdAt: now(), closedAt: null,
      }
      await table.put(row.id, row)
      return row
    },
    async close(projectId, id, { status, reason = null, commit = null }) {
      const row = get(projectId, id)
      if (row.status !== 'pending') throw fail('proposal-closed', `proposal ${id} is already ${row.status}`)
      const next = { ...row, status, reason, commit, closedAt: now() }
      await table.put(id, next)
      return next
    },
    async staleAllOf(projectId, sessionId, reason) {
      let count = 0
      for (const [id, row] of [...table.entries()]) {
        if (row.projectId !== projectId || row.sessionId !== sessionId || row.status !== 'pending') continue
        await table.put(id, { ...row, status: 'stale', reason, closedAt: now() })
        count += 1
      }
      return count
    },
  }
}
```

- [ ] **Step 5: Wire storage.**
  - `src/domain.mjs`: `import { masterProposalSchema, masterSessionSchema } from './features/master/schema.mjs'`; in the active domain `tables` add:

```js
      // M10: Master sessions and proposals (new tables; existing rows unchanged).
      master_sessions: storageDomain.domainTable(masterSessionSchema(z)),
      master_proposals: storageDomain.domainTable(masterProposalSchema(z)),
```

  - `src/core/store.mjs` `fromDomain` result (next to `qaReports: domain.table('qa_reports')`): `masterSessions: domain.table('master_sessions'), masterProposals: domain.table('master_proposals'),`.
  - `index.mjs` `openTable` memory branch: `masterSessions: memoryTable(), masterProposals: memoryTable(),`; `createRoadmapService({...})`: `masterSessions: store.masterSessions, masterProposals: store.masterProposals,`.
  - `src/domain.mjs` imports from a feature: confirm `tests/unit/architecture.test.mjs` allows composition roots to import features (domain.mjs already imports qa-reports, so yes).

- [ ] **Step 6: Run**

Run: `npm run check && node --test tests/unit/master-proposals.test.mjs tests/unit/domain-schema.test.mjs`
Expected: PASS. If `domain-schema.test.mjs` pins the table list, add the two new names there.

- [ ] **Step 7: Commit**

```bash
git add src/features/master src/domain.mjs src/core/store.mjs index.mjs tests/unit/master-proposals.test.mjs tests/unit/domain-schema.test.mjs
git commit -m "master: proposal store, session and proposal tables"
```

### Task 7: Master session, read tools and the gate

**Files:**
- Create: `src/features/master/{index,session,read,prompt,service,tools,routes}.mjs`
- Modify: `src/features/index.mjs` (register `master` between `integration` and `milestoneFeedback`), `src/core/lifecycle.mjs` (port: `cancel`, `selectModel`, `exists`), `index.mjs` (`masterPorts`)
- Test: `tests/unit/master-session.test.mjs`, `tests/unit/master-read.test.mjs`

**Interfaces:**
- Consumes: Kernel (`requireRecord`, `readRoadmap`, `viewOf`, `projectForCwd`, `serialize`, `republishShown`, `refresh`, `now`, `config`); deps from `createRoadmapService` options: `masterSessions`, `masterProposals`, `masterPorts`.
- `masterPorts` (late-bound by `index.mjs`; every field may be missing → `master-unavailable`):

```js
{
  sessions: { available(), create(root) → sessionId, deliver(id, text) → {ok,code?}, isArchived(id), exists(id) → Promise<boolean>,
              selectModel(id, route) → Promise<void>, cancel(id) → Promise<void> },
  agents: { list(projectId), models(projectId), create, update, remove, setModel },  // createAgentService
  modelsPort: { defaultSelection(), check(route) → Promise<string|null> },          // createModelsPort(ctx)
  activityOf: (rootSessionId) → { sessionId, name, provider?, model?, effort?, preset?, state, children }[] | node,
}
```

- Produces service methods (added through `extendService`; names unique):

```js
masterInfo(projectId) → { sessionId: string|null, previous: string[], state: 'none'|'ready'|'unavailable', reason: string|null,
                          model: Selection, modelPending: boolean, proposals: Proposal[] }
masterOpen(projectId) → masterInfo   // creates only when none is stored
masterNewConversation(projectId) → masterInfo
masterSetModel(projectId, selection) → masterInfo
masterGate(caller) → { projectId }   // throws not-master
masterStatusText(caller) / masterActivityText(caller) / masterAgentsText(caller) → string
```

- [ ] **Step 1: Extend the sessions port.** In `src/core/lifecycle.mjs` `createSessionsPort` return object, add:

```js
    /** Live or cold: true unless sessionQuery reports it missing. */
    async exists(id) {
      if (ctx.get?.('sessions')?.get?.(id) !== undefined) return true
      try {
        await ctx.get?.('sessionQuery')?.inspectSession?.(id, async () => undefined)
        return true
      } catch (error) {
        return error?.code !== 'SESSION_QUERY_SESSION_NOT_FOUND'
      }
    },
    /** Pin a model on one session only (agent.model.select does not save the DSH default). */
    async selectModel(sessionId, route) {
      const found = await controller().resolveAgent(sessionId)
      if (found === undefined || 'error' in found) throw new Error(`cannot resolve session ${sessionId}`)
      await found.agent.model.select(route)
    },
    /** Stop the session's running turn; its inbox is kept. */
    async cancel(sessionId) {
      await controller().cancel({ sessionId })
    },
```

Check `cwdOfSession` in `index.mjs:192-205` for the exact `inspectSession` call shape and copy it into `exists`.

- [ ] **Step 2: Write the failing tests** `tests/unit/master-session.test.mjs` with an in-memory fake of every port, building the feature service through its factory (not the kernel):

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { memoryTable } from '../../src/core/store.mjs'
import { createMaster } from '../../src/features/master/service.mjs'

function fixture({ exists = true } = {}) {
  const created = []
  const delivered = []
  const selected = []
  const sessions = {
    available: () => true,
    create: async (root) => { const id = `s${created.length + 1}`; created.push({ id, root }); return id },
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => exists,
    selectModel: async (id, route) => { selected.push({ id, route }) },
    cancel: async () => {},
  }
  const modelsPort = { defaultSelection: () => ({ provider: 'p', model: 'default' }), check: async () => null }
  const master = createMaster({
    sessionsTable: memoryTable(), proposalsTable: memoryTable(), now: () => 5,
    ports: { sessions, modelsPort, agents: { list: async () => [], models: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [] }] }) }, activityOf: () => null },
    port: { rootOf: () => '/repo', projectForCwd: async () => 'p1', readView: async () => ({ milestones: [] }), serialize: (_p, fn) => fn(), republish: () => {} },
  })
  return { master, created, delivered, selected }
}

test('open creates one session at the project root, sends the rules, and reuses it', async () => {
  const f = fixture()
  const first = await f.master.open('p1')
  assert.deepEqual([first.sessionId, first.state], ['s1', 'ready'])
  assert.deepEqual(f.created, [{ id: 's1', root: '/repo' }])
  assert.match(f.delivered[0].text, /\[Roadmap master\]/)
  const again = await f.master.open('p1')
  assert.equal(again.sessionId, 's1')
  assert.equal(f.created.length, 1)
})

test('an unavailable stored session is reported, never replaced silently', async () => {
  const f = fixture()
  await f.master.open('p1')
  f.master.__ports.sessions.exists = async () => false
  const info = await f.master.open('p1')
  assert.deepEqual([info.sessionId, info.state], ['s1', 'unavailable'])
  assert.equal(f.created.length, 1)
})

test('new conversation replaces the session, keeps the old one in previous, and stales its proposals', async () => {
  const f = fixture()
  await f.master.open('p1')
  await f.master.proposals.create({ projectId: 'p1', sessionId: 's1', kind: 'milestone-drop', payload: {}, summary: 's', diff: '' })
  const info = await f.master.newConversation('p1')
  assert.deepEqual([info.sessionId, info.previous], ['s2', ['s1']])
  assert.equal(f.master.proposals.list('p1')[0].status, 'stale')
})

test('the master model is pinned on new sessions only and pending until New conversation', async () => {
  const f = fixture()
  await f.master.open('p1')
  const info = await f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'big' })
  assert.equal(info.modelPending, true)
  await f.master.newConversation('p1')
  assert.deepEqual(f.selected, [{ id: 's2', route: { provider: 'p', model: 'big' } }])
  assert.equal((await f.master.info('p1')).modelPending, false)
  await assert.rejects(f.master.setModel('p1', { kind: 'route', provider: 'p', model: 'nope' }), { code: 'master-model-unavailable' })
})

test('the gate admits only the registered Master session of the caller project', async () => {
  const f = fixture()
  await f.master.open('p1')
  assert.deepEqual(await f.master.gate({ sessionId: 's1', cwd: '/repo' }), { projectId: 'p1', sessionId: 's1' })
  await assert.rejects(f.master.gate({ sessionId: 'other', cwd: '/repo' }), { code: 'not-master' })
})
```

Expose `__ports` on the returned object (the live `ports` reference) for tests. The master feature uses its own code `'master-model-unavailable': 409` (`model-unavailable` belongs to the `agents` feature).

`tests/unit/master-read.test.mjs`: build `readView` returning one milestone (`M1`, progress 1/2, tasks `M1.1 done`, `M1.2 blocked` with `blockerReason: 'waiting'`, `needsHumanInput: true`, claim `{ sessionId: 'w1' }`) and one dropped milestone; activity returning `{ sessionId: 'w1', name: 'main', model: 'big', state: 'working', children: [{ sessionId: 'c1', name: 'reviewer', model: 'small', state: 'idle', children: [] }] }`; agents list with one ready and one invalid. Assert:

```js
assert.match(await master.statusText('p1'), /M1 .* 1\/2 done/)
assert.match(await master.statusText('p1'), /M1\.2 .*blocked.*needs your input.*waiting/)
assert.match(await master.statusText('p1'), /Dropped: M2 .*2026-12-01.*scope/)
assert.match(await master.activityText('p1'), /M1\.2 w1 main big working\n  c1 reviewer small idle/)
assert.match(await master.agentsText('p1'), /reviewer .* ready/)
assert.match(await master.agentsText('p1'), /bad .* invalid/)
```

- [ ] **Step 3: Run to verify failure**

Run: `node --test tests/unit/master-session.test.mjs tests/unit/master-read.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 4: Implement.** Write these files (each well under 600 lines):

`src/features/master/prompt.mjs`:

```js
/** The rules a new Master session receives as its first message (spec §5). */
export function masterKickoff({ repoName }) {
  return [
    `[Roadmap master] You are the Master agent for the roadmap board of ${repoName}.`,
    'Answer from board data: call master_board_status, master_activity and master_list_agents; never guess status.',
    'You never change files, git or the board directly. To change the roadmap, agents or models, call a master_propose_* tool; the human confirms or rejects the proposal card on the board, and you receive the result.',
    'A new milestone is a whole draft: title, goal, and tasks with Done when and Depends (existing ids, or +N for the N-th task of the same draft).',
    'Use master_message_session or master_stop_session only when the human asks for it in this conversation.',
    'Reply in the language the human writes in.',
  ].join('\n')
}
```

`src/features/master/session.mjs` — `createSessionManager({ table, proposals, ports, port, now })` returning `{ info, open, newConversation, setModel, gate }`:

```js
import { fail } from './errors.mjs'
import { masterKickoff } from './prompt.mjs'

const DEFAULT = Object.freeze({ kind: 'default' })
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function createSessionManager({ table, proposals, ports, port, now }) {
  const sessions = () => {
    const s = ports.sessions
    if (s === undefined || s.available?.() !== true) throw fail('master-unavailable', 'DSH sessions are not available on this Host yet; retry.')
    return s
  }
  const row = projectId => table.get(projectId) ?? { projectId, sessionId: null, previous: [], model: DEFAULT, sessionModel: null, updatedAt: 0 }
  const routeOf = selection => (selection.kind === 'route'
    ? { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) }
    : null)

  async function info(projectId) {
    const current = row(projectId)
    let state = 'none'
    let reason = null
    if (current.sessionId !== null) {
      const s = ports.sessions
      if (s === undefined) [state, reason] = ['unavailable', 'DSH sessions are not available on this Host yet.']
      else if (s.isArchived(current.sessionId)) [state, reason] = ['unavailable', 'The Master session is archived.']
      else if (!(await s.exists(current.sessionId))) [state, reason] = ['unavailable', 'The Master session no longer exists.']
      else state = 'ready'
    }
    return {
      sessionId: current.sessionId, previous: [...current.previous], state, reason, model: current.model,
      modelPending: current.sessionId !== null && !same(current.model, current.sessionModel ?? DEFAULT),
      proposals: proposals.list(projectId),
    }
  }

  async function create(projectId, current) {
    const s = sessions()
    const root = port.rootOf(projectId)
    if (root === null) throw fail('master-unavailable', 'The project has no main working tree.')
    const sessionId = await s.create(root)
    const route = routeOf(current.model)
    if (route !== null) await s.selectModel(sessionId, route)
    const view = await port.readView(projectId)
    await s.deliver(sessionId, masterKickoff({ repoName: view?.project?.repoName ?? projectId }))
    const previous = current.sessionId === null ? current.previous : [...current.previous, current.sessionId]
    await table.put(projectId, { ...current, sessionId, previous, sessionModel: current.model, updatedAt: now() })
    return sessionId
  }

  return {
    info,
    open: projectId => port.serialize(projectId, async () => {
      const current = row(projectId)
      if (current.sessionId === null) await create(projectId, current)
      return info(projectId)
    }),
    newConversation: projectId => port.serialize(projectId, async () => {
      const current = row(projectId)
      if (current.sessionId !== null) await proposals.staleAllOf(projectId, current.sessionId, 'A new Master conversation started.')
      await create(projectId, current)
      port.republish(projectId)
      return info(projectId)
    }),
    setModel: (projectId, selection) => port.serialize(projectId, async () => {
      const model = await validSelection(projectId, selection)
      await table.put(projectId, { ...row(projectId), model, updatedAt: now() })
      return info(projectId)
    }),
    async gate(caller) {
      const projectId = await port.projectForCwd(caller?.cwd)
      const current = projectId === null || projectId === undefined ? null : table.get(projectId)
      if (current?.sessionId === undefined || current.sessionId === null || current.sessionId !== caller?.sessionId) {
        throw fail('not-master', 'Only the Master session of this project can use master_* tools. Open the Master chat on the board.')
      }
      return { projectId, sessionId: caller.sessionId }
    },
  }

  async function validSelection(projectId, selection) {
    if (selection?.kind === 'default') return DEFAULT
    if (selection?.kind !== 'route' || typeof selection.provider !== 'string' || typeof selection.model !== 'string') {
      throw fail('master-model-unavailable', 'A model selection is { kind: "default" } or { kind: "route", provider, model, reasoningEffort? }.')
    }
    const catalog = await ports.agents?.models?.(projectId)
    const listed = catalog?.choices?.some(choice => choice.provider === selection.provider && choice.model === selection.model) === true
    const refused = listed ? await ports.modelsPort?.check?.(routeOf(selection)) : 'not in the live catalog'
    if (refused) throw fail('master-model-unavailable', `${selection.provider}/${selection.model} is unavailable: ${refused}`)
    return { kind: 'route', provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) }
  }
}
```

Add `'master-model-unavailable': 409` to `src/features/master/errors.mjs`.

`src/features/master/read.mjs` — three renderers, pure over `view`, `activityOf`, `agents`:

```js
/** Plain-text answers for the read tools (spec §3). Pure over their inputs. */
const CLAIMED = new Set(['in_progress', 'blocked', 'review'])

export function statusText(view) {
  const out = []
  const live = view.milestones.filter(m => !m.dropped)
  for (const m of live) {
    out.push(`${m.id} ${m.title} — ${m.progress.done}/${m.progress.total} done`)
    for (const t of m.tasks) {
      const flags = [t.status, t.claim ? `session ${t.claim.sessionId}` : null, t.needsHumanInput ? 'needs your input' : null, t.blockerReason ? `blocked: ${t.blockerReason}` : null].filter(Boolean)
      out.push(`  ${t.id} ${t.title} — ${flags.join(', ')}`)
    }
  }
  for (const m of view.milestones.filter(m => m.dropped)) out.push(`Dropped: ${m.id} ${m.title} — ${m.dropped.date}: ${m.dropped.reason}`)
  if (view.errors?.length) out.push(`Roadmap errors: ${view.errors.map(e => `${e.code} ${e.message}`).join('; ')}`)
  return out.join('\n') || 'The roadmap has no milestones.'
}

export function activityText(view, activityOf) {
  const out = []
  const walk = (node, depth, taskId) => {
    if (!node) return
    const head = depth === 0 ? `${taskId} ` : '  '.repeat(depth)
    out.push(`${head}${node.sessionId} ${node.name ?? ''} ${node.model ?? 'default'}${node.effort ? `/${node.effort}` : ''} ${node.state}`.replace(/\s+/g, ' ').trimEnd().replace(/^(\S)/, '$1'))
    for (const child of node.children ?? []) walk(child, depth + 1, taskId)
  }
  for (const m of view.milestones) for (const t of m.tasks) if (CLAIMED.has(t.status) && t.claim) walk(activityOf(t.claim.sessionId), 0, t.id)
  return out.join('\n') || 'No agent is working on a task.'
}

export function agentsText(agents) {
  if (agents.length === 0) return 'No project agents in .agent/agents.'
  return agents.map(a => (a.error
    ? `${a.name} — invalid: ${a.error}`
    : `${a.name} — ${a.description} — ${a.route ? `${a.route.provider}/${a.route.model}` : a.model?.kind === 'default' ? 'DSH default' : 'not assigned'} — ${a.status}`)).join('\n')
}

/** Every session id in the activity trees of the project's claimed tasks. */
export function supervisable(view, activityOf) {
  const ids = new Set()
  const walk = (node) => { if (!node) return; ids.add(node.sessionId); for (const c of node.children ?? []) walk(c) }
  for (const m of view.milestones) for (const t of m.tasks) if (CLAIMED.has(t.status) && t.claim) walk(activityOf(t.claim.sessionId))
  return ids
}
```

Indentation in `activityText`: the depth-0 line is `"<taskId> <sessionId> <name> <model> <state>"` and children are `"  "` × depth followed by the same fields; simplify the `replace` chain to just build `${'  '.repeat(depth)}${[depth === 0 ? taskId : null, node.sessionId, node.name, model, node.state].filter(Boolean).join(' ')}` — use that form (it matches the test regex).

`src/features/master/service.mjs`:

```js
/**
 * Master agent (spec 2026-12-01-master-agent). `createMaster` is the testable
 * core over ports; `extendService` adapts the Kernel and the host's late-bound
 * `masterPorts` (agents, activity, sessions, models).
 */
import * as git from '../../core/git.mjs'
import { createProposalStore } from './proposals.mjs'
import { createSessionManager } from './session.mjs'
import { activityText, agentsText, statusText } from './read.mjs'

export function createMaster({ sessionsTable, proposalsTable, ports, port, now = Date.now, createId }) {
  const proposals = createProposalStore({ table: proposalsTable, now, ...(createId ? { createId } : {}) })
  const sessions = createSessionManager({ table: sessionsTable, proposals, ports, port, now })
  return {
    __ports: ports,
    proposals,
    info: sessions.info,
    open: sessions.open,
    newConversation: sessions.newConversation,
    setModel: sessions.setModel,
    gate: sessions.gate,
    statusText: async projectId => statusText(await port.readView(projectId)),
    activityText: async projectId => activityText(await port.readView(projectId), id => ports.activityOf?.(id) ?? null),
    agentsText: async projectId => agentsText(await (ports.agents?.list?.(projectId) ?? [])),
  }
}

export function extendService(kernel, { masterSessions, masterProposals, masterPorts = {} }) {
  const { requireRecord, readRoadmap, viewOf } = kernel
  const master = createMaster({
    sessionsTable: masterSessions, proposalsTable: masterProposals, ports: masterPorts, now: kernel.now,
    port: {
      rootOf: projectId => git.mainWorktreeRoot(requireRecord(projectId).commonDir),
      projectForCwd: kernel.projectForCwd,
      readView: async (projectId) => { const record = requireRecord(projectId); return viewOf(record, await readRoadmap(record)) },
      serialize: kernel.serialize,
      republish: kernel.republishShown,
    },
  })
  const gated = fn => async (caller) => fn((await master.gate(caller)).projectId)
  return {
    masterInfo: projectId => { requireRecord(projectId); return master.info(projectId) },
    masterOpen: projectId => { requireRecord(projectId); return master.open(projectId) },
    masterNewConversation: projectId => { requireRecord(projectId); return master.newConversation(projectId) },
    masterSetModel: (projectId, selection) => { requireRecord(projectId); return master.setModel(projectId, selection) },
    masterStatusText: gated(master.statusText),
    masterActivityText: gated(master.activityText),
    masterAgentsText: gated(master.agentsText),
  }
}
```

Check `kernel.projectForCwd`'s return for an unknown cwd (null or throw) at `src/core/service.mjs` and keep `gate` consistent (an unknown project is `not-master`).

`src/features/master/tools.mjs`:

```js
/** master_* tools: read now; propose and supervise tools are added in M10.3 / M10.4. */
const read = (name, description, method, label) => ({ name, description, method, label })
const READS = [
  read('master_board_status', 'Master only. Milestones with progress, tasks with status and claimant, questions waiting for the human, blocked tasks and dropped milestones, from the live board.', 'masterStatusText', 'Read board status'),
  read('master_activity', 'Master only. Agents working on claimed tasks and their sub-agents: session id, name, model, working or idle.', 'masterActivityText', 'Read agent activity'),
  read('master_list_agents', 'Master only. Project agents in .agent/agents with purpose, mapped model and readiness; invalid files with their error.', 'masterAgentsText', 'List project agents'),
]

export function tools({ service, run, output }) {
  return READS.map(({ name, description, method, label }) => ({
    name, description, output,
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    presentCall: () => label,
    async execute(_args, exec) {
      return run(exec, caller => service[method](caller), true)
    },
  }))
}
```

`src/features/master/routes.mjs`:

```js
import { required } from '../../core/http.mjs'

export function routes(router, deps) {
  const service = () => deps.service
  router.get('/projects/:projectId/master', async ({ params, send }) => send(200, await service().masterInfo(params.projectId)))
  router.post('/projects/:projectId/master/open', async ({ params, send }) => send(200, await service().masterOpen(params.projectId)))
  router.post('/projects/:projectId/master/new', async ({ params, send }) => send(200, await service().masterNewConversation(params.projectId)))
  router.put('/projects/:projectId/master/model', async ({ params, body, send }) => {
    const input = await body()
    send(200, await service().masterSetModel(params.projectId, input.selection))
  })
}
```

Remove the `required` import if unused. Confirm `deps.service` is the `withActivity`-wrapped service and that it forwards `master*` methods (look at `withActivity` in `src/features/activity/service.mjs:416`); if it only forwards a fixed list, route through `deps.service` anyway only if the methods are present — otherwise this is a blocker to raise, not to work around.

`src/features/master/index.mjs`:

```js
export const id = 'master'
export { routes } from './routes.mjs'
export { tools } from './tools.mjs'
export { extendService } from './service.mjs'
export { errors } from './errors.mjs'
```

`src/features/index.mjs`: already registered in Task 5.

- [ ] **Step 5: Late-bound ports in `index.mjs`.** Before `service = createRoadmapService({`, add `const masterPorts = {}` and pass `masterPorts,` in the options. After `host.agents = agents`: `masterPorts.agents = agents; masterPorts.modelsPort = createModelsPort(ctx)` (reuse the one already passed to `createAgentService` by hoisting it to a `const models = createModelsPort(ctx)`). After the activity tracker: `masterPorts.activityOf = id => activity.activityOf(id)`. Inside the `webServer` `whenAvailable` block after `sessionsPort` is built: `masterPorts.sessions = sessionsPort` and in that scope's dispose path nothing else (the port reads `ctx` lazily). `index.mjs` must stay ≤ 600 lines.

- [ ] **Step 6: Run**

Run: `npm run build && npm run check && node --test tests/unit/master-session.test.mjs tests/unit/master-read.test.mjs tests/unit/architecture.test.mjs tests/unit/tools.test.mjs`
Expected: PASS. If `tools.test.mjs` pins the full tool list, add the three new names.

- [ ] **Step 7: Host test** `tests/host/master-tools.test.mjs`: build the full service like `tests/host/service-git.test.mjs:17-55` (temp git repo with a ROADMAP), pass `masterSessions: memoryTable(), masterProposals: memoryTable(), masterPorts: { sessions: <fake from Step 2 creating 'm1'> }`, call `service.masterOpen(projectId)`, then `createTools({ service, config, cwdOf })` and execute `master_board_status` with `exec = { agent: { session: { header: { id: 'm1' } } } }` and a `cwdOf` returning the repo root → output contains `M1`; with header id `'other'` → output contains `not-master`.

Run: `node --test tests/host/master-tools.test.mjs` → PASS.

- [ ] **Step 8: Commit**

```bash
git add src index.mjs tests
git commit -m "M10.2: Master session per project, master model, read tools gated to the Master session"
```

M10.2 gate: code review → QA (host tests + a live DSH check that opening creates one session and reuse works) → `roadmap_submit`. The pane UI comes in M10.5; QA may drive `POST /projects/:id/master/open` directly.

---

# M10.3 — Roadmap proposals and confirmed commit (branch `task/m10-3-roadmap-proposals`)

### Task 8: Propose, confirm and reject roadmap changes

**Files:**
- Create: `src/features/master/apply.mjs`, `src/features/master/propose.mjs`
- Modify: `src/features/master/service.mjs`, `tools.mjs`, `routes.mjs`
- Test: `tests/host/master-roadmap.test.mjs`

**Interfaces:**
- Consumes: `addMilestone`, `dropMilestone`, `restoreMilestone`, `lineDiff`, `validateEdit` (Task 5); `commitFileToBase` (Task 4); `readBaseFile(commonDir, baseBranch, filePath, opts) → { commit, text }|null` from `src/core/git.mjs`; proposal store (Task 6).
- Produces service methods: `masterProposeRoadmap(caller, { kind, ...payload }) → Proposal`; `masterConfirm(projectId, proposalId) → Proposal`; `masterReject(projectId, proposalId, reason) → Proposal`. Routes: `POST /projects/:projectId/master/proposals/:proposalId/confirm`, `POST .../reject` `{ reason? }`.

- [ ] **Step 1: Write the failing host test** `tests/host/master-roadmap.test.mjs` (real git, full service; copy the repo fixture from `tests/host/service-git.test.mjs:17-55`, ROADMAP with `M1` (task M1.1, claimed by session `w1` via `service.claim`) and `M2`):

```js
test('drop: proposal shows the diff and a warning; nothing changes before Confirm', async () => {
  const p = await service.masterProposeRoadmap(master, { kind: 'milestone-drop', milestoneId: 'M1', reason: 'Out of scope' })
  assert.equal(p.status, 'pending')
  assert.match(p.diff, /\+<!-- roadmap-dropped: \d{4}-\d{2}-\d{2} \| Out of scope -->/)
  assert.match(p.warnings.join('\n'), /M1\.1 .*in_progress.*w1/)
  assert.equal(git(repo, 'rev-parse', 'main'), base)
})

test('Confirm commits exactly the diff, refreshes the view, and tells the Master session', async () => {
  const applied = await service.masterConfirm(projectId, p.id)
  assert.equal(applied.status, 'applied')
  assert.equal(git(repo, 'rev-parse', 'main'), applied.commit)
  assert.equal(git(repo, 'diff', '--name-only', base, applied.commit), 'ROADMAP.md')
  assert.equal((await service.readView(projectId)).milestones[0].dropped.reason, 'Out of scope')
  assert.match(delivered.at(-1).text, /Confirmed.*applied/)
  await assert.rejects(service.masterConfirm(projectId, p.id), { code: 'proposal-closed' })
})

test('a moved base marks the proposal stale and writes nothing', async () => {
  const p2 = await service.masterProposeRoadmap(master, { kind: 'milestone-restore', milestoneId: 'M1' })
  commitOther(repo)                                   // a commit to main touching another file
  const tip = git(repo, 'rev-parse', 'main')
  await assert.rejects(service.masterConfirm(projectId, p2.id), { code: 'proposal-stale' })
  assert.equal(service.masterInfo && (await service.masterInfo(projectId)).proposals.find(x => x.id === p2.id).status, 'stale')
  assert.equal(git(repo, 'rev-parse', 'main'), tip)
})

test('a dirty main tree refuses with base-busy and the proposal stays pending', async () => {
  const p3 = await service.masterProposeRoadmap(master, { kind: 'milestone-restore', milestoneId: 'M1' })
  fs.writeFileSync(path.join(repo, 'other.txt'), 'dirty\n')
  await assert.rejects(service.masterConfirm(projectId, p3.id), { code: 'base-busy' })
  assert.equal((await service.masterInfo(projectId)).proposals.find(x => x.id === p3.id).status, 'pending')
  git(repo, 'checkout', '--', 'other.txt')
})

test('add: invalid drafts never create a card; a valid one commits a new milestone', async () => {
  await assert.rejects(service.masterProposeRoadmap(master, { kind: 'milestone-add', title: 'X', tasks: [] }), { code: 'proposal-invalid' })
  const add = await service.masterProposeRoadmap(master, { kind: 'milestone-add', title: 'New', goal: 'g', tasks: [{ title: 'a', doneWhen: 'b', depends: [] }] })
  const done = await service.masterConfirm(projectId, add.id)
  assert.ok((await service.readView(projectId)).milestones.some(m => m.title === 'New'))
  assert.equal(done.status, 'applied')
})

test('reject records the reason and tells the Master session; a non-Master caller cannot propose', async () => {
  const p4 = await service.masterProposeRoadmap(master, { kind: 'milestone-drop', milestoneId: 'M2', reason: 'x' })
  const rejected = await service.masterReject(projectId, p4.id, 'keep it')
  assert.deepEqual([rejected.status, rejected.reason], ['rejected', 'keep it'])
  assert.match(delivered.at(-1).text, /Rejected.*keep it/)
  await assert.rejects(service.masterProposeRoadmap({ sessionId: 'w1', cwd: repo }, { kind: 'milestone-restore', milestoneId: 'M1' }), { code: 'not-master' })
})

test('proposals survive a service restart on the same tables', async () => { /* create a proposal, build a second service on the same memory tables, masterInfo lists it pending, confirm it */ })
```

Write the restart test fully: keep `masterSessions`/`masterProposals`/`table` in variables, `await service.close()`, build `service2` with the same tables, assert the proposal is listed `pending` and `masterConfirm` applies it.

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/host/master-roadmap.test.mjs`
Expected: FAIL — `service.masterProposeRoadmap is not a function`.

- [ ] **Step 3: Implement `propose.mjs`** (roadmap part):

```js
/** Build proposals: render, validate, and record what Confirm must find unchanged (spec §4). */
import { createHash } from 'node:crypto'
import { fail } from './errors.mjs'
import { addMilestone, dropMilestone, lineDiff, restoreMilestone, validateEdit } from './roadmap-edit.mjs'

export const sha = text => createHash('sha256').update(text, 'utf8').digest('hex')
const CLAIMED = new Set(['in_progress', 'blocked', 'review'])
const today = now => new Date(now()).toISOString().slice(0, 10)

/** Re-run the edit for `payload` on `text`. Deterministic, so Confirm can recompute it. */
export function editRoadmap(text, kind, payload) {
  try {
    if (kind === 'milestone-add') return addMilestone(text, payload).text
    if (kind === 'milestone-drop') return dropMilestone(text, payload.milestoneId, { date: payload.date, reason: payload.reason }).text
    if (kind === 'milestone-restore') return restoreMilestone(text, payload.milestoneId).text
  } catch (error) {
    if (error?.code === 'proposal-invalid') throw fail('proposal-invalid', error.message)
    throw error
  }
  throw fail('proposal-invalid', `unknown roadmap proposal kind ${String(kind)}`)
}

/** @returns {{ kind, payload, summary, diff, baseCommit, fileHash, afterHash, warnings }} */
export function roadmapProposal({ file, view, kind, input, now }) {
  if (file === null) throw fail('proposal-invalid', 'ROADMAP.md is missing on the base branch.')
  const payload = kind === 'milestone-add'
    ? { title: input.title, goal: input.goal ?? '', tasks: input.tasks }
    : kind === 'milestone-drop'
      ? { milestoneId: input.milestoneId, reason: input.reason, date: today(now) }
      : { milestoneId: input.milestoneId }
  const after = editRoadmap(file.text, kind, payload)
  const problems = validateEdit(file.text, after)
  if (problems.length > 0) throw fail('proposal-invalid', `The change would break ROADMAP.md: ${problems.join('; ')}`)
  const warnings = []
  if (kind === 'milestone-drop') {
    const milestone = view.milestones.find(m => m.id === payload.milestoneId)
    for (const task of milestone?.tasks ?? []) {
      if (CLAIMED.has(task.status)) warnings.push(`${task.id} is ${task.status}${task.claim ? ` (session ${task.claim.sessionId})` : ''}; its claim is not released.`)
    }
    const ids = new Set((milestone?.tasks ?? []).map(task => task.id))
    for (const other of view.milestones) for (const task of other.tasks) {
      if (other.id !== payload.milestoneId && task.depends.some(dep => ids.has(dep))) warnings.push(`${task.id} depends on a task of ${payload.milestoneId}.`)
    }
  }
  const summary = kind === 'milestone-add' ? `Add milestone "${payload.title}" with ${payload.tasks.length} task(s)`
    : kind === 'milestone-drop' ? `Drop ${payload.milestoneId}: ${payload.reason}` : `Restore ${payload.milestoneId}`
  return { kind, payload, summary, diff: lineDiff(file.text, after), baseCommit: file.commit, fileHash: sha(file.text), afterHash: sha(after), warnings }
}
```

- [ ] **Step 4: Implement `apply.mjs`** (roadmap part; agent part in Task 9):

```js
/** Confirm and reject (human routes only). */
import { commitFileToBase } from '../../core/git-commit.mjs'
import { readBaseFile } from '../../core/git.mjs'
import { fail } from './errors.mjs'
import { editRoadmap, sha } from './propose.mjs'

const ROADMAP_KINDS = new Set(['milestone-add', 'milestone-drop', 'milestone-restore'])

export function createApplier({ proposals, port, ports, gitOptions, appliers = {} }) {
  const tell = async (proposal, text) => {
    const result = await ports.sessions?.deliver?.(proposal.sessionId, text).catch(() => null)
    return result?.ok === true
  }
  async function stale(projectId, proposal, reason) {
    await proposals.close(projectId, proposal.id, { status: 'stale', reason })
    await tell(proposal, `[Roadmap master] Proposal ${proposal.id} (${proposal.summary}) is stale: ${reason} Redraft it if it is still wanted.`)
    port.republish(projectId)
    throw fail('proposal-stale', reason)
  }

  async function applyRoadmap(projectId, proposal) {
    const record = port.record(projectId)
    const file = await readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, gitOptions)
    if (file === null || file.commit !== proposal.baseCommit || sha(file.text) !== proposal.fileHash) {
      return stale(projectId, proposal, 'ROADMAP.md or the base branch changed since this proposal was drafted.')
    }
    const after = editRoadmap(file.text, proposal.kind, JSON.parse(proposal.payload))
    if (sha(after) !== proposal.afterHash) return stale(projectId, proposal, 'The change no longer renders the same diff.')
    const root = port.rootOf(projectId)
    if (root === null) throw fail('base-busy', 'The project has no main working tree.')
    const result = await commitFileToBase(root, {
      commonDir: record.commonDir, baseBranch: record.baseBranch, filePath: record.roadmapPath, text: after,
      expected: proposal.baseCommit, message: `roadmap: ${proposal.summary}`,
    }, gitOptions)
    if (!result.ok && result.code === 'moved') return stale(projectId, proposal, result.reason)
    if (!result.ok) throw fail('base-busy', result.reason)
    await port.refresh(projectId)
    return { commit: result.commit, warnings: result.warnings }
  }

  return {
    confirm: (projectId, id) => port.serialize(projectId, async () => {
      const proposal = proposals.get(projectId, id)
      if (proposal.status !== 'pending') throw fail('proposal-closed', `proposal ${id} is already ${proposal.status}`)
      const apply = ROADMAP_KINDS.has(proposal.kind) ? applyRoadmap : appliers[proposal.kind]
      if (apply === undefined) throw fail('proposal-invalid', `no applier for ${proposal.kind}`)
      const outcome = await apply(projectId, proposal, { stale: reason => stale(projectId, proposal, reason) })
      const closed = await proposals.close(projectId, id, { status: 'applied', commit: outcome?.commit ?? null, reason: outcome?.warnings?.join(' ') || null })
      await tell(closed, `[Roadmap master] Confirmed: ${closed.summary} — applied${closed.commit ? ` as ${closed.commit.slice(0, 7)}` : ''}.${closed.reason ? ` ${closed.reason}` : ''}`)
      port.republish(projectId)
      return closed
    }),
    reject: (projectId, id, reason) => port.serialize(projectId, async () => {
      const why = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : null
      const closed = await proposals.close(projectId, id, { status: 'rejected', reason: why })
      await tell(closed, `[Roadmap master] Rejected: ${closed.summary}${why ? ` — reason: ${why}` : ''}. Nothing was changed.`)
      port.republish(projectId)
      return closed
    }),
  }
}
```

`kernel.serialize` must not be re-entered: `stale()` is called inside `confirm`'s serialized block and does not call `serialize` itself — keep it that way. Check `readBaseFile`'s argument order at `src/core/git.mjs:90` and `kernel.refresh`'s signature; call `port.refresh(projectId, { force: true })` if the head-check throttle would otherwise hide the new commit.

- [ ] **Step 5: Wire.** In `service.mjs` `createMaster`, add `record`, `refresh` to `port` usage and:

```js
  const applier = createApplier({ proposals, port, ports, gitOptions: { timeoutMs: port.gitTimeoutMs ?? 20_000 }, appliers })
  // ...
  async proposeRoadmap(caller, input) {
    const { projectId, sessionId } = await sessions.gate(caller)
    return port.serialize(projectId, async () => {
      const record = port.record(projectId)
      const file = await readBaseFile(record.commonDir, record.baseBranch, record.roadmapPath, { timeoutMs: port.gitTimeoutMs ?? 20_000 })
      const draft = roadmapProposal({ file, view: await port.readView(projectId), kind: input?.kind, input: input ?? {}, now })
      const created = await proposals.create({ projectId, sessionId, ...draft })
      port.republish(projectId)
      return created
    })
  },
  confirm: applier.confirm,
  reject: applier.reject,
```

(`appliers` is `{}` until Task 9.) In `extendService`'s `port` add `record: requireRecord`, `refresh: (projectId) => kernel.refresh(projectId, { force: true })`, `gitTimeoutMs: kernel.config.gitTimeoutMs`; expose `masterProposeRoadmap: master.proposeRoadmap`, `masterConfirm: (p, id) => { requireRecord(p); return master.confirm(p, id) }`, `masterReject: (p, id, r) => { requireRecord(p); return master.reject(p, id, r) }`.

If `service.mjs` approaches 600 lines, keep `createMaster` here and move `extendService` to `adapter.mjs` (index.mjs exports from there).

Tools (append in `tools.mjs`):

```js
const ROADMAP_PROPOSALS = [
  { name: 'master_propose_milestone_add', kind: 'milestone-add', label: a => `Propose milestone "${String(a?.title ?? '')}"`,
    description: 'Master only. Draft a whole new milestone for the human to confirm on the board. Tasks get ids M<next>.1..n; depends are existing task ids or "+N" for the N-th task of this draft. Nothing changes until the human clicks Confirm.',
    parameters: { type: 'object', additionalProperties: false, required: ['title', 'tasks'], properties: {
      title: { type: 'string' }, goal: { type: 'string' },
      tasks: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object', additionalProperties: false, required: ['title', 'done_when'], properties: {
        title: { type: 'string' }, description: { type: 'string' }, done_when: { type: 'string' }, depends: { type: 'array', items: { type: 'string' } } } } } } },
    input: a => ({ title: a?.title, goal: a?.goal, tasks: (a?.tasks ?? []).map(t => ({ title: t?.title, description: t?.description, doneWhen: t?.done_when, depends: t?.depends ?? [] })) }) },
  { name: 'master_propose_milestone_drop', kind: 'milestone-drop', label: a => `Propose dropping ${String(a?.milestone_id ?? '')}`,
    description: 'Master only. Propose archiving a milestone with a reason. Its todo tasks become unclaimable; claimed work keeps running. Nothing changes until the human clicks Confirm.',
    parameters: { type: 'object', additionalProperties: false, required: ['milestone_id', 'reason'], properties: { milestone_id: { type: 'string' }, reason: { type: 'string' } } },
    input: a => ({ milestoneId: a?.milestone_id, reason: a?.reason }) },
  { name: 'master_propose_milestone_restore', kind: 'milestone-restore', label: a => `Propose restoring ${String(a?.milestone_id ?? '')}`,
    description: 'Master only. Propose restoring a dropped milestone. Nothing changes until the human clicks Confirm.',
    parameters: { type: 'object', additionalProperties: false, required: ['milestone_id'], properties: { milestone_id: { type: 'string' } } },
    input: a => ({ milestoneId: a?.milestone_id }) },
]
const renderProposal = p => [`Proposal ${p.id} (${p.status}): ${p.summary}`, ...p.warnings.map(w => `Warning: ${w}`), p.diff, 'The human sees a card with Confirm / Reject on the board; you will receive the result.'].join('\n')
```

and in `tools()` return `[...readTools, ...ROADMAP_PROPOSALS.map(def => ({ name: def.name, description: def.description, parameters: def.parameters, output, presentCall: def.label, async execute(args, exec) { return run(exec, async caller => renderProposal(await service.masterProposeRoadmap(caller, { kind: def.kind, ...def.input(args) })), true) } }))]`.

Routes (append):

```js
  router.post('/projects/:projectId/master/proposals/:proposalId/confirm', async ({ params, send }) => {
    send(200, { proposal: await service().masterConfirm(params.projectId, params.proposalId) })
  })
  router.post('/projects/:projectId/master/proposals/:proposalId/reject', async ({ params, body, send }) => {
    const input = await body()
    send(200, { proposal: await service().masterReject(params.projectId, params.proposalId, input.reason) })
  })
```

- [ ] **Step 6: Run**

Run: `npm run build && npm run check && npm test`
Expected: PASS, including `tests/host/master-roadmap.test.mjs`.

- [ ] **Step 7: Commit**

```bash
git add src tests
git commit -m "M10.3: roadmap proposals (add, drop, restore) applied by Confirm as a pinned commit"
```

M10.3 gate: review → QA (real-git evidence: commit ids, stale/dirty/merge refusals, restart) → `roadmap_submit`.

---

# M10.4 — Agent and model proposals and supervision (branch `task/m10-4-agent-proposals-and-supervision`)

### Task 9: Agent/model proposals and supervise tools

**Files:**
- Create: `src/features/master/supervise.mjs`, `src/features/master/agent-proposals.mjs`
- Modify: `src/features/master/service.mjs` (or `adapter.mjs`), `tools.mjs`
- Test: `tests/unit/master-agents.test.mjs`, `tests/unit/master-supervise.test.mjs`

**Interfaces:**
- Consumes: `ports.agents` (`list`, `models`, `create(projectId,{name,description,body})`, `update(projectId,name,{description,body,hash})`, `remove(projectId,name,{hash})`, `setModel(projectId,name,{selection})`); `ports.sessions.deliver/cancel`; `supervisable(view, activityOf)` (Task 7).
- Produces service methods: `masterProposeAgent(caller, { kind, ... }) → Proposal`; `masterMessage(caller, { sessionId, text }) → string`; `masterStop(caller, { sessionId }) → string`. Appliers for `agent-upsert`, `agent-remove`, `model-map` registered in `createApplier({ appliers })`.

- [ ] **Step 1: Write the failing tests.** `tests/unit/master-agents.test.mjs` with a fake `agents` port backed by a `Map` of `{ name, description, body, hash }` (hash = `sha` of `description+body`), using `createMaster` from Task 7 (open the master first so `gate` passes):

```js
test('upsert proposes create (hash null) or update (current hash) with a readable diff', async () => {
  const create = await master.proposeAgent(caller, { kind: 'agent-upsert', name: 'qa', description: 'QA', body: 'Verify.' })
  assert.equal(JSON.parse(create.payload).hash, null)
  assert.match(create.diff, /\+name: qa/)
  const update = await master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R2', body: 'New.' })
  assert.equal(JSON.parse(update.payload).hash, agentsMap.get('reviewer').hash)
  assert.match(update.diff, /-description: R\n\+description: R2/)
})

test('Confirm applies through the agents service; an outside edit makes it stale', async () => {
  const p = await master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R2', body: 'New.' })
  agentsMap.get('reviewer').hash = 'changed-outside'
  await assert.rejects(master.confirm('p1', p.id), { code: 'proposal-stale' })
  const q = await master.proposeAgent(caller, { kind: 'agent-upsert', name: 'reviewer', description: 'R3', body: 'x' })
  assert.equal((await master.confirm('p1', q.id)).status, 'applied')
  assert.equal(agentsMap.get('reviewer').description, 'R3')
})

test('remove and model-map apply only after Confirm; master maps through setModel of the master feature', async () => {
  const rm = await master.proposeAgent(caller, { kind: 'agent-remove', name: 'reviewer' })
  assert.ok(agentsMap.has('reviewer'))
  await master.confirm('p1', rm.id)
  assert.ok(!agentsMap.has('reviewer'))
  const map = await master.proposeAgent(caller, { kind: 'model-map', agent: 'master', selection: { kind: 'route', provider: 'p', model: 'big' } })
  await master.confirm('p1', map.id)
  assert.equal((await master.info('p1')).model.model, 'big')
  await assert.rejects(master.proposeAgent(caller, { kind: 'model-map', agent: 'qa', selection: { kind: 'route', provider: 'p', model: 'nope' } }), { code: 'proposal-invalid' })
})
```

The fake `agents.update` throws `Object.assign(new Error('conflict'), { code: 'agent-conflict' })` on a hash mismatch, as the real service does.

`tests/unit/master-supervise.test.mjs`:

```js
test('message and stop reach only sessions in the project activity tree', async () => {
  // readView: one in_progress task claimed by w1; activityOf('w1') → { sessionId: 'w1', children: [{ sessionId: 'c1', children: [] }] }
  assert.match(await master.message(caller, { sessionId: 'c1', text: 'status?' }), /Delivered/)
  assert.deepEqual(delivered.at(-1), { id: 'c1', text: '[Roadmap master] status?' })
  assert.match(await master.stop(caller, { sessionId: 'w1' }), /Stopped/)
  assert.deepEqual(cancelled, ['w1'])
  await assert.rejects(master.message(caller, { sessionId: 'stranger', text: 'x' }), { code: 'session-not-supervisable' })
  await assert.rejects(master.stop(caller, { sessionId: 'm1' }), { code: 'session-not-supervisable' })   // the Master itself
})
```

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/unit/master-agents.test.mjs tests/unit/master-supervise.test.mjs`
Expected: FAIL — `master.proposeAgent is not a function`.

- [ ] **Step 3: Implement `agent-proposals.mjs`:**

```js
/** Agent file and model mapping proposals; applied through the agents service (M7.1 / M7.2) on Confirm. */
import { fail } from './errors.mjs'
import { lineDiff } from './roadmap-edit.mjs'

const fileText = a => (a === null ? '' : `---\nname: ${a.name}\ndescription: ${a.description}\n---\n${a.body}\n`)

export async function agentProposal({ agents, projectId, input, validSelection }) {
  const list = await agents.list(projectId)
  const current = list.find(a => a.name === input?.name || a.name === input?.agent) ?? null
  if (input?.kind === 'agent-upsert') {
    if (typeof input.name !== 'string' || typeof input.description !== 'string' || typeof input.body !== 'string') throw fail('proposal-invalid', 'agent-upsert needs name, description and body.')
    const next = { name: input.name, description: input.description, body: input.body }
    return { kind: 'agent-upsert', payload: { ...next, hash: current?.hash ?? null }, summary: `${current ? 'Edit' : 'Create'} agent ${input.name}`,
      diff: lineDiff(fileText(current), fileText(next), `.agent/agents/${input.name}.md`), warnings: current?.error ? [`The current file is invalid: ${current.error}`] : [] }
  }
  if (input?.kind === 'agent-remove') {
    if (current === null) throw fail('proposal-invalid', `Unknown agent ${String(input.name)}.`)
    return { kind: 'agent-remove', payload: { name: current.name, hash: current.hash }, summary: `Remove agent ${current.name}`,
      diff: lineDiff(fileText(current), '', `.agent/agents/${current.name}.md`), warnings: [] }
  }
  if (input?.kind === 'model-map') {
    if (input.agent !== 'master' && current === null) throw fail('proposal-invalid', `Unknown agent ${String(input.agent)}.`)
    let selection
    try { selection = input.selection === null ? null : await validSelection(projectId, input.selection) } catch (error) { throw fail('proposal-invalid', error.message) }
    const label = selection === null ? 'not assigned' : selection.kind === 'default' ? 'DSH default' : `${selection.provider}/${selection.model}${selection.reasoningEffort ? ` (${selection.reasoningEffort})` : ''}`
    return { kind: 'model-map', payload: { agent: input.agent, selection }, summary: `Map ${input.agent} to ${label}`, diff: '', warnings: input.agent === 'master' ? ['Applies to the next New conversation.'] : [] }
  }
  throw fail('proposal-invalid', `unknown agent proposal kind ${String(input?.kind)}`)
}

/** Appliers keyed by kind for createApplier. */
export function agentAppliers({ agents, setMasterModel }) {
  const conflict = async (fn, stale) => {
    try { await fn() } catch (error) {
      if (error?.code === 'agent-conflict' || error?.code === 'agent-not-found') return stale('The agent file changed since this proposal was drafted.')
      throw error
    }
    return {}
  }
  return {
    'agent-upsert': (projectId, p, { stale }) => {
      const { name, description, body, hash } = JSON.parse(p.payload)
      return conflict(() => (hash === null ? agents.create(projectId, { name, description, body }) : agents.update(projectId, name, { description, body, hash })), stale)
    },
    'agent-remove': (projectId, p, { stale }) => {
      const { name, hash } = JSON.parse(p.payload)
      return conflict(() => agents.remove(projectId, name, { hash }), stale)
    },
    'model-map': async (projectId, p) => {
      const { agent, selection } = JSON.parse(p.payload)
      if (agent === 'master') await setMasterModel(projectId, selection ?? { kind: 'default' })
      else await agents.setModel(projectId, agent, { selection })
      return {}
    },
  }
}
```

`setMasterModel` must not call `port.serialize` (confirm already holds the project chain): split `sessions.setModel` into an unserialized `writeModel(projectId, selection)` plus the serialized public wrapper, and pass `writeModel`. Expose `validSelection` from `createSessionManager` too.

- [ ] **Step 4: Implement `supervise.mjs`:**

```js
/** Message or stop a session working on this project's tasks — only on the human's request (spec §3). */
import { fail } from './errors.mjs'
import { supervisable } from './read.mjs'

export function createSupervisor({ port, ports }) {
  async function target(projectId, sessionId) {
    const ids = supervisable(await port.readView(projectId), id => ports.activityOf?.(id) ?? null)
    if (typeof sessionId !== 'string' || !ids.has(sessionId)) throw fail('session-not-supervisable', `Session ${String(sessionId)} is not working on a task of this project.`)
    return sessionId
  }
  return {
    async message(projectId, { sessionId, text }) {
      if (typeof text !== 'string' || text.trim() === '') throw fail('proposal-invalid', 'text must be nonblank.')
      const id = await target(projectId, sessionId)
      const result = await ports.sessions?.deliver?.(id, `[Roadmap master] ${text.trim()}`)
      return result?.ok === true ? `Delivered to ${id}.` : `Not delivered to ${id}: ${String(result?.code ?? 'unavailable')}.`
    },
    async stop(projectId, { sessionId }) {
      const id = await target(projectId, sessionId)
      if (typeof ports.sessions?.cancel !== 'function') throw fail('master-unavailable', 'Stopping sessions is not available on this Host.')
      await ports.sessions.cancel(id)
      return `Stopped the running turn of ${id}; its queued messages are kept.`
    },
  }
}
```

- [ ] **Step 5: Wire** in `createMaster`: `const supervisor = createSupervisor({ port, ports })`; `appliers: agentAppliers({ agents: lazyAgents, setMasterModel: sessions.writeModel })` where `lazyAgents` forwards to `ports.agents` at call time (throw `master-unavailable` if missing); methods:

```js
  async proposeAgent(caller, input) {
    const { projectId, sessionId } = await sessions.gate(caller)
    const agents = ports.agents
    if (agents === undefined) throw fail('master-unavailable', 'Project agents are not available on this Host.')
    const draft = await agentProposal({ agents, projectId, input, validSelection: sessions.validSelection })
    const created = await proposals.create({ projectId, sessionId, ...draft })
    port.republish(projectId)
    return created
  },
  message: async (caller, input) => supervisor.message((await sessions.gate(caller)).projectId, input ?? {}),
  stop: async (caller, input) => supervisor.stop((await sessions.gate(caller)).projectId, input ?? {}),
```

`extendService`: `masterProposeAgent`, `masterMessage`, `masterStop`.

Tools (append): `master_propose_agent_upsert` (`name`, `description`, `body`), `master_propose_agent_remove` (`name`), `master_propose_model_map` (`agent`, `selection`: `{ kind: 'default' }` | `{ kind: 'route', provider, model, reasoning_effort? }` | `null` to clear — map `reasoning_effort` to `reasoningEffort`), `master_message_session` (`session_id`, `text`; description: "Only when the human asked in this conversation."), `master_stop_session` (`session_id`; same rule). Each `execute` uses `run(exec, caller => …, true)` and renders proposals with `renderProposal`.

- [ ] **Step 6: Run**

Run: `npm run build && npm run check && npm test`
Expected: PASS.

- [ ] **Step 7: Host check** `tests/host/master-agents.test.mjs`: real `createAgentService` over a temp repo with `.agent/agents/reviewer.md` (copy setup from the existing agents host test, `ls tests/host | grep agent`), propose an edit, assert the file is unchanged, Confirm, assert the file content changed and `agents.list` shows the new description. Run it → PASS.

- [ ] **Step 8: Commit**

```bash
git add src tests
git commit -m "M10.4: agent and model proposals applied on Confirm; message and stop for supervised sessions"
```

M10.4 gate: review → QA (agent files before/after; supervise refusals) → `roadmap_submit`.

---

# M10.5 — Master pane (branch `task/m10-5-master-pane`)

### Task 10: Master pane, proposal cards and master model row

**Files:**
- Create: `client/660-master.js`, `locale/src/en/master.json`, `locale/src/vi/master.json`
- Modify: `client/630-task-chat.js` (toolbar button + pane switch; stay ≤ its lowered cap — pay for added lines by moving `FixedChatView`, `TaskConversation` and `ChatBoundary` into `client/625-chat-target.js`), `client/640-agents.js` (master row), `client/500-styles.js`, `client/950-render.js`
- Test: `tests/unit/master-client.test.mjs`

**Interfaces:**
- Consumes HTTP: `GET/POST /projects/:p/master`, `/master/open`, `/master/new`, `PUT /master/model`, `POST /master/proposals/:id/confirm|reject` (Tasks 7-8). Client helpers `request`, `createChatTarget`, `ChatBoundary`, `Glyph`, `ErrorLine`, `t`.
- Produces: `MASTER_CHAT = '@master'`; `MasterPane({ projectId, chat, openSession, compact, onClose, t, version })`; `ProposalCard({ proposal, projectId, onDone, t })`; `MasterModelRow({ projectId, models, t })`; `masterRequests` = `{ info, open, fresh, setModel, confirm, reject }`.

- [ ] **Step 1: Write the failing test** `tests/unit/master-client.test.mjs` (loader preamble from `kanban.test.mjs:1-44`, `hookHarness` from `client.test.mjs:2939`, fetch recorder from `client.test.mjs` `defaultFetch`):

```js
test('opening the pane POSTs open once and mounts the conversation of the returned session', async () => {
  fetches.reply('/projects/p/master/open', { sessionId: 'm1', previous: [], state: 'ready', reason: null, model: { kind: 'default' }, modelPending: false, proposals: [] })
  const sessions = fakeSessions()                      // retain() → { ready: Promise.resolve(), release() }
  const chat = { SessionProvider: 'SP', renderSlot: () => 'SLOT', slot: 'roadmap.task.conversation', getSessions: () => sessions }
  const harness = hookHarness()
  harness.render(() => hooks.masterPane({ projectId: 'p', chat, compact: false, onClose() {}, t: k => k, version: 1 }))
  await harness.flush()
  assert.deepEqual(fetches.calls.map(c => [c.method, c.path]), [['POST', '/projects/p/master/open']])
  assert.deepEqual(sessions.retained, ['m1'])
})

test('an unavailable session shows Retry and Start new, and Start new POSTs /master/new', async () => { /* state: 'unavailable' → buttons master.retry, master.startNew; clicking startNew calls POST /projects/p/master/new */ })

test('a pending proposal card shows summary, warnings and diff; Confirm and Reject call the human routes', async () => {
  const proposal = { id: 'x1', status: 'pending', summary: 'Drop M2: scope', warnings: ['M2.1 is in_progress'], diff: '--- a/ROADMAP.md\n+<!-- roadmap-dropped -->\n', kind: 'milestone-drop' }
  const tree = render(hooks.proposalCard({ proposal, projectId: 'p', onDone() {}, t: k => k }))
  assert.match(JSON.stringify(tree), /Drop M2: scope/)
  assert.match(JSON.stringify(tree), /M2\.1 is in_progress/)
  click(tree, 'master.confirm'); await flush()
  assert.deepEqual(fetches.calls.at(-1), { method: 'POST', path: '/projects/p/master/proposals/x1/confirm', body: {} })
})

test('a closed proposal has no actions and shows its state and reason', () => { /* status 'stale', reason 'base moved' → text master.state.stale and 'base moved', no master.confirm */ })

test('the Master toolbar button opens the pane in place of a task chat', () => { /* render kanbanBoard with a seeded view; find aria-label 'master.open'; click → root has rb-kb-chatopen and a child of type MasterPane */ })
```

Write each body in full using the helpers in `client.test.mjs` (e.g. its `findByLabel`/`click` helpers if present; otherwise walk `{ type, props }` trees with a small `find(tree, predicate)` written in this file).

- [ ] **Step 2: Run to verify failure**

Run: `npm run build && node --test tests/unit/master-client.test.mjs`
Expected: FAIL — `hooks.masterPane is not a function`.

- [ ] **Step 3: Implement `client/660-master.js`:**

```js
    /* ── Master agent pane (spec 2026-12-01-master-agent §5) ───────────── */

    /** Pseudo chat id: the board's chat seat shows the Master instead of a task chat. */
    const MASTER_CHAT = '@master'

    const masterPath = (projectId, rest = '') => `/projects/${encodeURIComponent(projectId)}/master${rest}`
    const masterRequests = {
      info: projectId => request(masterPath(projectId)),
      open: projectId => request(masterPath(projectId, '/open'), { method: 'POST' }),
      fresh: projectId => request(masterPath(projectId, '/new'), { method: 'POST' }),
      setModel: (projectId, selection) => request(masterPath(projectId, '/model'), { method: 'PUT', body: { selection } }),
      confirm: (projectId, id) => request(masterPath(projectId, `/proposals/${encodeURIComponent(id)}/confirm`), { method: 'POST' }),
      reject: (projectId, id, reason) => request(masterPath(projectId, `/proposals/${encodeURIComponent(id)}/reject`), { method: 'POST', body: reason ? { reason } : {} }),
    }

    const modelLabel = (model, t) => (model?.kind === 'route' ? `${model.provider}/${model.model}${model.reasoningEffort ? ` (${model.reasoningEffort})` : ''}` : t('master.modelDefault'))

    /** One proposal: summary, warnings, diff; Confirm / Reject only while pending. */
    function ProposalCard({ proposal, projectId, onDone, t }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [rejecting, setRejecting] = useState(false)
      const [reason, setReason] = useState('')
      const act = (call) => {
        setBusy(true)
        setError(null)
        Promise.resolve().then(call).then(() => { setRejecting(false); onDone?.() }, failure => setError(failure)).finally(() => setBusy(false))
      }
      const pending = proposal.status === 'pending'
      return h('article', { className: `rb-card rb-master-card rb-master-${proposal.status}`, 'data-master-proposal': proposal.id },
        h('div', { className: 'rb-row rb-wrap' },
          h('strong', null, proposal.summary),
          h('span', { className: 'rb-caption' }, t(`master.state.${proposal.status}`))),
        proposal.warnings?.length ? h('ul', { className: 'rb-master-warn' }, proposal.warnings.map((w, i) => h('li', { key: i }, w))) : null,
        proposal.diff ? h('pre', { className: 'rb-master-diff', tabIndex: 0, 'aria-label': t('master.diff') },
          proposal.diff.split('\n').map((line, i) => h('span', { key: i, className: line.startsWith('+') && !line.startsWith('+++') ? 'rb-diff-add' : line.startsWith('-') && !line.startsWith('---') ? 'rb-diff-del' : undefined }, `${line}\n`))) : null,
        !pending && proposal.reason ? h('p', { className: 'rb-caption' }, proposal.reason) : null,
        !pending && proposal.commit ? h('p', { className: 'rb-caption' }, t('master.commit', { commit: proposal.commit.slice(0, 7) })) : null,
        h(ErrorLine, { error, t }),
        !pending ? null : rejecting
          ? h('div', { className: 'rb-row rb-wrap' },
            h('input', { className: 'rb-input', value: reason, 'aria-label': t('master.rejectReason'), placeholder: t('master.rejectReason'), onChange: e => setReason(String(e?.target?.value ?? '')) }),
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => act(() => masterRequests.reject(projectId, proposal.id, reason.trim())) }, t('master.reject')),
            h('button', { type: 'button', className: 'rb-btn rb-btn-link', onClick: () => setRejecting(false) }, t('master.cancel')))
          : h('div', { className: 'rb-row rb-wrap' },
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', disabled: busy, 'aria-busy': busy || undefined, onClick: () => act(() => masterRequests.confirm(projectId, proposal.id)) }, t('master.confirm')),
            h('button', { type: 'button', className: 'rb-btn', disabled: busy, onClick: () => setRejecting(true) }, t('master.reject'))))
    }

    /**
     * The Master pane: header (project, model, New conversation, close/Back),
     * pending proposal cards, then the native conversation of the Master
     * session. `version` changes on every board frame, so cards refresh live.
     */
    function MasterPane({ projectId, chat, openSession, compact = false, onClose, t, version }) {
      const [info, setInfo] = useState(null)
      const [error, setError] = useState(null)
      const [attempt, setAttempt] = useState(0)
      const [state, setState] = useState(IDLE_CHAT)
      const [showClosed, setShowClosed] = useState(false)
      const target = useRef(null)
      const firstControl = useRef(null)
      const seat = typeof chat?.SessionProvider === 'function' && typeof chat?.renderSlot === 'function' && typeof chat?.slot === 'string'
      if (target.current === null) target.current = createChatTarget(() => chat?.getSessions?.(), setState)
      useEffect(() => () => target.current?.close({ quiet: true }), [])
      useEffect(() => { firstControl.current?.focus?.({ preventScroll: true }) }, [])
      // Open (creates only when none is stored) on mount and Retry; later frames only re-read.
      useEffect(() => {
        let cancelled = false
        setError(null)
        masterRequests.open(projectId).then(next => { if (!cancelled) setInfo(next) }, failure => { if (!cancelled) setError(failure) })
        return () => { cancelled = true }
      }, [projectId, attempt])
      useEffect(() => {
        if (info === null) return
        let cancelled = false
        masterRequests.info(projectId).then(next => { if (!cancelled) setInfo(next) }, () => {})
        return () => { cancelled = true }
      }, [version])
      const sessionId = info?.state === 'ready' ? info.sessionId : null
      useEffect(() => {
        if (!seat || sessionId === null) target.current.close()
        else target.current.open(sessionId)
      }, [sessionId, attempt, seat])
      useEffect(() => { if (state.status === 'error') target.current.releaseFailed() }, [state])
      const startNew = () => masterRequests.fresh(projectId).then(setInfo, setError)
      const pending = (info?.proposals ?? []).filter(p => p.status === 'pending')
      const closed = (info?.proposals ?? []).filter(p => p.status !== 'pending').slice(0, 10)
      const refresh = () => masterRequests.info(projectId).then(setInfo, setError)
      let body
      if (error !== null) {
        body = h('div', { className: 'rb-kb-chatstate' }, h(ErrorLine, { error, t }),
          h('button', { type: 'button', className: 'rb-btn', onClick: () => setAttempt(v => v + 1) }, t('retry')))
      } else if (info === null) {
        body = h('div', { className: 'rb-kb-chatstate' }, h('p', { className: 'rb-notice', role: 'status' }, t('chat.loading')))
      } else if (info.state === 'unavailable') {
        body = h('div', { className: 'rb-kb-chatstate' },
          h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, t('master.unavailable', { reason: info.reason ?? '' })),
          h('div', { className: 'rb-row rb-wrap' },
            h('button', { type: 'button', className: 'rb-btn', onClick: () => setAttempt(v => v + 1) }, t('master.retry')),
            h('button', { type: 'button', className: 'rb-btn rb-btn-primary', onClick: startNew }, t('master.startNew'))))
      } else if (seat && state.reference !== null && state.sessionId === sessionId && (state.status === 'loading' || state.status === 'ready')) {
        const reference = state.reference
        body = h(ChatBoundary, { key: `master:${sessionId}`, onCrash: () => target.current.crashed(reference), fallback: () => h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, t('chat.error.crashed')) },
          h('div', { className: 'rb-kb-chatbody', 'data-chat-session': sessionId },
            h(chat.SessionProvider, { session: reference }, chat.renderSlot(chat.slot, {}))))
      } else if (!seat || state.status === 'error') {
        body = h('div', { className: 'rb-kb-chatstate' },
          h('p', { className: 'rb-notice rb-notice-error', role: 'alert' }, !seat ? t('chat.error.unavailable') : t('chat.error.failed', { code: state.code })),
          h('button', { type: 'button', className: 'rb-btn', onClick: () => setAttempt(v => v + 1) }, t('retry')),
          typeof openSession === 'function' && sessionId !== null ? h('button', { type: 'button', className: 'rb-btn', onClick: () => openSession(sessionId) }, t('chat.openInDsh')) : null)
      } else {
        body = h('div', { className: 'rb-kb-chatstate' }, h('p', { className: 'rb-notice', role: 'status' }, t('chat.loading')))
      }
      return h('section', { className: 'rb-kb-chat rb-master', role: 'region', 'aria-label': t('master.pane'), 'data-kanban-chat-pane': MASTER_CHAT },
        h('header', { className: 'rb-kb-chathead' },
          compact ? h('button', { type: 'button', className: 'rb-btn', ref: firstControl, onClick: onClose },
            h('span', { style: { display: 'inline-flex', transform: 'scaleX(-1)' } }, h(Glyph, { name: 'chevron', size: 12 })), t('chat.back')) : null,
          h('span', { className: 'rb-kb-chattitle' }, t('master.title')),
          info === null ? null : h('span', { className: 'rb-caption', title: info.modelPending ? t('master.modelPending') : undefined },
            modelLabel(info.model, t), info.modelPending ? ` · ${t('master.modelPending')}` : ''),
          h('button', { type: 'button', className: 'rb-btn', disabled: info === null, onClick: startNew }, t('master.newConversation')),
          compact ? null : h('button', { type: 'button', className: 'rb-btn rb-btn-icon', ref: firstControl, 'aria-label': t('chat.close'), title: t('chat.close'), onClick: onClose },
            h(Glyph, { name: 'x', size: 14 }))),
        pending.length === 0 ? null : h('div', { className: 'rb-master-cards', role: 'list', 'aria-label': t('master.pending', { count: pending.length }) },
          pending.map(p => h(ProposalCard, { key: p.id, proposal: p, projectId, onDone: refresh, t }))),
        closed.length === 0 ? null : h('div', { className: 'rb-master-closed' },
          h('button', { type: 'button', className: 'rb-btn rb-btn-link', 'aria-expanded': showClosed, onClick: () => setShowClosed(v => !v) }, t('master.history', { count: closed.length })),
          showClosed ? closed.map(p => h(ProposalCard, { key: p.id, proposal: p, projectId, onDone: refresh, t })) : null),
        body)
    }

    /** The built-in `master` row in Subagent configuration: model only, no Edit/Remove. */
    function MasterModelRow({ projectId, models, t }) {
      const [info, setInfo] = useState(null)
      const [error, setError] = useState(null)
      const [busy, setBusy] = useState(false)
      useEffect(() => { masterRequests.info(projectId).then(setInfo, setError) }, [projectId])
      if (info === null) return error === null ? null : h('li', { className: 'rb-agent-row' }, h(ErrorLine, { error, t }))
      const change = (selection) => {
        setBusy(true)
        masterRequests.setModel(projectId, selection ?? { kind: 'default' }).then(setInfo, setError).finally(() => setBusy(false))
      }
      return h('li', { className: 'rb-agent-row', 'data-agent-row': 'master' },
        h('strong', null, 'master'), ' ', h('span', { className: 'rb-caption' }, t('master.builtin')),
        h(AgentModelSelect, { agent: { name: 'master', model: info.model }, models, busy, t, onChange: change }),
        info.modelPending ? h('span', { className: 'rb-caption' }, t('master.modelPending')) : null,
        h(ErrorLine, { error, t }))
    }
```

Check `AgentModelSelect`'s props at `client/640-agents.js:75` (`agent`, `models`, `busy`, `t`, `onChange(selection)`) and that `onChange(null)` means "not assigned" — for master map null to `{ kind: 'default' }` as above.

- [ ] **Step 4: Wire into the board.**
  - `client/630-task-chat.js` `KanbanBoard`:
    - `const masterOpen = chatId === MASTER_CHAT` next to `chatTask`; change `const chatTask = chatId === null || masterOpen ? undefined : model.index.get(chatId)` and `chatGone` to ignore `masterOpen`; `const chatOpen = view !== null && (chatTask !== undefined || masterOpen)`.
    - Toolbar, after the Reload button: `h('button', { type: 'button', className: 'rb-btn rb-kb-tool', disabled: projectId === null, 'aria-label': t('master.open'), title: t('master.open'), 'aria-pressed': masterOpen, onClick: () => openChat(MASTER_CHAT) }, h(Glyph, { name: 'agents', size: 16 })),` (use a distinct glyph if `Glyph` has one such as `chat`; check `Glyph`'s names in `600-components.js`).
    - Pane switch: `chatOpen ? (masterOpen ? h(MasterPane, { key: 'chat:@master', projectId, chat, openSession, compact, onClose: closeChat, t, version: view.updatedAt }) : h(TaskChatPane, {…existing…})) : null`.
    - The close-focus effect looks up `[data-kanban-chat="id"]`; for `MASTER_CHAT` it falls back to the opener — fine.
  - Pay for the added lines: move `FixedChatView`, `TaskConversation`, `ChatBoundary` (630 lines ~125-177) into `client/625-chat-target.js`. `900-registration.js` references `TaskConversation` by name — shared scope, still works. Lower the 630 cap to the new count.
  - `client/640-agents.js` `AgentsPanel`: inside `ul.rb-agent-dir` before `rows`, add `h(MasterModelRow, { key: 'master', projectId, models, t }),`.
  - `client/500-styles.js`: `.rb-master-cards{display:grid;gap:8px;padding:8px 12px;max-height:45%;overflow:auto}.rb-master-diff{font:12px/1.4 var(--dsw-font-mono,monospace);white-space:pre;overflow:auto;max-height:240px;margin:6px 0;padding:6px;background:var(--dsw-alias-bg-secondary)}.rb-diff-add{color:var(--dsw-alias-state-success-primary)}.rb-diff-del{color:var(--dsw-alias-state-danger-primary)}.rb-master-warn{margin:4px 0;padding-left:18px;color:var(--dsw-alias-state-warning-primary)}.rb-master-closed{padding:0 12px}` — check each token exists in `500-styles.js` and reuse existing ones.
  - `client/950-render.js` testHooks: `masterPane: MasterPane, proposalCard: ProposalCard, masterModelRow: MasterModelRow, masterRequests, MASTER_CHAT,`.
  - Locale `locale/src/en/master.json`:

```json
{
  "master.open": "Master agent",
  "master.title": "Master",
  "master.pane": "Master agent chat",
  "master.newConversation": "New conversation",
  "master.modelDefault": "DSH default",
  "master.modelPending": "applies after New conversation",
  "master.unavailable": "The Master session is unavailable: {reason}",
  "master.retry": "Retry",
  "master.startNew": "Start new",
  "master.pending": "{count} proposal(s) waiting for you",
  "master.history": "Earlier proposals ({count})",
  "master.confirm": "Confirm",
  "master.reject": "Reject",
  "master.cancel": "Cancel",
  "master.rejectReason": "Reason (optional)",
  "master.diff": "Proposed change",
  "master.commit": "Committed as {commit}",
  "master.builtin": "built-in",
  "master.state.pending": "Waiting for you",
  "master.state.applied": "Applied",
  "master.state.rejected": "Rejected",
  "master.state.stale": "Stale"
}
```

  `locale/src/vi/master.json` (same keys):

```json
{
  "master.open": "Master agent",
  "master.title": "Master",
  "master.pane": "Trò chuyện với Master agent",
  "master.newConversation": "Cuộc trò chuyện mới",
  "master.modelDefault": "Mặc định của DSH",
  "master.modelPending": "áp dụng sau Cuộc trò chuyện mới",
  "master.unavailable": "Phiên Master không khả dụng: {reason}",
  "master.retry": "Thử lại",
  "master.startNew": "Bắt đầu mới",
  "master.pending": "{count} đề xuất đang chờ bạn",
  "master.history": "Đề xuất trước ({count})",
  "master.confirm": "Xác nhận",
  "master.reject": "Từ chối",
  "master.cancel": "Huỷ",
  "master.rejectReason": "Lý do (không bắt buộc)",
  "master.diff": "Thay đổi đề xuất",
  "master.commit": "Đã commit {commit}",
  "master.builtin": "tích hợp sẵn",
  "master.state.pending": "Đang chờ bạn",
  "master.state.applied": "Đã áp dụng",
  "master.state.rejected": "Đã từ chối",
  "master.state.stale": "Hết hiệu lực"
}
```

  Match the placeholder syntax of existing locale files.

- [ ] **Step 5: Run**

Run: `npm run build && npm run check && npm test`
Expected: PASS.

- [ ] **Step 6: Live GUI check** (DSH Web GUI http://127.0.0.1:3080; the installed plugin is linked to the main checkout, so the human must merge or point the link at the worktree — ask before changing the profile). Open the board → Master → ask "what's blocked?" → ask to drop a test milestone in a disposable fixture repo → Confirm → card shows Applied with commit; Dropped group shows it; reload keeps it. Capture screenshots under `/tmp/master-qa/`.

- [ ] **Step 7: Commit**

```bash
git add client locale/src client.js locale/*.json tests/unit/master-client.test.mjs tests/unit/architecture.test.mjs
git commit -m "M10.5: Master pane with proposal cards and the built-in master model row"
```

### Task 11: Feature doc

**Files:** Create `docs/features/master.md`; add one link line to `SPEC.md`.

- [ ] **Step 1:** Write `docs/features/master.md`: purpose, tools table (from spec §3), routes list (Tasks 7-8), proposal states, error codes, storage tables, the dropped marker format, and "Chat text never applies a change". Add to `SPEC.md` one line: `- Master agent: [docs/features/master.md](docs/features/master.md)`.
- [ ] **Step 2:** `npm run check` → PASS.
- [ ] **Step 3:** Commit `git commit -am "docs: master feature" && git add docs/features/master.md && git commit --amend --no-edit`.

M10.5 gate: review → independent QA of the whole flow (en/vi, light/dark, full/compact, reload) → `roadmap_submit`.

---

## Self-review notes

- Spec coverage: §1 decisions → Tasks 7-10; §3 tools → Tasks 7, 8, 9; §4 data flow, validation, confirm, reject, dropped marker → Tasks 1-2, 4-6, 8; §5 pane, session, master model → Tasks 7, 10; §6 errors → Tasks 2, 6, 7; §7 tests → each task; §8 roadmap → Task 0.
- Size: `service.mjs` paid by Task 2 extraction; `630-task-chat.js` paid by Tasks 3 and 10 extractions; `git.mjs` untouched.
- Names used across tasks: `commitFileToBase`, `dropView`, `DROPPED_MARKER`, `createProposalStore`, `createSessionManager`, `createMaster`, `createApplier`, `agentProposal`, `agentAppliers`, `createSupervisor`, `supervisable`, `masterRequests`, `MASTER_CHAT`, service methods `master*`.
- Known checks left to the implementer, each with the exact file to read: `checkoutMatches` sync/async (`git.mjs:272`), `readBaseFile` args (`git.mjs:90`), `kernel.refresh` options, `projectForCwd` on unknown cwd, `withActivity` forwarding of extension methods (`activity/service.mjs:416`), `inspectSession` call shape (`index.mjs:192-205`), locale placeholder syntax, `AgentModelSelect` props (`640-agents.js:75`), `Glyph` names.
