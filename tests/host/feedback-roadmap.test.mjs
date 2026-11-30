/**
 * Host test: milestone feedback → follow-up task over real Git (plan Task 2).
 *
 * The real roadmap service reads ROADMAP.md from the fixture's `main`; the
 * feedback service prepares a draft, the test publishes it as a human would
 * (commit on a feature branch, then merge into `main`), and reconciliation
 * links the feedback to exactly one new claimable `todo`.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'
import { createFeedbackService } from '../../src/features/milestone-feedback/service.mjs'
import { parseRoadmap } from '../../src/core/parser.mjs'
import { createRoadmapService } from '../../src/core/service.mjs'
import { feedbackTable, memoryTable } from '../../src/core/store.mjs'

const ROADMAP = `# Roadmap: Feedback fixture

## M1: Foundation

### M1.1: CI setup
- Done when: pipeline green
- Depends: —

### M1.2: Schema
- Depends: —

## M2: Later

### M2.1: Reports
- Depends: —
`

const HUMAN = 'human'

/** Run git in `cwd`, trimmed stdout. */
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

const roots = []
after(async () => {
  for (const root of roots) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

/**
 * A fresh repository: `main` with ROADMAP.md and a linked worktree on
 * `feature`. M1 is completed through the real review flow (100%).
 */
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-feedback-'))
  roots.push(root)
  const main = path.join(root, 'repo')
  const feature = path.join(root, 'wt-feature')
  mkdirSync(main, { recursive: true })
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'config', 'user.name', 'Roadmap Test')
  git(main, 'config', 'user.email', 'roadmap@test.local')
  git(main, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(main, 'ROADMAP.md'), ROADMAP)
  git(main, 'add', '--', 'ROADMAP.md')
  git(main, 'commit', '-q', '-m', 'roadmap')
  git(main, 'worktree', 'add', '-q', '-b', 'feature', feature)

  const table = memoryTable()
  const rows = feedbackTable(memoryTable())
  const ctx = { root, main, feature, table, rows }
  Object.assign(ctx, open(ctx))
  ctx.projectId = await ctx.roadmap.projectForCwd(main)
  for (const taskId of ['M1.1', 'M1.2']) {
    const op = { sessionId: `s-${taskId}`, cwd: main, taskId }
    await ctx.roadmap.claim(op)
    await ctx.roadmap.submit({ ...op, text: 'done' })
    await ctx.roadmap.approve({ projectId: ctx.projectId, taskId })
  }
  return ctx
}

/** New roadmap and feedback services over the same tables (a restart). */
function open({ table, rows }) {
  const config = resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 })
  const roadmap = createRoadmapService({ table, config })
  let clock = 1_800_000_000_000
  let ids = rows.__ids ?? 0
  const feedback = createFeedbackService({
    table: rows,
    readView: projectId => roadmap.readView(projectId),
    now: () => (clock += 1),
    createId: () => `fb-${(rows.__ids = ids += 1)}`,
  })
  return { roadmap, feedback }
}

/** Insert `markdown` at the end of `milestoneId`'s section of `text`. */
function insertUnder(text, milestoneId, markdown) {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.startsWith(`## ${milestoneId}:`))
  assert.notEqual(start, -1, `milestone ${milestoneId} in roadmap`)
  let next = lines.findIndex((line, i) => i > start && /^## /.test(line))
  if (next === -1) next = lines.length
  let end = next
  while (end > start + 1 && lines[end - 1].trim() === '') end -= 1
  const rest = lines.slice(next)
  return [...lines.slice(0, end), '', ...markdown.replace(/\n$/, '').split('\n'), '', ...rest].join('\n')
}

/** Commit an edit of ROADMAP.md in `cwd` (a worktree) and return the commit. */
async function commitRoadmap(cwd, edit, message = 'roadmap: follow-up') {
  const file = path.join(cwd, 'ROADMAP.md')
  await fs.writeFile(file, edit(await fs.readFile(file, 'utf8')))
  git(cwd, 'add', '--', 'ROADMAP.md')
  git(cwd, 'commit', '-q', '-m', message)
  return git(cwd, 'rev-parse', 'HEAD')
}

/** The human's normal Git process: commit on `feature`, then merge into `main`. */
async function publishViaFeature(ctx, milestoneId, markdown) {
  git(ctx.feature, 'merge', '-q', '--ff-only', 'main')
  await commitRoadmap(ctx.feature, text => insertUnder(text, milestoneId, markdown))
  git(ctx.main, 'merge', '-q', '--ff-only', 'feature')
}

async function boardShape(ctx) {
  const view = await ctx.roadmap.readView(ctx.projectId)
  return view.milestones.map(m => ({ id: m.id, progress: m.progress, tasks: m.tasks.map(t => [t.id, t.status]) }))
}

async function claimable(ctx, sessionId = 'fresh-session') {
  return (await ctx.roadmap.status({ sessionId, cwd: ctx.main })).claimable
}

async function rejects(promise, code, status) {
  let caught
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof RoadmapError, `expected RoadmapError, got ${error}`)
    assert.equal(error.code, code, error.message)
    assert.equal(error.status, status)
    caught = error
    return true
  })
  return caught
}

test('convert in the source milestone: a 100% milestone gets exactly one claimable todo once published to main', async () => {
  const ctx = await fixture()
  const before = await boardShape(ctx)
  assert.deepEqual(before[0].progress, { done: 2, total: 2 })
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'CI is slow on large PRs.', category: 'bug' }, HUMAN)

  const prepared = await ctx.feedback.prepareConversion(ctx.projectId, item.id, {
    version: 1, title: 'Speed up CI', criteria: 'CI under 5 minutes\non a large PR',
  }, HUMAN)
  const head = git(ctx.main, 'rev-parse', 'main')
  assert.deepEqual(prepared.preview, {
    taskId: 'M1.3',
    baseCommit: head,
    destinationMilestoneId: 'M1',
    markdown: [
      '### M1.3: Speed up CI',
      '- Done when: CI under 5 minutes',
      '  on a large PR',
      '- Depends: —',
      `<!-- roadmap-feedback:${item.id} -->`,
      '',
    ].join('\n'),
  })
  assert.equal(prepared.feedback.status, 'pending')
  assert.equal(prepared.feedback.version, 2)
  assert.equal(prepared.feedback.text, 'CI is slow on large PRs.')
  assert.deepEqual(prepared.feedback.conversion, {
    destinationMilestoneId: 'M1', title: 'Speed up CI', criteria: 'CI under 5 minutes\non a large PR',
    taskId: 'M1.3', baseCommit: head, actor: HUMAN, createdAt: prepared.feedback.conversion.createdAt,
  })
  assert.equal(prepared.feedback.publication.state, 'awaiting-publication')
  assert.deepEqual(await boardShape(ctx), before, 'a draft never changes the board')

  // The change exists only on a feature branch: the board and the item wait.
  git(ctx.feature, 'merge', '-q', '--ff-only', 'main')
  await commitRoadmap(ctx.feature, text => insertUnder(text, 'M1', prepared.preview.markdown))
  const waiting = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(waiting.state, 'awaiting-publication')
  assert.equal(waiting.feedback.status, 'pending')
  assert.equal(waiting.feedback.version, 2)
  assert.deepEqual(await boardShape(ctx), before)

  // Published to the base branch: one new todo, the source task stays done.
  git(ctx.main, 'merge', '-q', '--ff-only', 'feature')
  const view = await ctx.roadmap.readView(ctx.projectId)
  const published = view.milestones[0].tasks.find(task => task.id === 'M1.3')
  assert.equal(published.doneWhen, 'CI under 5 minutes\non a large PR')
  assert.doesNotMatch(published.description, /roadmap-feedback|<!--/)
  assert.doesNotMatch(published.doneWhen, /roadmap-feedback|<!--/)

  const linked = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(linked.state, 'linked')
  assert.equal(linked.feedback.status, 'linked')
  assert.equal(linked.feedback.version, 3)
  assert.equal(linked.feedback.resolution.targetTaskId, 'M1.3')
  assert.equal(linked.feedback.text, 'CI is slow on large PRs.')
  assert.deepEqual(linked.feedback.target, { taskId: 'M1.3', title: 'Speed up CI', status: 'todo', milestoneId: 'M1' })

  const after = await boardShape(ctx)
  assert.deepEqual(after[0], { id: 'M1', progress: { done: 2, total: 3 }, tasks: [['M1.1', 'done'], ['M1.2', 'done'], ['M1.3', 'todo']] })
  assert.deepEqual(after[1], before[1], 'other milestones are unchanged')
  assert.deepEqual(await claimable(ctx), ['M1.3', 'M2.1'])

  // A retry after the resolution was recorded is idempotent.
  const again = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(again.state, 'linked')
  assert.equal(again.feedback.version, 3)
})

test('convert into another milestone: only the destination changes; list reconciles automatically', async () => {
  const ctx = await fixture()
  const before = await boardShape(ctx)
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Need a CSV export.' }, HUMAN)
  const prepared = await ctx.feedback.prepareConversion(ctx.projectId, item.id, {
    version: 1, destinationMilestoneId: 'M2', title: 'CSV export', criteria: 'export works',
  }, HUMAN)
  assert.equal(prepared.preview.taskId, 'M2.2')
  assert.equal(prepared.preview.destinationMilestoneId, 'M2')

  const [listedWaiting] = await ctx.feedback.list(ctx.projectId, 'M1')
  assert.equal(listedWaiting.publication.state, 'awaiting-publication')
  assert.deepEqual(listedWaiting.preview, prepared.preview)

  await publishViaFeature(ctx, 'M2', prepared.preview.markdown)
  const [listed] = await ctx.feedback.list(ctx.projectId, 'M1')
  assert.equal(listed.status, 'linked', 'listing the inbox reconciles a published conversion')
  assert.equal(listed.resolution.targetTaskId, 'M2.2')
  assert.equal(listed.milestoneId, 'M1', 'the item stays in its source inbox')
  assert.deepEqual(listed.target, { taskId: 'M2.2', title: 'CSV export', status: 'todo', milestoneId: 'M2' })
  assert.deepEqual(await ctx.feedback.list(ctx.projectId, 'M2'), [])

  const after = await boardShape(ctx)
  assert.deepEqual(after[0], before[0], 'the source milestone stays at 100%')
  assert.deepEqual(after[1].progress, { done: 0, total: 2 })
  assert.deepEqual(await claimable(ctx), ['M2.1', 'M2.2'])
})

test('repeat preparation returns the same draft; drafts reserve their task ids', async () => {
  const ctx = await fixture()
  const a = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'a' }, HUMAN)
  const b = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'b' }, HUMAN)
  const input = { version: 1, title: 'Follow up A', criteria: 'A done' }
  const first = await ctx.feedback.prepareConversion(ctx.projectId, a.id, input, HUMAN)
  const second = await ctx.feedback.prepareConversion(ctx.projectId, a.id, input, HUMAN)
  assert.deepEqual(second.preview, first.preview, 'a retry with the original version returns the same draft')
  assert.equal(second.feedback.version, 2)
  const third = await ctx.feedback.prepareConversion(ctx.projectId, a.id, { ...input, version: 2, title: '  Follow up A  ' }, HUMAN)
  assert.deepEqual(third.preview, first.preview, 'a retry with the current version returns the same draft')
  assert.equal(third.feedback.version, 2)

  const different = await rejects(ctx.feedback.prepareConversion(ctx.projectId, a.id, { ...input, version: 2, title: 'Other' }, HUMAN), 'feedback-conflict', 409)
  assert.equal(different.details.feedback.conversion.taskId, 'M1.3')

  const other = await ctx.feedback.prepareConversion(ctx.projectId, b.id, { version: 1, title: 'Follow up B', criteria: 'B done' }, HUMAN)
  assert.equal(other.preview.taskId, 'M1.4', 'M1.3 is reserved by the pending draft of a')
  assert.equal((await ctx.feedback.list(ctx.projectId, 'M1')).length, 2)
})

test('restart after publish but before reconciliation reuses the persisted draft', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Interrupted.' }, HUMAN)
  const prepared = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Resume', criteria: 'resumed' }, HUMAN)
  await publishViaFeature(ctx, 'M1', prepared.preview.markdown)
  ctx.roadmap.close()

  // A new process: new services over the same tables.
  const restarted = { ...ctx, ...open(ctx) }
  const repeat = await restarted.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Resume', criteria: 'resumed' }, HUMAN)
  assert.deepEqual(repeat.preview, prepared.preview, 'never a second draft')
  const linked = await restarted.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(linked.state, 'linked')
  assert.equal(linked.feedback.resolution.targetTaskId, 'M1.3')
  await rejects(restarted.feedback.prepareConversion(ctx.projectId, item.id, { version: 3, title: 'Resume', criteria: 'resumed' }, HUMAN), 'feedback-conflict', 409)

  const view = await restarted.roadmap.readView(ctx.projectId)
  assert.deepEqual(view.milestones[0].tasks.map(task => task.id), ['M1.1', 'M1.2', 'M1.3'])
  assert.equal(view.feedbackMarkers.filter(marker => marker.feedbackId === item.id).length, 1)
  assert.deepEqual(await claimable(restarted), ['M1.3', 'M2.1'])
  restarted.roadmap.close()
})

test('a task id collision is reported, and only then can the draft be regenerated against the latest base', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Collide.' }, HUMAN)
  const prepared = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Mine', criteria: 'mine done' }, HUMAN)
  assert.equal(prepared.preview.taskId, 'M1.3')
  await rejects(ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 2, regenerate: true }, HUMAN), 'feedback-conflict', 409)

  // Someone else publishes their own M1.3 first.
  await commitRoadmap(ctx.main, text => insertUnder(text, 'M1', '### M1.3: Theirs\n- Depends: —\n'), 'their task')
  const collision = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(collision.state, 'conflict')
  assert.equal(collision.conflict.kind, 'collision')
  assert.match(collision.conflict.message, /M1\.3/)
  assert.equal(collision.feedback.status, 'pending')
  assert.equal(collision.feedback.publication.state, 'conflict')

  await rejects(ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, regenerate: true }, HUMAN), 'feedback-conflict', 409)
  const regenerated = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 2, regenerate: true }, HUMAN)
  const head = git(ctx.main, 'rev-parse', 'main')
  assert.equal(regenerated.preview.taskId, 'M1.4')
  assert.equal(regenerated.preview.baseCommit, head)
  assert.match(regenerated.preview.markdown, /^### M1\.4: Mine\n- Done when: mine done\n/)
  assert.equal(regenerated.feedback.version, 3)

  await publishViaFeature(ctx, 'M1', regenerated.preview.markdown)
  const linked = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(linked.state, 'linked')
  assert.equal(linked.feedback.resolution.targetTaskId, 'M1.4')
  assert.deepEqual((await boardShape(ctx))[0].tasks, [['M1.1', 'done'], ['M1.2', 'done'], ['M1.3', 'todo'], ['M1.4', 'todo']])
})

test('link and close are rejected while a conversion is pending', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Locked.' }, HUMAN)
  await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Lock', criteria: 'locked' }, HUMAN)
  const link = await rejects(ctx.feedback.resolve(ctx.projectId, item.id, { version: 2, targetTaskId: 'M2.1' }, HUMAN), 'feedback-conflict', 409)
  assert.equal(link.details.feedback.conversion.taskId, 'M1.3')
  await rejects(ctx.feedback.resolve(ctx.projectId, item.id, { version: 2, reason: 'never mind' }, HUMAN), 'feedback-conflict', 409)
  const [still] = await ctx.feedback.list(ctx.projectId, 'M1')
  assert.equal(still.status, 'pending')
  assert.equal(still.version, 2)
})

test('a duplicated or misplaced marker is a conflict and never resolves', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Twice.' }, HUMAN)
  const prepared = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Once', criteria: 'once' }, HUMAN)
  const marker = `<!-- roadmap-feedback:${item.id} -->`

  // Wrong task: the marker sits in M2.1.
  await commitRoadmap(ctx.main, text => text.replace('### M2.1: Reports\n- Depends: —\n', `### M2.1: Reports\n- Depends: —\n${marker}\n`))
  const misplaced = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(misplaced.state, 'conflict')
  assert.equal(misplaced.conflict.kind, 'misplaced-marker')

  // Published, but the marker also remains in M2.1: duplicate.
  await commitRoadmap(ctx.main, text => insertUnder(text, 'M1', prepared.preview.markdown))
  const duplicate = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(duplicate.state, 'conflict')
  assert.equal(duplicate.conflict.kind, 'duplicate-marker')
  const [listed] = await ctx.feedback.list(ctx.projectId, 'M1')
  assert.equal(listed.status, 'pending')
  assert.equal(listed.publication.state, 'conflict')
  await rejects(ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 2, regenerate: true }, HUMAN), 'feedback-conflict', 409)

  // The human removes the stray marker: reconciliation links.
  await commitRoadmap(ctx.main, text => text.replace(`### M2.1: Reports\n- Depends: —\n${marker}\n`, '### M2.1: Reports\n- Depends: —\n'))
  assert.equal((await ctx.feedback.reconcileConversion(ctx.projectId, item.id)).state, 'linked')
})

test('the reserved task published under the wrong milestone is a conflict', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Wrong place.' }, HUMAN)
  const prepared = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Here', criteria: 'here' }, HUMAN)
  await commitRoadmap(ctx.main, text => insertUnder(text, 'M2', prepared.preview.markdown))
  const result = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(result.state, 'conflict')
  assert.equal(result.conflict.kind, 'misplaced-marker')
  assert.equal(result.feedback.status, 'pending')
})

test('preparation validates title, criteria and destination', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Validate.' }, HUMAN)
  const bad = [
    { title: '', criteria: 'x' },
    { title: 'two\nlines', criteria: 'x' },
    { title: 'ok', criteria: '  \n ' },
    { title: 'ok' },
    { title: 'has <!-- comment', criteria: 'x' },
    { title: 'ok', criteria: 'closes -->' },
    { title: 'ok', criteria: 'roadmap-feedback:fb-9' },
    { title: 'ok', criteria: 'line\n- Depends: M2.1' },
    { title: 'ok', criteria: 'line\n### M1.9: Sneaky' },
    { title: 'trailing ##', criteria: 'x' },
  ]
  for (const input of bad) {
    await rejects(ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, ...input }, HUMAN), 'invalid-feedback', 400)
  }
  await rejects(ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, destinationMilestoneId: 'M9', title: 'ok', criteria: 'x' }, HUMAN), 'unknown-milestone', 404)
  await rejects(ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 7, title: 'ok', criteria: 'x' }, HUMAN), 'feedback-conflict', 409)
  await rejects(ctx.feedback.prepareConversion(ctx.projectId, 'fb-404', { version: 1, title: 'ok', criteria: 'x' }, HUMAN), 'unknown-feedback', 404)
  const [still] = await ctx.feedback.list(ctx.projectId, 'M1')
  assert.equal(still.version, 1)
  assert.equal(still.conversion ?? null, null)

  const closed = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Closed.' }, HUMAN)
  await ctx.feedback.resolve(ctx.projectId, closed.id, { version: 1, reason: 'done' }, HUMAN)
  await rejects(ctx.feedback.prepareConversion(ctx.projectId, closed.id, { version: 2, title: 'ok', criteria: 'x' }, HUMAN), 'feedback-conflict', 409)
  await rejects(ctx.feedback.reconcileConversion(ctx.projectId, item.id), 'feedback-conflict', 409)
})

test('the generated Markdown parses as exactly the prepared task when appended under its milestone', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Parse.' }, HUMAN)
  const { preview } = await ctx.feedback.prepareConversion(ctx.projectId, item.id, {
    version: 1, title: 'Use `code` and **bold**', criteria: '  first  \n\n  second with `tick`\n',
  }, HUMAN)
  const parsed = parseRoadmap(insertUnder(ROADMAP, 'M1', preview.markdown))
  assert.deepEqual(parsed.errors, [])
  const task = parsed.milestones[0].tasks.at(-1)
  assert.equal(task.id, 'M1.3')
  assert.equal(task.title, 'Use `code` and **bold**')
  assert.equal(task.doneWhen, 'first\nsecond with `tick`')
  assert.deepEqual(task.depends, [])
  assert.equal(task.description, '')
  assert.deepEqual(parsed.feedbackMarkers, [{ feedbackId: item.id, milestoneId: 'M1', taskId: 'M1.3', line: task.line + 4 }])
})

test('cancel before publication releases the draft: link, close and a new preparation work again', async () => {
  const ctx = await fixture()
  const before = await boardShape(ctx)
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Changed my mind.' }, HUMAN)
  await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Maybe', criteria: 'maybe' }, HUMAN)
  await rejects(ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 1 }, HUMAN), 'feedback-conflict', 409)
  const cancelled = await ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 2 }, HUMAN)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelled.feedback.status, 'pending')
  assert.equal(cancelled.feedback.version, 3)
  assert.equal(cancelled.feedback.conversion, null)
  assert.equal(cancelled.feedback.preview, undefined)
  assert.deepEqual(await boardShape(ctx), before)
  await rejects(ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 3 }, HUMAN), 'feedback-conflict', 409)
  await rejects(ctx.feedback.reconcileConversion(ctx.projectId, item.id), 'feedback-conflict', 409)

  const again = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 3, destinationMilestoneId: 'M2', title: 'Other', criteria: 'other' }, HUMAN)
  assert.equal(again.preview.taskId, 'M2.2')
  await ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 4 }, HUMAN)
  const closed = await ctx.feedback.resolve(ctx.projectId, item.id, { version: 5, reason: 'not needed' }, HUMAN)
  assert.equal(closed.status, 'closed')
})

test('cancel after the marker reached the base branch links instead of cancelling', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Too late.' }, HUMAN)
  const { preview } = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Late', criteria: 'late' }, HUMAN)
  await publishViaFeature(ctx, 'M1', preview.markdown)
  const result = await ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 2 }, HUMAN)
  assert.equal(result.state, 'linked')
  assert.equal(result.feedback.status, 'linked')
  assert.equal(result.feedback.resolution.targetTaskId, 'M1.3')
  assert.deepEqual(await claimable(ctx), ['M1.3', 'M2.1'])
})

test('cancel while a marker is on the base branch in the wrong place is a conflict', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Stray.' }, HUMAN)
  await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Stray', criteria: 'stray' }, HUMAN)
  await commitRoadmap(ctx.main, text => text.replace('### M2.1: Reports\n- Depends: —\n', `### M2.1: Reports\n- Depends: —\n<!-- roadmap-feedback:${item.id} -->\n`))
  const error = await rejects(ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 2 }, HUMAN), 'feedback-conflict', 409)
  assert.match(error.message, /misplaced-marker|M2\.1/)
  assert.ok(error.details.feedback.conversion)
})

test('cancel after the destination milestone was removed', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Gone.' }, HUMAN)
  await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, destinationMilestoneId: 'M2', title: 'Gone', criteria: 'gone' }, HUMAN)
  await commitRoadmap(ctx.main, text => text.replace(/## M2: Later[\s\S]*$/, ''))
  const [listed] = await ctx.feedback.list(ctx.projectId, 'M1')
  assert.equal(listed.publication.state, 'awaiting-publication')
  const result = await ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 2 }, HUMAN)
  assert.equal(result.state, 'cancelled')
  assert.equal(result.feedback.conversion, null)
})

test('a collision explains the marker fix; adding the marker to the published task links it without a second task', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Forgot the marker.' }, HUMAN)
  const { preview } = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Unmarked', criteria: 'unmarked' }, HUMAN)
  const markerLine = `<!-- roadmap-feedback:${item.id} -->`
  const unmarked = preview.markdown.replace(`${markerLine}\n`, '')
  await publishViaFeature(ctx, 'M1', unmarked)

  const collision = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(collision.state, 'conflict')
  assert.equal(collision.conflict.kind, 'collision')
  assert.equal(collision.conflict.marker, markerLine)
  assert.equal(collision.conflict.likelySame, true)
  assert.ok(collision.conflict.message.includes(markerLine))
  assert.match(collision.conflict.message, /regenerate/)

  await commitRoadmap(ctx.main, text => text.replace('- Done when: unmarked\n- Depends: —\n', `- Done when: unmarked\n- Depends: —\n${markerLine}\n`))
  const linked = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(linked.state, 'linked')
  assert.equal(linked.feedback.resolution.targetTaskId, 'M1.3')
  assert.deepEqual((await boardShape(ctx))[0].tasks.map(([id]) => id), ['M1.1', 'M1.2', 'M1.3'])
})

test('a collision with an unrelated task is not flagged as likely the same', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Taken.' }, HUMAN)
  await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Mine', criteria: 'mine' }, HUMAN)
  await commitRoadmap(ctx.main, text => insertUnder(text, 'M1', '### M1.3: Theirs\n- Depends: —\n'))
  const result = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(result.conflict.kind, 'collision')
  assert.equal(result.conflict.likelySame, false)
})

test('the reserved id published twice is a duplicate-task conflict', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Twice.' }, HUMAN)
  const { preview } = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Dup', criteria: 'dup' }, HUMAN)
  await publishViaFeature(ctx, 'M1', `${preview.markdown}\n### M1.3: Someone else\n- Depends: —\n`)
  const result = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(result.state, 'conflict')
  assert.equal(result.conflict.kind, 'duplicate-task')
  assert.equal(result.feedback.status, 'pending')
})

test('a marker under a duplicate heading of the reserved id says so and how to recover', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Shadowed.' }, HUMAN)
  const { preview } = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Shadow', criteria: 'shadow' }, HUMAN)
  await publishViaFeature(ctx, 'M1', `### M1.3: Someone else\n- Depends: —\n\n${preview.markdown}`)
  const result = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(result.conflict.kind, 'misplaced-marker')
  assert.match(result.conflict.message, /duplicate heading of M1\.3/)
  assert.match(result.conflict.message, /regenerate|unique/)
})

test('a cancelled task id stays reserved: a stale block merged later is a conflict, never a link', async () => {
  const ctx = await fixture()
  const item = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Stale.' }, HUMAN)
  const other = await ctx.feedback.add(ctx.projectId, { milestoneId: 'M1', text: 'Other.' }, HUMAN)
  const first = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 1, title: 'Old idea', criteria: 'old' }, HUMAN)
  assert.equal(first.preview.taskId, 'M1.3')
  // The block is committed on a feature branch only, then the draft is cancelled.
  git(ctx.feature, 'merge', '-q', '--ff-only', 'main')
  await commitRoadmap(ctx.feature, text => insertUnder(text, 'M1', first.preview.markdown))
  const cancelled = await ctx.feedback.cancelConversion(ctx.projectId, item.id, { version: 2 }, HUMAN)
  assert.equal(cancelled.state, 'cancelled')
  assert.deepEqual(cancelled.feedback.retiredTaskIds, ['M1.3'])

  const fresh = await ctx.feedback.prepareConversion(ctx.projectId, other.id, { version: 1, title: 'Other', criteria: 'other' }, HUMAN)
  assert.equal(fresh.preview.taskId, 'M1.4', 'another item never gets the cancelled id')
  const again = await ctx.feedback.prepareConversion(ctx.projectId, item.id, { version: 3, title: 'New idea', criteria: 'new' }, HUMAN)
  assert.equal(again.preview.taskId, 'M1.5')

  git(ctx.main, 'merge', '-q', '--ff-only', 'feature')
  const result = await ctx.feedback.reconcileConversion(ctx.projectId, item.id)
  assert.equal(result.state, 'conflict')
  assert.equal(result.conflict.kind, 'misplaced-marker')
  assert.match(result.conflict.message, /M1\.3/)
  assert.equal(result.feedback.status, 'pending')
  assert.deepEqual(result.feedback.retiredTaskIds, ['M1.3'])
})
