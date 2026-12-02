/**
 * M13.1 (docs/features/onboarding.md): first-sight roadmap source, the blank
 * stored roadmap a Master proposal bootstraps from, and the onboarding kickoff.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { firstSightSource } from '../../src/core/first-sight.mjs'
import { newProjectRecord } from '../../src/core/store.mjs'
import { applyDbProposal, blankDoc, dbRoadmapProposal, docHash } from '../../src/features/master/db-roadmap.mjs'
import { ONBOARDING, isBlankBoard, masterKickoff } from '../../src/features/master/prompt.mjs'
import { roadmapProposal } from '../../src/features/master/propose.mjs'

const where = { commonDir: '/repo/.git', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }
const record = { projectId: 'p1', repoName: 'fresh', events: [] }
const M1 = {
  title: 'Get started', goal: 'First useful outcome.',
  tasks: [{ title: 'Scaffold', doneWhen: 'the app runs', depends: [] }, { title: 'CI', doneWhen: 'CI is green', depends: ['+1'] }],
}

test('first sight: no roadmap file (unborn or missing) is db; a file is git; a git failure keeps git', async () => {
  const fake = ({ files = {}, heads = {}, current = 'main' }) => ({
    readBaseFile: async (_, branch) => (files[branch] ? { commit: heads[branch], text: files[branch] } : null),
    baseHead: async (_, branch) => heads[branch] ?? null,
    currentBranch: async () => current,
  })
  // A file on main; commits on main without the file; main unborn.
  assert.equal(await firstSightSource(fake({ files: { main: '# R\n' }, heads: { main: 'c1' } }), where), 'git')
  assert.equal(await firstSightSource(fake({ heads: { main: 'c1' } }), where), 'db')
  assert.equal(await firstSightSource(fake({}), where), 'db')
  // main missing, HEAD on master: master's ROADMAP.md keeps git; no file there (or master unborn) is db.
  assert.equal(await firstSightSource(fake({ files: { master: '# R\n' }, heads: { master: 'c1' }, current: 'master' }), where), 'git')
  assert.equal(await firstSightSource(fake({ heads: { master: 'c1' }, current: 'master' }), where), 'db')
  assert.equal(await firstSightSource(fake({ current: 'master' }), where), 'db')
  assert.equal(await firstSightSource(fake({ current: 'HEAD@abc1234' }), where), 'git', 'detached HEAD keeps git')
  const warned = []
  assert.equal(await firstSightSource({ readBaseFile: async () => { throw new Error('timeout') } }, { ...where, logger: { warn: m => warned.push(m) } }), 'git')
  assert.match(warned[0], /keeping git mode: timeout/)
  assert.equal(await firstSightSource({}, where), 'git')
  assert.equal(await firstSightSource({ readBaseFile: async () => null }, where), 'git', 'a git module without baseHead keeps git')
})

test('newProjectRecord stores roadmapSource only for db', () => {
  const base = { projectId: 'p', commonDir: '/c', repoName: 'r', baseBranch: 'main', roadmapPath: 'ROADMAP.md' }
  assert.equal(newProjectRecord({ ...base, roadmapSource: 'db' }, 1).roadmapSource, 'db')
  assert.equal('roadmapSource' in newProjectRecord(base, 1), false)
  assert.equal('roadmapSource' in newProjectRecord({ ...base, roadmapSource: 'git' }, 1), false)
})

test('db proposal without a stored document drafts M1 on the blank roadmap at version 0', () => {
  const draft = dbRoadmapProposal({ doc: null, record, kind: 'milestone-add', input: M1, today: '2026-12-02', reserved: new Set() })
  assert.equal(draft.payload.baseVersion, 0)
  assert.equal(draft.payload.milestoneId, 'M1')
  assert.deepEqual(draft.payload.tasks.map(task => task.depends), [[], ['M1.1']])
  assert.equal(draft.fileHash, docHash(blankDoc(record)))
  assert.match(draft.diff, /\+## M1: Get started/)
  assert.throws(() => dbRoadmapProposal({ doc: null, record, kind: 'milestone-drop', input: { milestoneId: 'M1', reason: 'x' }, today: '2026-12-02', reserved: new Set() }), { code: 'proposal-invalid' })
})

test('applyDbProposal bootstraps version 1 from no document, recovers its own write, and is stale when a document appeared', async () => {
  const draft = dbRoadmapProposal({ doc: null, record, kind: 'milestone-add', input: M1, today: '2026-12-02', reserved: new Set() })
  const proposal = { kind: 'milestone-add', fileHash: draft.fileHash, afterHash: draft.afterHash }
  let stored = null
  const stale = async reason => { throw Object.assign(new Error(reason), { code: 'proposal-stale' }) }
  const args = { proposal, payload: draft.payload, record, readDoc: async () => stored, writeDoc: async (_, doc) => { stored = doc }, now: () => 42, stale }
  const first = await applyDbProposal(args)
  assert.deepEqual([first.resultVersion, first.written], [1, true])
  assert.equal(stored.version, 1)
  assert.equal(stored.title, 'fresh')
  assert.deepEqual(stored.milestones.map(m => [m.id, m.tasks.map(t => t.id)]), [['M1', ['M1.1', 'M1.2']]])
  const again = await applyDbProposal(args)
  assert.deepEqual([again.resultVersion, again.written], [1, false])

  stored = { ...blankDoc(record), version: 1, title: 'other' }
  await assert.rejects(applyDbProposal(args), { code: 'proposal-stale', message: /version 1, drafted on 0/ })
})

test('git proposal on an empty roadmap file at the tip creates M1; no commit at all is refused', () => {
  const draft = roadmapProposal({ file: { commit: 'c0', text: '' }, view: { milestones: [], removedTasks: [] }, kind: 'milestone-add', input: M1, now: () => 0 })
  assert.equal(draft.baseCommit, 'c0')
  assert.equal(draft.payload.milestoneId, 'M1')
  assert.match(draft.payload.commitSubject, /^roadmap: add M1 — Get started$/)
  assert.match(draft.diff, /\+# Roadmap\n\+\n\+## M1: Get started/)
  assert.throws(() => roadmapProposal({ file: null, view: {}, kind: 'milestone-add', input: M1, now: () => 0 }), { code: 'proposal-invalid', message: /no commit yet/ })
})

test('masterKickoff adds the onboarding walkthrough only for an empty board', () => {
  const plain = masterKickoff({ repoName: 'fresh' })
  assert.equal(plain.includes(ONBOARDING), false)
  const onboarding = masterKickoff({ repoName: 'fresh', empty: true })
  assert.ok(onboarding.startsWith(plain))
  assert.match(onboarding, /board is empty/)
  assert.match(onboarding, /master_propose_milestone_add/)
  assert.match(onboarding, /Confirm/)
  assert.match(onboarding, /M1/)
  assert.equal(isBlankBoard({ milestones: [], removedTasks: [] }), true)
  assert.equal(isBlankBoard(null), false)
  assert.equal(isBlankBoard({ milestones: [], removedTasks: [], errors: [{ code: 'roadmap-missing' }] }), true)
  assert.equal(isBlankBoard({ milestones: [], removedTasks: [], errors: [{ code: 'heading-invalid' }] }), false)
  assert.equal(isBlankBoard({ milestones: [{ id: 'M1' }], removedTasks: [] }), false)
  assert.equal(isBlankBoard({ milestones: [], removedTasks: [{ id: 'M1.1' }] }), false)
})
