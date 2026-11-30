/**
 * Milestone feedback service (docs/superpowers/specs/2026-11-28-milestone-feedback-design.md,
 * plan Task 1). The real RoadmapService over fake git supplies the board view,
 * so the tests also prove that feedback never touches task states or counts.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'
import { createFeedbackService } from '../../src/features/milestone-feedback/service.mjs'
import { createRoadmapService } from '../../src/core/service.mjs'
import { feedbackTable, memoryTable, newProjectRecord } from '../../src/core/store.mjs'

const ROADMAP = `# Roadmap: Demo

## M1: Foundation

### M1.1: CI setup
- Depends: —

### M1.2: Schema
- Depends: —

## M2: Later

### M2.1: Reports
- Depends: —
`

const REPO = { projectId: 'p1', commonDir: '/repos/demo/.git', repoName: 'demo' }
const CWD = '/worktrees/demo-a'
const HUMAN = 'human'

function fakeGit(state = { roadmap: ROADMAP }) {
  return {
    state,
    resolveProject: async cwd => (cwd === CWD ? { ...REPO, toplevel: CWD } : null),
    readBaseFile: async () => ({ commit: 'c0ffee', text: state.roadmap }),
    baseHead: async () => 'c0ffee',
    currentBranch: async () => 'feat/a',
  }
}

/** A roadmap service with M1 fully done (100%) and M2 untouched. */
async function setup({ table = memoryTable(), feedbackRows = feedbackTable(memoryTable()), git = fakeGit() } = {}) {
  const config = resolveConfig()
  if (table.get(REPO.projectId) === undefined) {
    await table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: config.baseBranch, roadmapPath: config.roadmapPath }, 1))
    const roadmap = createRoadmapService({ table, config, git, now: () => 1_700_000_000_000 })
    for (const taskId of ['M1.1', 'M1.2']) {
      const op = { sessionId: `s-${taskId}`, cwd: CWD, taskId }
      await roadmap.claim(op)
      await roadmap.submit({ ...op, text: 'done' })
      await roadmap.approve({ projectId: REPO.projectId, taskId })
    }
    roadmap.close()
  }
  const roadmap = createRoadmapService({ table, config, git, now: () => 1_700_000_000_000 })
  let clock = 1_800_000_000_000
  let ids = 0
  const feedback = createFeedbackService({
    table: feedbackRows,
    readView: projectId => roadmap.readView(projectId),
    now: () => (clock += 1),
    createId: () => `fb-${(ids += 1)}`,
  })
  return { table, feedbackRows, roadmap, feedback, git, projectId: REPO.projectId }
}

/** Snapshot of every task status and milestone progress. */
async function boardShape(roadmap) {
  const view = await roadmap.readView(REPO.projectId)
  return view.milestones.map(m => ({ id: m.id, progress: m.progress, tasks: m.tasks.map(t => [t.id, t.status]) }))
}

async function rejects(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof RoadmapError, `expected RoadmapError, got ${error}`)
    assert.equal(error.code, code)
    assert.equal(error.status, status)
    return true
  })
}

test('add: blank or non-string text is rejected with 400', async () => {
  const { feedback, projectId } = await setup()
  for (const text of ['', '   \n', undefined, 42]) {
    await rejects(feedback.add(projectId, { milestoneId: 'M1', text }, HUMAN), 'invalid-feedback', 400)
  }
  assert.deepEqual(await feedback.list(projectId, 'M1'), [])
})

test('add: an unknown milestone is rejected with 404', async () => {
  const { feedback, projectId } = await setup()
  await rejects(feedback.add(projectId, { milestoneId: 'M9', text: 'hi' }, HUMAN), 'unknown-milestone', 404)
})

test('add: an unknown project is rejected with 404', async () => {
  const { feedback } = await setup()
  await rejects(feedback.add('nope', { milestoneId: 'M1', text: 'hi' }, HUMAN), 'unknown-project', 404)
})

test('add: a source task from another milestone, unknown, or not done is rejected with 400', async () => {
  const { feedback, projectId } = await setup()
  await rejects(feedback.add(projectId, { milestoneId: 'M2', sourceTaskId: 'M1.1', text: 'x' }, HUMAN), 'invalid-feedback', 400)
  await rejects(feedback.add(projectId, { milestoneId: 'M2', sourceTaskId: 'M2.1', text: 'x' }, HUMAN), 'invalid-feedback', 400)
  await rejects(feedback.add(projectId, { milestoneId: 'M1', sourceTaskId: 'M1.9', text: 'x' }, HUMAN), 'invalid-feedback', 400)
  assert.deepEqual(await feedback.list(projectId, 'M1'), [])
  assert.deepEqual(await feedback.list(projectId, 'M2'), [])
})

test('add: an unknown category is rejected with 400', async () => {
  const { feedback, projectId } = await setup()
  await rejects(feedback.add(projectId, { milestoneId: 'M1', text: 'x', category: 'idea' }, HUMAN), 'invalid-feedback', 400)
})

test('add: feedback on a 100% milestone and on a done task is recorded; progress is unchanged', async () => {
  const { feedback, roadmap, projectId } = await setup()
  const before = await boardShape(roadmap)
  assert.deepEqual(before[0].progress, { done: 2, total: 2 })

  const general = await feedback.add(projectId, { milestoneId: 'M1', text: 'Docs are thin.' }, HUMAN)
  const fromTask = await feedback.add(projectId, { milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'CI is slow.', category: 'bug' }, HUMAN)

  assert.deepEqual(general, {
    id: 'fb-1', projectId, milestoneId: 'M1', sourceTaskId: null, text: 'Docs are thin.', category: null,
    actor: HUMAN, createdAt: 1_800_000_000_001, version: 1, status: 'pending', resolution: null,
  })
  assert.equal(fromTask.sourceTaskId, 'M1.1')
  assert.equal(fromTask.category, 'bug')
  assert.deepEqual((await feedback.list(projectId, 'M1')).map(item => item.id), ['fb-1', 'fb-2'])
  assert.deepEqual(await feedback.list(projectId, 'M2'), [])
  assert.deepEqual(await boardShape(roadmap), before)
})

test('restart: a new service instance over the same tables sees every item and its resolution', async () => {
  const first = await setup()
  const { projectId } = first
  const a = await first.feedback.add(projectId, { milestoneId: 'M1', text: 'one' }, HUMAN)
  await first.feedback.add(projectId, { milestoneId: 'M1', sourceTaskId: 'M1.2', text: 'two' }, HUMAN)
  await first.feedback.resolve(projectId, a.id, { version: 1, reason: 'wontfix' }, HUMAN)
  first.roadmap.close()

  const second = await setup({ table: first.table, feedbackRows: first.feedbackRows })
  const items = await second.feedback.list(projectId, 'M1')
  assert.deepEqual(items.map(item => [item.id, item.status, item.sourceTaskId, item.text]), [
    ['fb-1', 'closed', null, 'one'],
    ['fb-2', 'pending', 'M1.2', 'two'],
  ])
  assert.equal(items[0].resolution.reason, 'wontfix')
})

test('resolve: linking an existing task in any milestone records the target; task states are unchanged', async () => {
  const { feedback, roadmap, projectId } = await setup()
  const before = await boardShape(roadmap)
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'Add a report.' }, HUMAN)
  const linked = await feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M2.1' }, HUMAN)

  assert.equal(linked.status, 'linked')
  assert.equal(linked.version, 2)
  assert.equal(linked.text, 'Add a report.')
  assert.equal(linked.resolution.targetTaskId, 'M2.1')
  assert.equal(linked.resolution.actor, HUMAN)
  assert.equal(typeof linked.resolution.at, 'number')
  assert.equal(linked.targetAvailable, true)
  assert.deepEqual(linked.target, { taskId: 'M2.1', title: 'Reports', status: 'todo', milestoneId: 'M2' })

  const [listed] = await feedback.list(projectId, 'M1')
  assert.equal(listed.status, 'linked')
  assert.equal(listed.target.status, 'todo')
  assert.deepEqual(await boardShape(roadmap), before)
})

test('resolve: closing needs a nonblank reason and keeps the original text', async () => {
  const { feedback, projectId } = await setup()
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'Original.' }, HUMAN)
  await rejects(feedback.resolve(projectId, item.id, { version: 1, reason: '   ' }, HUMAN), 'invalid-feedback', 400)
  const closed = await feedback.resolve(projectId, item.id, { version: 1, reason: 'Duplicate of chat.' }, HUMAN)
  assert.equal(closed.status, 'closed')
  assert.equal(closed.version, 2)
  assert.equal(closed.text, 'Original.')
  assert.equal(closed.resolution.reason, 'Duplicate of chat.')
  assert.equal(closed.resolution.targetTaskId, undefined)
})

test('resolve: needs exactly one of targetTaskId and reason, an integer version, and an existing target', async () => {
  const { feedback, projectId } = await setup()
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'x' }, HUMAN)
  await rejects(feedback.resolve(projectId, item.id, { version: 1 }, HUMAN), 'invalid-feedback', 400)
  await rejects(feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M2.1', reason: 'r' }, HUMAN), 'invalid-feedback', 400)
  await rejects(feedback.resolve(projectId, item.id, { targetTaskId: 'M2.1' }, HUMAN), 'invalid-feedback', 400)
  await rejects(feedback.resolve(projectId, item.id, { version: '1', targetTaskId: 'M2.1' }, HUMAN), 'invalid-feedback', 400)
  await rejects(feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M7.7' }, HUMAN), 'invalid-feedback', 400)
  const [still] = await feedback.list(projectId, 'M1')
  assert.equal(still.status, 'pending')
  assert.equal(still.version, 1)
})

test('resolve: a missing item is 404 and a stale version is 409 with the latest record', async () => {
  const { feedback, projectId } = await setup()
  await rejects(feedback.resolve(projectId, 'fb-404', { version: 1, reason: 'r' }, HUMAN), 'unknown-feedback', 404)
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'x' }, HUMAN)
  await rejects(feedback.resolve(projectId, item.id, { version: 2, reason: 'r' }, HUMAN), 'feedback-conflict', 409)
  await feedback.resolve(projectId, item.id, { version: 1, reason: 'first' }, HUMAN)
  await assert.rejects(feedback.resolve(projectId, item.id, { version: 2, targetTaskId: 'M2.1' }, HUMAN), (error) => {
    assert.equal(error.code, 'feedback-conflict')
    assert.equal(error.status, 409)
    assert.equal(error.details.feedback.status, 'closed')
    assert.equal(error.details.feedback.version, 2)
    return true
  })
})

test('resolve: two concurrent resolutions with the same version — exactly one wins', async () => {
  const { feedback, roadmap, projectId } = await setup()
  const before = await boardShape(roadmap)
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'Race me.' }, HUMAN)
  const results = await Promise.allSettled([
    feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M2.1' }, HUMAN),
    feedback.resolve(projectId, item.id, { version: 1, reason: 'not needed' }, HUMAN),
  ])
  const won = results.filter(r => r.status === 'fulfilled')
  const lost = results.filter(r => r.status === 'rejected')
  assert.equal(won.length, 1)
  assert.equal(lost.length, 1)
  assert.equal(lost[0].reason.code, 'feedback-conflict')
  const [stored] = await feedback.list(projectId, 'M1')
  assert.equal(stored.version, 2)
  assert.equal(stored.text, 'Race me.')
  assert.equal(stored.status, won[0].value.status)
  assert.deepEqual(await boardShape(roadmap), before)
})

test('list: a linked target that left the roadmap keeps its id and is marked unavailable', async () => {
  const { feedback, git, projectId } = await setup()
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'x' }, HUMAN)
  await feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M2.1' }, HUMAN)
  git.state.roadmap = ROADMAP.replace(/### M2\.1: Reports\n- Depends: —\n/, '')
  const [listed] = await feedback.list(projectId, 'M1')
  assert.equal(listed.status, 'linked')
  assert.equal(listed.resolution.targetTaskId, 'M2.1')
  assert.equal(listed.targetAvailable, false)
  assert.equal(listed.target, null)
})

test('list: items stay in their own project', async () => {
  const rows = feedbackTable(memoryTable())
  await rows.put({ id: 'other', projectId: 'p2', milestoneId: 'M1', sourceTaskId: null, text: 'x', category: null, actor: HUMAN, createdAt: 1, version: 1, status: 'pending', resolution: null })
  const { feedback, projectId } = await setup({ feedbackRows: rows })
  assert.deepEqual(await feedback.list(projectId, 'M1'), [])
  await rejects(feedback.resolve(projectId, 'other', { version: 1, reason: 'r' }, HUMAN), 'unknown-feedback', 404)
})

test('list: an unknown or removed milestone lists its history (empty when none) instead of 404', async () => {
  const { feedback, git, projectId } = await setup()
  assert.deepEqual(await feedback.list(projectId, 'M9'), [])
  await feedback.add(projectId, { milestoneId: 'M2', text: 'kept' }, HUMAN)
  git.state.roadmap = ROADMAP.replace(/## M2: Later[\s\S]*$/, '')
  assert.deepEqual((await feedback.list(projectId, 'M2')).map(item => item.text), ['kept'])
})

test('add/resolve: an unreadable roadmap is roadmap-missing, not unknown-milestone or invalid-feedback', async () => {
  const { feedback, git, projectId } = await setup()
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'x' }, HUMAN)
  const missing = (error) => {
    assert.equal(error.code, 'roadmap-missing')
    assert.equal(error.status, 503)
    return true
  }
  const original = git.readBaseFile
  git.readBaseFile = async () => null
  await assert.rejects(feedback.add(projectId, { milestoneId: 'M1', text: 'y' }, HUMAN), missing)
  await assert.rejects(feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M2.1' }, HUMAN), missing)
  git.readBaseFile = original
  const [still] = await feedback.list(projectId, 'M1')
  assert.equal(still.status, 'pending')
})

test('list: while the roadmap is unreadable a linked target is unknown (targetAvailable null), not unavailable', async () => {
  const { feedback, git, projectId } = await setup()
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'x' }, HUMAN)
  await feedback.resolve(projectId, item.id, { version: 1, targetTaskId: 'M2.1' }, HUMAN)
  const original = git.readBaseFile
  git.readBaseFile = async () => null
  const [listed] = await feedback.list(projectId, 'M1')
  assert.equal(listed.status, 'linked')
  assert.equal(listed.resolution.targetTaskId, 'M2.1')
  assert.equal(listed.targetAvailable, null)
  assert.equal(listed.target, null)
  git.readBaseFile = original
  assert.equal((await feedback.list(projectId, 'M1'))[0].targetAvailable, true)
})

test('list: a prepared conversion never fails the listing; a read or write failure is that item\'s state', async () => {
  const { feedback, git, feedbackRows, projectId } = await setup()
  const item = await feedback.add(projectId, { milestoneId: 'M1', text: 'x' }, HUMAN)
  const other = await feedback.add(projectId, { milestoneId: 'M1', text: 'y' }, HUMAN)
  const { preview } = await feedback.prepareConversion(projectId, item.id, { version: 1, title: 'Follow', criteria: 'done' }, HUMAN)
  assert.equal(preview.taskId, 'M1.3')

  const original = git.readBaseFile
  git.readBaseFile = async () => null
  const listed = await feedback.list(projectId, 'M1')
  assert.equal(listed[0].status, 'pending')
  assert.deepEqual(listed[0].publication.state, 'error')
  assert.equal(listed[0].publication.error.code, 'roadmap-missing')
  assert.equal(listed[1].id, other.id)
  await rejects(feedback.reconcileConversion(projectId, item.id), 'roadmap-missing', 503)
  git.readBaseFile = original

  // Published, but recording the resolution fails: the item reports the error and stays pending.
  git.state.roadmap = ROADMAP.replace('## M2: Later', `${preview.markdown}\n## M2: Later`)
  const put = feedbackRows.put
  feedbackRows.put = async () => { throw Object.assign(new Error('disk full'), { code: 'feedback-unavailable' }) }
  const failed = await feedback.list(projectId, 'M1')
  assert.equal(failed[0].status, 'pending')
  assert.equal(failed[0].publication.state, 'error')
  assert.equal(failed[0].publication.error.code, 'feedback-unavailable')
  feedbackRows.put = put
  const [linked] = await feedback.list(projectId, 'M1')
  assert.equal(linked.status, 'linked')
  assert.equal(linked.resolution.targetTaskId, 'M1.3')
})

test('counts: per-milestone status counts for the whole project, from storage only (no roadmap read)', async () => {
  const git = fakeGit()
  const { feedback, projectId } = await setup({ git })
  const a = await feedback.add(projectId, { milestoneId: 'M1', text: 'one' }, HUMAN)
  const b = await feedback.add(projectId, { milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'two' }, HUMAN)
  await feedback.add(projectId, { milestoneId: 'M1', text: 'three' }, HUMAN)
  await feedback.add(projectId, { milestoneId: 'M2', text: 'four' }, HUMAN)
  await feedback.resolve(projectId, a.id, { version: 1, reason: 'no' }, HUMAN)
  await feedback.resolve(projectId, b.id, { version: 1, targetTaskId: 'M2.1' }, HUMAN)
  const c = (await feedback.list(projectId, 'M1')).find(item => item.text === 'three')
  await feedback.prepareConversion(projectId, c.id, { version: 1, title: 'Follow up', criteria: 'works' }, HUMAN)

  let reads = 0
  const readBaseFile = git.readBaseFile
  git.readBaseFile = async (...args) => { reads += 1; return readBaseFile(...args) }
  assert.deepEqual(await feedback.counts(projectId), {
    M1: { pending: 1, linked: 1, closed: 1, prepared: 1 },
    M2: { pending: 1, linked: 0, closed: 0, prepared: 0 },
  })
  assert.equal(reads, 0, 'counting never reads git')
})

test('counts: a project without feedback is empty; an unknown project is 404 when the host knows its projects', async () => {
  const { feedback, projectId } = await setup()
  assert.deepEqual(await feedback.counts(projectId), {})
  const rows = feedbackTable(memoryTable())
  const scoped = createFeedbackService({ table: rows, readView: async () => { throw new Error('not read') }, knowsProject: id => id === projectId })
  assert.deepEqual(await scoped.counts(projectId), {})
  await rejects(scoped.counts('nope'), 'unknown-project', 404)
})
