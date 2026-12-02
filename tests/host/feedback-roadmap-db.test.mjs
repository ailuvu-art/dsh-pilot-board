/**
 * Host test: milestone feedback follow-ups on a stored (db) roadmap (M12.3;
 * docs/features/roadmap-store.md §1.4, §7.1). Prepare writes the task into
 * the document and links the item in one call; reconcile (and list) repair
 * each crash point in the documented order.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { feedbackTable, memoryRoadmapTable, memoryTable } from '../../src/core/store.mjs'
import { createFeedbackService } from '../../src/features/milestone-feedback/service.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const ROADMAP = `# Roadmap: Feedback db fixture

## M1: Foundation

### M1.1: CI setup
- Done when: pipeline green
- Depends: —

## M2: Later

### M2.1: Reports
- Depends: —
`

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
let counter = 0
before(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-feedback-db-')) })
after(async () => { if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }) })

/** Roadmap + feedback services over `tables`; calling it again is a Host restart. */
function open(tables, { shared = true, failWrite = null } = {}) {
  const roadmap = createRoadmapService({ table: tables.table, roadmaps: tables.roadmaps, reservationsOf: id => tables.rows.list(id), config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 }) })
  let ids = tables.ids ?? 0
  const feedback = createFeedbackService({
    table: tables.rows,
    readView: id => roadmap.readView(id),
    createId: () => `fb-${(tables.ids = ids += 1)}`,
    ...(shared ? { serialize: roadmap.serialize } : {}),
    roadmaps: {
      read: roadmap.readRoadmapDoc,
      write: async (id, doc) => { if (failWrite?.()) throw new Error('injected document write failure'); return roadmap.writeRoadmapDoc(id, doc) },
      publish: id => roadmap.refresh(id, { force: true }),
    },
  })
  return { roadmap, feedback }
}

async function setup() {
  counter += 1
  const repo = path.join(root, `repo${counter}`)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  git(repo, 'add', '--', 'ROADMAP.md')
  git(repo, 'commit', '-q', '-m', 'roadmap')
  const tables = { table: memoryTable(), roadmaps: memoryRoadmapTable(), rows: feedbackTable(memoryTable()) }
  const services = open(tables)
  const projectId = await services.roadmap.projectForCwd(repo)
  await services.roadmap.roadmapSetSource(projectId, { source: 'db', baseConfigVersion: 1 })
  const add = (text = 'Needs a follow-up') => services.feedback.add(projectId, { milestoneId: 'M1', text }, 'human')
  const doc = () => services.roadmap.readRoadmapDoc(projectId)
  const taskOf = async id => (await doc()).milestones.flatMap(m => m.tasks.map(t => ({ ...t, milestoneId: m.id }))).find(t => t.id === id)
  return { repo, tables, projectId, add, doc, taskOf, ...services }
}

test('prepare in db mode inserts the task with its feedbackId and links the item in place', async () => {
  const f = await setup()
  const item = await f.add()
  const before = await f.doc()
  const frames = []
  const off = f.roadmap.subscribe(f.projectId, view => frames.push(view))
  const answer = await f.feedback.prepareConversion(f.projectId, item.id, { version: item.version, title: 'Fix it', criteria: 'it is fixed\nand tested' }, 'human')
  off()
  assert.equal(answer.state, 'linked')
  assert.equal(answer.feedback.status, 'linked')
  assert.equal(answer.feedback.resolution.targetTaskId, 'M1.2')
  assert.equal(answer.feedbackVersion, item.version + 2)
  assert.equal(answer.roadmapVersion, before.version + 1)
  assert.deepEqual(answer.task, { id: 'M1.2', title: 'Fix it', description: '', doneWhen: 'it is fixed\nand tested', depends: [], feedbackId: item.id })
  const task = await f.taskOf('M1.2')
  assert.equal(task.feedbackId, item.id)
  assert.equal(task.milestoneId, 'M1')
  assert.equal(answer.feedback.targetAvailable, true)
  assert.equal(answer.feedback.target.status, 'todo')
  // The open boards got the new task without a reload.
  assert.ok(frames.some(view => view.milestones[0].tasks.some(t => t.id === 'M1.2')))
  // Restart: the link and the task survive.
  const again = open(f.tables)
  const listed = await again.feedback.list(f.projectId, 'M1')
  assert.equal(listed[0].status, 'linked')
  assert.equal((await again.roadmap.readView(f.projectId)).milestones[0].tasks.at(-1).id, 'M1.2')
})

test('crash after the draft save: the next list inserts the task and links it on the project slot', async () => {
  const f = await setup()
  const item = await f.add()
  let failing = true
  const broken = open(f.tables, { failWrite: () => failing })
  await assert.rejects(broken.feedback.prepareConversion(f.projectId, item.id, { version: item.version, title: 'Fix it', criteria: 'done' }, 'human'), /injected/)
  const row = await f.tables.rows.get(f.projectId, item.id)
  assert.equal(row.status, 'pending')
  assert.equal(row.conversion.taskId, 'M1.2')
  assert.equal(await f.taskOf('M1.2'), undefined)
  failing = false
  const listed = await f.feedback.list(f.projectId, 'M1')
  assert.equal(listed[0].status, 'linked')
  assert.equal((await f.taskOf('M1.2')).feedbackId, item.id)
})

test('crash after the document write: reconcile links without a second task; cancel links instead', async () => {
  for (const repair of ['reconcile', 'cancel']) {
    const f = await setup()
    const item = await f.add()
    const prepared = await f.feedback.prepareConversion(f.projectId, item.id, { version: item.version, title: 'Fix it', criteria: 'done' }, 'human')
    // Roll the item back to its prepared state, as if step 3 never ran.
    const row = await f.tables.rows.get(f.projectId, item.id)
    await f.tables.rows.put({ ...row, version: row.version - 1, status: 'pending', resolution: null })
    const version = (await f.doc()).version
    const answer = repair === 'reconcile'
      ? await f.feedback.reconcileConversion(f.projectId, item.id)
      : await f.feedback.cancelConversion(f.projectId, item.id, { version: row.version - 1 })
    assert.equal(answer.state, 'linked', repair)
    assert.equal((await f.doc()).version, version, repair)
    assert.equal((await f.doc()).milestones[0].tasks.filter(t => t.feedbackId === item.id).length, 1, repair)
    assert.equal(prepared.task.id, 'M1.2')
  }
})

/** A prepared (unlinked) draft for M1 at task id M1.2, written straight to the row table. */
async function draft(f, { taskId = 'M1.2', destinationMilestoneId = 'M1' } = {}) {
  const item = await f.add()
  const row = { ...item, version: item.version + 1, conversion: { destinationMilestoneId, title: 'Fix it', criteria: 'done', taskId, baseCommit: null, actor: 'human', createdAt: 1 } }
  await f.tables.rows.put(row)
  return row
}

/** Edit the stored document through the board routes' service methods. */
async function addTask(f, milestoneId, input) {
  return f.roadmap.roadmapAddTask(f.projectId, milestoneId, { baseVersion: (await f.doc()).version, ...input })
}

test('reconcile rules: duplicate-marker, misplaced-marker, removed destination, collision', async () => {
  // Duplicate feedbackId cannot be written through validateDoc, so plant it directly (a pre-M12.2 document).
  const f = await setup()
  const dup = await draft(f)
  const doc = await f.doc()
  const planted = structuredClone(doc)
  planted.milestones[0].tasks.push({ id: 'M1.7', title: 'a', description: '', doneWhen: null, depends: [], feedbackId: dup.id })
  planted.milestones[1].tasks.push({ id: 'M2.7', title: 'b', description: '', doneWhen: null, depends: [], feedbackId: dup.id })
  await f.tables.roadmaps.put(f.projectId, { ...planted, version: doc.version + 1 })
  let answer = await f.feedback.reconcileConversion(f.projectId, dup.id)
  assert.equal(answer.state, 'conflict')
  assert.equal(answer.conflict.kind, 'duplicate-marker')
  assert.match(answer.conflict.message, /tasks M1.7, M2.7/)

  const g = await setup()
  const misplaced = await draft(g)
  await addTask(g, 'M2', { title: 'Elsewhere' })
  const stored = await g.doc()
  const moved = structuredClone(stored)
  moved.milestones[1].tasks.at(-1).feedbackId = misplaced.id
  await g.tables.roadmaps.put(g.projectId, { ...moved, version: stored.version + 1 })
  answer = await g.feedback.reconcileConversion(g.projectId, misplaced.id)
  assert.equal(answer.conflict.kind, 'misplaced-marker')
  await assert.rejects(g.feedback.cancelConversion(g.projectId, misplaced.id, { version: misplaced.version }), { code: 'feedback-conflict' })

  const h = await setup()
  const gone = await draft(h, { taskId: 'M3.1', destinationMilestoneId: 'M3' })
  answer = await h.feedback.reconcileConversion(h.projectId, gone.id)
  assert.equal(answer.conflict.kind, 'misplaced-marker')
  assert.match(answer.conflict.message, /M3 was removed/)
  const cancelled = await h.feedback.cancelConversion(h.projectId, gone.id, { version: gone.version })
  assert.equal(cancelled.state, 'cancelled')

  const k = await setup()
  const collide = await draft(k)
  // The board refuses a reserved id, so the unrelated task is planted (an import or older write).
  await assert.rejects(addTask(k, 'M1', { id: 'M1.2', title: 'Unrelated' }), { code: 'duplicate-roadmap-id' })
  const plain = await k.doc()
  const held = structuredClone(plain)
  held.milestones[0].tasks.push({ id: 'M1.2', title: 'Unrelated', description: '', doneWhen: null, depends: [], feedbackId: null })
  await k.tables.roadmaps.put(k.projectId, { ...held, version: plain.version + 1 })
  const version = (await k.doc()).version
  answer = await k.feedback.reconcileConversion(k.projectId, collide.id)
  assert.equal(answer.conflict.kind, 'collision')
  assert.equal((await k.doc()).version, version)
  // Regenerate allocates a free id and, in db mode, inserts and links at once.
  const regenerated = await k.feedback.prepareConversion(k.projectId, collide.id, { version: collide.version, regenerate: true }, 'human')
  assert.equal(regenerated.state, 'linked')
  assert.equal(regenerated.feedback.resolution.targetTaskId, 'M1.3')
  assert.equal((await k.taskOf('M1.3')).feedbackId, collide.id)
})

test('the board allocates past feedback reservations, and two concurrent feedback writes on the shared slot both land', async () => {
  const f = await setup()
  const row = await draft(f, { taskId: 'M1.5' })
  const created = await addTask(f, 'M1', { title: 'Board task' })
  assert.equal(created.task.id, 'M1.6')
  // Concurrent: two feedback writes on one slot never interleave (both document writes land, in order).
  const item = await f.add('second')
  const base = (await f.doc()).version
  const [prepared, edited] = await Promise.all([
    f.feedback.prepareConversion(f.projectId, item.id, { version: item.version, title: 'Other', criteria: 'x' }, 'human'),
    f.feedback.reconcileConversion(f.projectId, row.id),
  ])
  assert.equal(prepared.state, 'linked')
  assert.equal(edited.state, 'linked')
  assert.equal((await f.doc()).version, base + 2)
})

test('git mode keeps the manual publication flow', async () => {
  const f = await setup()
  const view = await f.roadmap.readView(f.projectId)
  await f.roadmap.roadmapSetSource(f.projectId, { source: 'git', baseConfigVersion: view.project.configVersion })
  const item = await f.add()
  const answer = await f.feedback.prepareConversion(f.projectId, item.id, { version: item.version, title: 'Fix it', criteria: 'done' }, 'human')
  assert.equal(answer.state, undefined)
  assert.match(answer.preview.markdown, /### M1\.2: Fix it/)
  assert.equal(answer.feedback.status, 'pending')
})
