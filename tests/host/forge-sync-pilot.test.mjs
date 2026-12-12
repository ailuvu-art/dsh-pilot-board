/** Milestone-pilot forge actions and origin-mode merge guards, over real Git and HTTP. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BASE_PATH, createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryChangeRequestsTable, memoryPilotsTable, memoryTable } from '../../src/core/store.mjs'
import { pilotConfirmationToken } from '../../src/features/pilot/model.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const BRANCH = 'pilot/m1-ship'
const URL = 'https://github.com/o/r/pull/9'
const REPOSITORY = { forge: 'github', host: 'github.com', owner: 'o', name: 'r' }
const REF = { repository: REPOSITORY, number: 9 }
const ROADMAP = `# Roadmap: Demo

## M1: Ship

### M1.1: One
- Done when: One works

### M1.2: Two
- Done when: Two works
- Depends: M1.1

## M2: Later

### M2.1: Guard
- Done when: Guard works
`

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trim()
}

function identity(dir) {
  git(dir, 'config', 'user.name', 'Forge Pilot Test')
  git(dir, 'config', 'user.email', 'forge-pilot@test.local')
  git(dir, 'config', 'commit.gpgsign', 'false')
}

async function commit(dir, file, data) {
  await fs.writeFile(path.join(dir, file), data)
  git(dir, 'add', '--', file)
  git(dir, 'commit', '-qm', file)
}

function stubForge({ root, bare, main }) {
  let state = null
  let mergedHead
  let preset = null
  const calls = { create: [], merge: [], track: [], onMerged: [] }
  const behavior = { readiness: { state: 'ready' }, failure: undefined, refusals: 0, set preset(value) { preset = value; if (value) { state = value.state; mergedHead = value.headSha } } }
  const forge = {
    repositoryFromRemote: url => url === bare ? REPOSITORY : undefined,
    changeRequestFromUrl: url => url === URL ? REF : undefined,
    changeRequestUrl: () => URL,
    async readiness() { return behavior.readiness },
    async findByHead(repo, branch) {
      assert.deepEqual(repo, REPOSITORY)
      return state === 'open' && branch === BRANCH ? [REF] : []
    },
    async fetchChecks(ref) {
      assert.deepEqual(ref, REF)
      if (!state) return { code: 'not-found', message: 'PR not found' }
      return {
        ref: REF, url: URL, title: 'M1: Ship', state, draft: false, author: 'agent',
        headBranch: BRANCH, headSha: mergedHead ?? git(bare, 'rev-parse', `refs/heads/${BRANCH}`), baseBranch: 'main',
        baseSha: git(bare, 'rev-parse', 'refs/heads/main'), additions: 1, deletions: 0,
        mergeability: 'mergeable', checksRollup: 'success', reviewDecision: 'approved', mergeReady: true,
        mergeMethods: ['merge'], branchUpdates: [], reviewers: [], reviewersTruncated: false,
        canRequestReviews: false, checks: [], checksTruncated: false, canRerunChecks: false,
        unresolvedThreads: 0, threadsTruncated: false, closingIssues: [], closingIssuesTruncated: false,
        updatedAt: new Date().toISOString(), closedAt: null,
      }
    },
    async merge(ref, { headSha, method }) {
      assert.deepEqual(ref, REF)
      assert.equal(state, 'open')
      assert.equal(headSha, git(bare, 'rev-parse', `refs/heads/${BRANCH}`))
      assert.equal(method, 'merge')
      calls.merge.push(headSha)
      if (behavior.failure) { behavior.refusals = (behavior.refusals ?? 0) + 1; return behavior.failure }
      const scratch = path.join(root, 'forge-pilot-clone')
      git(root, 'clone', '-q', '--branch', 'main', bare, scratch)
      identity(scratch)
      git(scratch, 'merge', '-q', '--no-ff', '-m', 'Forge merged #9', `origin/${BRANCH}`)
      git(scratch, 'push', '-q', 'origin', 'main')
      mergedHead = headSha
      state = 'merged'
    },
  }
  return { behavior, calls, ports: {
    forge: () => forge,
    forgeSession: () => ({ track: (session, url) => calls.track.push({ session, url }) }),
    session: id => id === 'pilot-session' ? { id } : undefined,
    async run(command, args, { cwd }) {
      assert.equal(command, 'gh')
      assert.equal(cwd, main)
      assert.deepEqual(args.slice(0, -1), ['pr', 'create', '--repo', 'github.com/o/r', '--head', BRANCH,
        '--base', 'main', '--title', 'M1: Ship', '--body-file'])
      const bodyFile = args.at(-1)
      assert.match(await fs.readFile(bodyFile, 'utf8'), /Opened from the DSH roadmap board for pilot M1\./)
      calls.create.push(bodyFile)
      state = 'open'
      return { exitCode: 0, stdout: `${URL}\n`, stderr: '' }
    },
    onMerged: (...args) => calls.onMerged.push(args),
  } }
}

async function fixture(t, { local = false, changeRequests = memoryChangeRequestsTable() } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rb-forge-pilot-')))
  const main = path.join(root, 'repo')
  const wt = path.join(root, 'repo-worktrees', 'pilot')
  const bare = path.join(root, 'origin.git')
  git(root, 'init', '-q', '-b', 'main', main)
  git(root, 'init', '-q', '--bare', '-b', 'main', bare)
  identity(main)
  await commit(main, 'ROADMAP.md', ROADMAP)
  git(main, 'remote', 'add', 'origin', bare)
  git(main, 'push', '-q', 'origin', 'main')
  const base = git(main, 'rev-parse', 'main')
  git(main, 'worktree', 'add', '-q', '-b', BRANCH, wt, 'main')
  await commit(wt, 'one', 'one\n')
  await commit(wt, 'two', 'two\n')
  const tip = git(wt, 'rev-parse', 'HEAD')
  const { behavior, calls, ports } = stubForge({ root, bare, main })
  const pilots = memoryPilotsTable()
  const service = createRoadmapService({
    table: memoryTable(), pilots, changeRequests,
    config: resolveConfig({ gitTimeoutMs: 20_000 }), forgeSyncPorts: ports, logger: { warn() {} },
    pilotPorts: {
      goals: Object.fromEntries(['pause', 'resume', 'complete', 'clear'].map(name => [name, () => {}])),
      sessions: { deliver: async () => ({ ok: true }), archive: async () => ({ ok: true }) },
    },
  })
  const projectId = await service.projectForCwd(main)
  if (!local) await service.setProjectSettings(projectId, { syncMode: 'origin' })
  const created = await service.pilotCreateRow({
    projectId, milestoneId: 'M1', milestoneTitle: 'Ship', taskIds: ['M1.1', 'M1.2'],
    sessionId: 'pilot-session', goalId: 'goal', branch: BRANCH, worktree: wt,
  })
  const pilot = {
    ...created, phase: 'awaiting_review', updatedAt: created.updatedAt,
    qaRuns: [{ commit: tip, verdict: 'approve', summary: 'Pass', subagentSessionId: null, reportIds: [], at: created.updatedAt }],
  }
  await pilots.put(pilot)
  const confirmation = pilotConfirmationToken(service.pilotProject(projectId), pilot)
  const handler = createApiHandler({ service })
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    handler.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await service.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  const request = async (method, route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${BASE_PATH}${route}`, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
    })
    return { status: response.status, json: await response.json() }
  }
  const action = (suffix = '', input = {}) => request('POST', `/pilot/runs/${pilot.id}/change-request${suffix}`, input)
  const taskStatus = async taskId => (await service.readView(projectId)).milestones
    .flatMap(milestone => milestone.tasks).find(task => task.id === taskId)?.status
  return {
    main, bare, wt, root, base, tip, behavior, calls, service, pilots, projectId, pilot, confirmation,
    request, action, taskStatus, row: () => service.forgeRowOf(projectId, 'pilot', pilot.id),
  }
}

test('Open records the pilot PR/MR, pushes the branch and tracks the pilot session', async t => {
  const f = await fixture(t)
  const opened = await f.action()
  assert.equal(opened.status, 201, JSON.stringify(opened.json))
  assert.equal(opened.json.changeRequest.subject, 'pilot')
  assert.equal(opened.json.changeRequest.url, URL)
  assert.equal(opened.json.changeRequest.state, 'open')
  assert.equal(git(f.bare, 'rev-parse', `refs/heads/${BRANCH}`), f.tip)
  assert.deepEqual(f.calls.track, [{ session: { id: 'pilot-session' }, url: URL }])
  assert.equal(f.calls.create.length, 1)
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'awaiting_review')
})

test('Merge merges on the host, fast-forwards main, completes tasks and records cleanup', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  const merged = await f.action('/merge', { confirmation: f.confirmation })
  assert.equal(merged.status, 200, JSON.stringify(merged.json))
  const newHead = git(f.bare, 'rev-parse', 'refs/heads/main')
  assert.notEqual(newHead, f.base)
  assert.equal(git(f.main, 'rev-parse', 'main'), newHead)
  assert.equal(merged.json.changeRequest.state, 'merged')
  assert.equal(merged.json.pilot.phase, 'done')
  assert.equal(await f.taskStatus('M1.1'), 'done')
  assert.equal(await f.taskStatus('M1.2'), 'done')
  assert.equal(git(f.main, 'branch', '--list', BRANCH), '')
  await assert.rejects(fs.access(f.wt), { code: 'ENOENT' })
  const pilot = await f.service.pilotGetById(f.pilot.id)
  assert.equal(pilot.cleanup.worktree.state, 'removed')
  assert.equal(pilot.cleanup.branch.state, 'removed')
  assert.equal(pilot.cleanup.session.state, 'removed')
  assert.deepEqual(f.calls.onMerged, [[f.projectId, 'M1 Ship']])
})

test('A refused pilot merge stays in merging with the host reason, and Retry completes it', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  f.behavior.failure = { code: 'failed', message: 'Required status check "ci" is failing' }
  const refused = await f.action('/merge', { confirmation: f.confirmation })
  assert.equal(refused.status, 409, JSON.stringify(refused.json))
  assert.equal(refused.json.code, 'forge-action-failed')
  assert.equal(refused.json.changeRequest.retryable, true)
  assert.match(refused.json.changeRequest.lastAction.reason, /Required status check "ci" is failing/)
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'merging')
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  f.behavior.failure = undefined
  const retried = await f.action('/retry', { confirmation: f.confirmation })
  assert.equal(retried.status, 200, JSON.stringify(retried.json))
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'done')
  assert.equal(await f.taskStatus('M1.1'), 'done')
  assert.equal(f.behavior.refusals, 1)
  assert.equal(f.calls.merge.length, 2)
})

test('Send back returns a failed pilot merge to the agent and keeps the link', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  f.behavior.failure = { code: 'failed', message: 'Protected branch rules' }
  assert.equal((await f.action('/merge', { confirmation: f.confirmation })).status, 409)
  const sent = await f.action('/return', { text: 'Fix the protection rule first.' })
  assert.equal(sent.status, 200, JSON.stringify(sent.json))
  assert.equal(sent.json.pilot.phase, 'implementing')
  const history = sent.json.pilot.history.at(-1)
  assert.match(history.text, /Protected branch rules/)
  assert.match(history.text, /Fix the protection rule first\./)
  assert.equal(sent.json.changeRequest.url, URL)
  // The failed merge is retired: no Retry, and no restart can resume it after a new review.
  const row = await f.row()
  assert.equal(row.url, URL)
  assert.equal(row.lastAction, null)
  assert.equal(row.mergeReceipt ?? null, null)
  assert.equal(row.mergeConsent ?? null, null)
  assert.equal(row.mergeApprovalAt ?? null, null)
  assert.equal((await f.action('/retry', {})).status, 409)
  assert.equal(await f.service.forgePilotMergeResumable(f.projectId, f.pilot.id, null), false)
})

test('a restart resumes only the pilot merge attempt started under the latest final-review approval', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  f.behavior.failure = { code: 'failed', message: 'Review required' }
  assert.equal((await f.action('/merge', { confirmation: f.confirmation })).status, 409)
  const pilot = await f.service.pilotGetById(f.pilot.id)
  const approvedAt = pilot.decisions.findLast(item => item.gate === 'review' && item.decision === 'approve').at
  assert.equal((await f.row()).mergeApprovalAt, approvedAt, 'the attempt records the approval it runs under')
  assert.equal(await f.service.forgePilotMergeResumable(f.projectId, f.pilot.id, approvedAt), true)
  // Another approval (a new attempt that crashed before journaling), or none, never resumes it.
  assert.equal(await f.service.forgePilotMergeResumable(f.projectId, f.pilot.id, approvedAt + 1), false)
  assert.equal(await f.service.forgePilotMergeResumable(f.projectId, f.pilot.id, null), false)
})

test('Origin mode refuses local task and pilot merges but keeps approve-without-merge', async t => {
  const f = await fixture(t)
  const actor = { sessionId: 'agent', cwd: f.main, taskId: 'M2.1' }
  await f.service.claim(actor)
  await f.service.submit({ ...actor, text: 'Ready' })
  const task = (await f.service.readView(f.projectId)).milestones
    .flatMap(milestone => milestone.tasks).find(item => item.id === 'M2.1')
  const merge = await f.request('POST', '/tasks/M2.1/merge', { projectId: f.projectId, confirmation: task.integrationToken })
  assert.equal(merge.status, 409)
  assert.equal(merge.json.code, 'forge-merge-required')
  const approve = await f.request('POST', '/tasks/M2.1/approve', { projectId: f.projectId })
  assert.equal(approve.status, 409)
  assert.equal(approve.json.code, 'forge-merge-required')
  const direct = await f.request('POST', '/tasks/M2.1/approve', { projectId: f.projectId, merge: false })
  assert.equal(direct.status, 200, JSON.stringify(direct.json))
  assert.equal(await f.taskStatus('M2.1'), 'done')
  const decide = await f.request('POST', `/pilot/runs/${f.pilot.id}/decide`, {
    gate: 'review', decision: 'approve', confirmation: f.confirmation,
  })
  assert.equal(decide.status, 409)
  assert.equal(decide.json.code, 'forge-merge-required')
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'awaiting_review')
})

test('Local mode refuses pilot forge actions and keeps the local merge path', async t => {
  const f = await fixture(t, { local: true })
  for (const [suffix, body] of [['', {}], ['/merge', { confirmation: f.confirmation }], ['/retry', {}]]) {
    const answer = await f.action(suffix, body)
    assert.equal(answer.status, 409, JSON.stringify(answer.json))
    assert.equal(answer.json.code, 'forge-mode-required')
  }
  // The local pilot merger is still the route owner in local mode (covered end to end by pilot-merge.test.mjs).
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'awaiting_review')
})

test('origin mode validates bodies, refuses the local integrator, and still approves without merging', async t => {
  const { createIntegrator } = await import('../../src/features/integration/service.mjs')
  const f = await fixture(t)
  const actor = { sessionId: 'agent', cwd: f.main, taskId: 'M2.1' }
  await f.service.claim(actor)
  await f.service.submit({ ...actor, text: 'Ready' })
  const integrator = createIntegrator({ service: f.service, config: resolveConfig({ gitTimeoutMs: 20_000 }), logger: { warn() {} } })
  const invalid = await f.request('POST', '/tasks/M2.1/approve', { projectId: f.projectId, confirmation: 'nope' })
  assert.equal(invalid.status, 400)
  assert.equal(invalid.json.code, 'bad-request')
  // The merged-settings way an old client approves: refused in origin mode before any Git work.
  const task = (await f.service.readView(f.projectId)).milestones.flatMap(milestone => milestone.tasks).find(item => item.id === 'M2.1')
  await assert.rejects(integrator.approve({ projectId: f.projectId, taskId: 'M2.1', confirmation: task.integrationToken }), { code: 'forge-merge-required' })
  await integrator.settledAll()
  assert.equal(await f.taskStatus('M2.1'), 'review')
  assert.equal(git(f.main, 'branch', '--list', 'task/m2-1-guard'), '')
})

test('Merge is refused when the pilot branch moved past the QA-approved commit', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  await commit(f.wt, 'later', 'unreviewed\n')
  const refused = await f.action('/merge', { confirmation: f.confirmation })
  assert.equal(refused.status, 409, JSON.stringify(refused.json))
  assert.match(refused.json.changeRequest.lastAction.reason, /not at the QA-approved commit/)
  // The human already consented; the pilot waits for a fresh review and QA of the new head.
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'merging')
  assert.equal(f.calls.merge.length, 0)
  assert.equal(git(f.bare, 'rev-parse', 'refs/heads/main'), f.base)
})

test('a stale pilot token is refused as a consent error, not as a forge failure', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  await commit(f.wt, 'more', 'more\n')
  const reviewed = { ...(await f.service.pilotGetById(f.pilot.id)), qaRuns: f.pilot.qaRuns.map(run => ({ ...run, commit: git(f.wt, 'rev-parse', 'HEAD') })) }
  await f.pilots.put(reviewed)
  const fresh = pilotConfirmationToken(f.service.pilotProject(f.projectId), reviewed)
  const refused = await f.action('/merge', { confirmation: f.confirmation })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.code, 'integration-confirmation-required')
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'awaiting_review')
  const merged = await f.action('/merge', { confirmation: fresh })
  assert.equal(merged.status, 200, JSON.stringify(merged.json))
})

test('a resumed merge never finalizes a merged PR/MR whose head is not the approved QA commit', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  // The host reports the PR as already merged at an unreviewed head while the
  // stored row still says "checking status" (e.g. a lost checkpoint).
  const stored = { ...(await f.row()), state: 'open' }
  await f.service.forgeSaveRow({ ...stored, state: 'merged', headSha: 'e'.repeat(40), lastAction: { kind: 'merge', outcome: 'failed', reason: 'Host merged; finalizing locally.', step: 'finalize', at: Date.now() } })
  f.behavior.preset = { state: 'merged', headSha: 'e'.repeat(40) }
  const refused = await f.action('/merge', { confirmation: f.confirmation })
  assert.equal(refused.status, 409, JSON.stringify(refused.json))
  assert.match(refused.json.changeRequest.lastAction.reason, /QA-approved commit|approved QA commit|does not match the pushed branch/)
  assert.equal(f.calls.merge.length, 0, 'the QA binding refused before any host merge')
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  assert.match(git(f.main, 'branch', '--list', BRANCH), new RegExp(BRANCH))
  assert.ok(await fs.access(f.wt).then(() => true, () => false))
})

test('a pilot in merging cannot Retry or Merge after the sync settings changed, until it is re-approved', async t => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  f.behavior.failure = { code: 'failed', message: 'Review required' }
  assert.equal((await f.action('/merge', { confirmation: f.confirmation })).status, 409)
  assert.equal((await f.service.pilotGetById(f.pilot.id)).phase, 'merging')
  const merges = f.calls.merge.length
  // The project now syncs through another remote name (here, the same repository).
  git(f.main, 'remote', 'add', 'mirror', f.bare)
  await f.service.setProjectSettings(f.projectId, { remoteName: 'mirror' })
  f.behavior.failure = undefined
  for (const [suffix, body] of [['/retry', {}], ['/merge', {}]]) {
    const refused = await f.action(suffix, body)
    assert.equal(refused.status, 409, `${suffix}: ${JSON.stringify(refused.json)}`)
    assert.equal(refused.json.code, 'integration-confirmation-required')
  }
  assert.equal(f.calls.merge.length, merges, 'no host merge ran without a new approval')
  // Send back still works, so the pilot can be reviewed and approved again.
  assert.equal((await f.action('/return', {})).status, 200)
})

test('Send back succeeds even if retiring the merge journal fails, and the leftover journal stays harmless', async t => {
  const table = memoryChangeRequestsTable()
  let failRetire = true
  const changeRequests = {
    ...table,
    async put(row) {
      if (failRetire && row.lastAction === null) {
        failRetire = false
        throw new Error('temporary storage failure')
      }
      return table.put(row)
    },
  }
  const f = await fixture(t, { changeRequests })
  assert.equal((await f.action()).status, 201)
  f.behavior.failure = { code: 'failed', message: 'Review required' }
  assert.equal((await f.action('/merge', { confirmation: f.confirmation })).status, 409)
  const sent = await f.action('/return', {})
  assert.equal(sent.status, 200, JSON.stringify(sent.json))
  assert.equal(sent.json.pilot.phase, 'implementing')
  // The old journal is still there, but it no longer matches any approval.
  assert.equal((await f.row()).lastAction.outcome, 'failed')
  const approval = (await f.service.pilotGetById(f.pilot.id)).decisions.findLast(item => item.gate === 'review' && item.decision === 'approve')
  assert.equal(await f.service.forgePilotMergeResumable(f.projectId, f.pilot.id, approval.at + 1), false)
  // In implementing, Retry cannot merge.
  assert.equal((await f.action('/retry', {})).status, 409)
})
