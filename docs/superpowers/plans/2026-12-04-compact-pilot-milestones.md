# Compact Pilot Milestones Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move active pilot tickets out of status lanes into a single compact, collapsible group per milestone.

**Architecture:** Partition visible task cards at the end of the existing Kanban model pipeline; preserve the complete card map, index, and overall progress for details, search, and chat. Reuse the board’s existing pilot data and drawer callback; keep markup and styles in new client fragments.

**Tech Stack:** JavaScript client fragments, React `createElement`, native disclosure, Node.js test runner.

## Global Constraints

- This changes presentation only: no new storage, task states, or pilot actions.
- Keep the existing pilot controls and approval gates reachable.
- Use roadmap order and one line per ticket: ID, title, status.
- Put English copy in `client/100-copy.js`; regenerate `client.js` with `npm run build`.
- Keep source files at or below 600 lines and do not change the installed plugin or merge to `main`.

---

### Task 1: Partition and render compact milestone groups

**Files:** Create `client/498-pilot-milestones-styles.js`, `client/657-pilot-milestones.js`, `tests/unit/compact-pilot-milestones.test.mjs`. Modify `client/100-copy.js`, `client/500-styles.js`, `client/620-kanban.js`, `client/635-kanban-board.js`, `client/950-render.js`. Regenerate `client.js`.

**Interfaces:** `kanbanModel(view, { query, hidden, pilots })` additionally returns `pilotGroups`, an array of `{ id, title, phase, done, total, cards }`. `PilotMilestoneGroups({ groups, t, onOpen })` accepts that array and calls `onOpen(taskId)`.

- [ ] **Write the failing tests.** Use the bundle loader and `stubReact` setup from `tests/unit/kanban.test.mjs` lines 10–42 in the new test file, then add:

```js
const task = (id, status, title) => ({ id, status, title, depends: [] })
const view = { milestones: [
  { id: 'M1', title: 'Pilot milestone', tasks: [task('M1.1', 'done', 'First'), task('M1.2', 'todo', 'Second')] },
  { id: 'M2', title: 'Ordinary milestone', tasks: [task('M2.1', 'todo', 'Third')] },
] }
const pilots = [{ milestoneId: 'M1', phase: 'awaiting_approval' }]
const laneIds = model => Object.values(model.columns).flat().map(card => card.task.id)

test('active milestone tasks leave the lanes but stay in the task index and drawer map', () => {
  const model = hooks.kanbanModel(view, { pilots })
  const [group] = model.pilotGroups
  assert.equal(model.pilotGroups.length, 1)
  assert.deepEqual([group.id, group.title, group.phase, group.done, group.total], ['M1', 'Pilot milestone', 'awaiting_approval', 1, 2])
  assert.deepEqual(group.cards.map(card => card.task.id), ['M1.1', 'M1.2'])
  assert.deepEqual(laneIds(model), ['M2.1'])
  assert.equal(Object.values(model.totals).reduce((a, b) => a + b, 0), 1)
  assert.equal(model.shown, 3)
  assert.equal(model.total, 3)
  assert.equal(model.cards.get('M1.2').task, model.index.get('M1.2'))
})

test('filters apply to groups without changing milestone progress', () => {
  const model = hooks.kanbanModel(view, { pilots, query: 'second' })
  assert.deepEqual(model.pilotGroups[0].cards.map(card => card.task.id), ['M1.2'])
  assert.equal(model.pilotGroups[0].total, 2)
  assert.equal(model.shown, 1)
  assert.deepEqual(hooks.kanbanModel(view, { pilots, hidden: ['M1'] }).pilotGroups, [])
})

test('terminal pilots restore lane placement', () => {
  for (const phase of ['done', 'aborted']) {
    const model = hooks.kanbanModel(view, { pilots: [{ milestoneId: 'M1', phase }] })
    assert.deepEqual(model.pilotGroups, [])
    assert.deepEqual(laneIds(model).sort(), ['M1.1', 'M1.2', 'M2.1'])
  }
})

test('group starts expanded; row renders ID then title then status and opens details', () => {
  const groups = hooks.kanbanModel(view, { pilots }).pilotGroups
  const opened = []
  const section = hooks.pilotMilestoneGroups({ groups, t, onOpen: id => opened.push(id) })
  const details = section.props.children[1]
  assert.equal(details.type, 'details')
  assert.equal(details.props.open, true)
  const row = details.props.children[1].props.children[0].props.children[0]
  assert.equal(row.type, 'button')
  assert.equal(row.props['data-kanban-task'], 'M1.1')
  assert.deepEqual(row.props.children.slice(0, 2).map(child => child.props.children[0]), ['M1.1', 'First'])
  assert.equal(row.props.children[2].props.status, 'done')
  row.props.onClick()
  assert.deepEqual(opened, ['M1.1'])
})
```

- [ ] **Confirm red.** Run `node --test tests/unit/compact-pilot-milestones.test.mjs`; expect failures because `pilotGroups` is not returned yet.
- [ ] **Partition visible cards.** In `client/620-kanban.js`: add `pilots = []` to the filter destructure and `pilots?: { milestoneId: string, phase: string }[]` to its JSDoc. Add `const active = new Map(pilots.filter(p => !['done', 'aborted'].includes(p.phase)).map(p => [p.milestoneId, p.phase])); const pilotGroups = []` before the milestone loop. After computing `swatch`, create `const group = !dropped && active.has(milestone.id) ? { id: milestone.id, title: String(milestone.title ?? ''), phase: active.get(milestone.id), done: tasks.filter(task => task.status === 'done').length, total: tasks.length, cards: [] } : null`. Change `totals[column] += 1` to `if (group === null) totals[column] += 1`. After `shown += 1`, use `(group?.cards ?? columns[column]).push(card)` (no leading parenthesis on a new ASI-sensitive line: use `const destination = group?.cards ?? columns[column]` followed by `destination.push(card)`). After the task loop use `if (group?.cards.length) pilotGroups.push(group)`. Return `pilotGroups` with the existing model fields. Update the model comment: per-lane totals exclude pilot tasks; board-wide totals include them. Condense the adjacent model JSDoc rather than raising the file’s 600-line cap.
- [ ] **Render the disclosure and connect it to the board.** Add `'pilotMilestones.heading': 'Pilot milestones'` and `'pilotMilestones.progress': '{done} / {total} done'` to `COPY`. Add this to `client/657-pilot-milestones.js`:

```js
    function PilotMilestoneGroups({ groups, t, onOpen }) {
      if (groups.length === 0) return null
      return h('section', { className: 'rb-pilot-groups', 'aria-label': t('pilotMilestones.heading') },
        h('h2', { className: 'rb-section-title' }, t('pilotMilestones.heading')),
        groups.map(group => h('details', { className: 'rb-pilot-group', key: group.id, open: true },
          h('summary', null, `${group.id} · ${group.title}`,
            h('span', { className: 'rb-badge' }, pilotStepLabel(group.phase, t)),
            h('span', { className: 'rb-caption' }, t('pilotMilestones.progress', group))),
          h('ul', null, group.cards.map(({ task }) => h('li', { key: task.id },
            h('button', { type: 'button', className: 'rb-btn rb-pilot-group-row', 'data-kanban-task': task.id, onClick: () => onOpen(task.id) },
              h('span', { className: 'rb-mono' }, task.id),
              h('span', { className: 'rb-pilot-group-title', title: task.title }, task.title),
              h(StatusBadge, { status: task.status, t }))))))))
    }
```

  In `client/635-kanban-board.js`, change the model call to `kanbanModel(view, { query, hidden, pilots: pilotData.pilots })`. Insert `h(PilotMilestoneGroups, { key: viewProject, groups: model.pilotGroups, t, onOpen: open }),` as the first child of `mainContent`. Keep the existing pilot drawer, attention controls, and no-results logic. Export `pilotMilestoneGroups: PilotMilestoneGroups,` from `client/950-render.js` alongside the other pilot test hooks.

- [ ] **Apply scoped styling.** Add this constant to `client/498-pilot-milestones-styles.js` and interpolate `${PILOT_MILESTONES_CSS}` just before the closing backtick of `CSS` in `client/500-styles.js`:

```js
    const PILOT_MILESTONES_CSS = `
.rb-pilot-groups{flex:none;min-width:0;max-height:40vh;overflow:auto;padding:2px;margin-block-end:8px}
.rb-pilot-group{margin-block:6px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1)}
.rb-pilot-group summary{padding:8px;cursor:pointer;overflow-wrap:anywhere}
.rb-pilot-group summary span{margin-inline-start:8px}
.rb-pilot-group ul{list-style:none;margin:0;padding:0}
.rb-pilot-group .rb-pilot-group-row{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;height:auto;min-height:34px;padding:4px 8px;border-radius:0;white-space:nowrap;text-align:left}
.rb-pilot-group-title{overflow:hidden;text-overflow:ellipsis}
.rb-pilot-group summary:focus-visible,.rb-pilot-group-row:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
`
```

- [ ] **Confirm green.** Run `npm run build && node --test tests/unit/compact-pilot-milestones.test.mjs && npm run check && npm test`. Expect zero test failures; fix only findings attributable to the change, and report any pre-existing blockers.
- [ ] **Commit and verify.** Stage only named files, then commit as `feat: group active pilot milestone tickets`. For a claimed roadmap task, integrate `main` into the task branch, regenerate and rerun the full checks on the integrated commit, then obtain clean code review and independent QA before submission. In QA: verify start → waiting for approval → resume → end/abort, no duplicates, unrelated tickets stay in lanes, filters and progress, click and keyboard drawer access including focus return, collapse survives routine data refresh, and compact/full widths preserve the one-line layout.
