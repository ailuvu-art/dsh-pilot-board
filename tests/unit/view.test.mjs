// BoardView derivation split out of the kernel (M12.2; docs/features/roadmap-store.md §1.3, §2.5).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decorateView, deriveView, needsUnmerged, sourceOf } from '../../src/core/view.mjs'
import { docToParsed, emptyRoadmapDoc, addMilestoneDoc, addTaskDoc } from '../../src/core/roadmap-doc.mjs'

const base = { projectId: 'p', commonDir: '/r/.git', repoName: 'repo', baseBranch: 'main', roadmapPath: 'ROADMAP.md', events: [], updatedAt: 10 }
const parsed = { title: 'T', milestones: [{ id: 'M1', title: 'One', description: '', dropped: null, tasks: [{ id: 'M1.1', title: 'A', description: '', doneWhen: null, depends: [] }] }], errors: [] }

test('project view: git defaults, db version, config version', () => {
  const git = deriveView(parsed, base)
  assert.deepEqual([git.project.roadmapSource, git.project.roadmapVersion, git.project.configVersion], ['git', null, 1])
  const db = deriveView(parsed, { ...base, roadmapSource: 'db', configVersion: 4 }, { roadmapVersion: 7, docUpdatedAt: 99 })
  assert.deepEqual([db.project.roadmapSource, db.project.roadmapVersion, db.project.configVersion, db.updatedAt], ['db', 7, 4, 99])
  assert.equal(deriveView(parsed, { ...base, roadmapSource: 'db' }).project.roadmapVersion, 0)
  assert.equal(sourceOf(undefined), 'git')
})

test('decorateView: base commit only in git mode; db missing message replaces the git wording', () => {
  const git = decorateView(deriveView(parsed, base), { record: base, commit: 'abc' })
  assert.equal(git.project.baseCommit, 'abc')
  const record = { ...base, roadmapSource: 'db' }
  const missing = decorateView(deriveView(parsed, record), { record, commit: 'abc', missing: true, missingMessage: 'No stored roadmap in database for repo; import ROADMAP.md or create a milestone.' })
  assert.equal(missing.project.baseCommit, null)
  assert.deepEqual(missing.milestones, [])
  assert.deepEqual(missing.errors[0], { code: 'roadmap-missing', message: 'No stored roadmap in database for repo; import ROADMAP.md or create a milestone.' })
  const gitMissing = decorateView(deriveView(parsed, base), { record: base, missing: true })
  assert.equal(gitMissing.errors[0].message, 'No ROADMAP.md on branch main.')
})

test('a stored document projects onto the same view as its tasks, with orphan ledger rows removed', () => {
  let doc = emptyRoadmapDoc({ projectId: 'p', title: 'Stored', now: 1 })
  doc = addMilestoneDoc(doc, { title: 'One' }).doc
  doc = addTaskDoc(doc, 'M1', { title: 'A', doneWhen: 'ok' }).doc
  const record = { ...base, roadmapSource: 'db', events: [{ seq: 1, taskId: 'M9.1', kind: 'claim', actor: 'agent', sessionId: 's', at: 1 }] }
  const view = deriveView(docToParsed(doc), record, { roadmapVersion: 1 })
  assert.deepEqual(view.milestones.map(m => [m.id, m.tasks.map(t => [t.id, t.doneWhen, t.status])]), [['M1', [['M1.1', 'ok', 'todo']]]])
  assert.deepEqual(view.removedTasks.map(t => [t.id, t.status]), [['M9.1', 'in_progress']])
  assert.match(view.errors[0].message, /no longer in the stored roadmap/)
})

test('needsUnmerged: only a done task on its own branch asks git', () => {
  const claim = { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 's', branch: 'task/x', at: 1 }
  const done = [claim, { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 's', text: 'x', at: 2 }, { seq: 3, taskId: 'M1.1', kind: 'approve', actor: 'human', at: 3 }]
  const states = events => new Map([['M1.1', { status: events.length === 3 ? 'done' : 'in_progress', claim: null, lastClaimant: 's', events }]])
  assert.equal(needsUnmerged(states([claim]), base), false)
  assert.equal(needsUnmerged(states(done), base), true)
  assert.equal(needsUnmerged(states(done.map(e => (e.kind === 'claim' ? { ...e, branch: 'main' } : e))), base), false)
})

test('a hydrated review task hides its synthetic claim and keeps the branch provenance', () => {
  const events = [
    { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'synced:M1.1', synced: true, branch: 'task/remote', at: 5 },
    { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 'synced:M1.1', text: 'Ready', at: 6 },
  ]
  const view = deriveView(parsed, { ...base, roadmapSource: 'db', events })
  const task = view.milestones[0].tasks[0]
  assert.equal(task.status, 'review')
  assert.equal(task.claim, null, 'a synced:<taskId> session is not a claimable local claim')
  assert.equal(task.chatSessionIds.length, 0)
  assert.deepEqual(task.target, { branch: 'task/remote', worktree: null, synced: true })
})
