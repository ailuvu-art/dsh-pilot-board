/** Task forge actions over HTTP, with real local and remote Git history. */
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
import { memoryChangeRequestsTable, memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const TASK = 'M1.1'
const BRANCH = 'task/m1-1-ci'
const URL = 'https://github.com/o/r/pull/7'
const REPOSITORY = { forge: 'github', host: 'github.com', owner: 'o', name: 'r' }
const REF = { repository: REPOSITORY, number: 7 }
const ROADMAP = '# Roadmap: Demo\n\n## M1: Foundation\n\n### M1.1: CI setup\n- Depends: —\n- Done when: Run CI\n'

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trim()
}

function identity(dir) {
  git(dir, 'config', 'user.name', 'Forge Sync Test')
  git(dir, 'config', 'user.email', 'forge-sync@test.local')
  git(dir, 'config', 'commit.gpgsign', 'false')
}

async function commit(dir, file, data) {
  await fs.writeFile(path.join(dir, file), data)
  git(dir, 'add', '--', file)
  git(dir, 'commit', '-qm', file)
}

const OTHER_REF = { repository: { forge: 'github', host: 'github.com', owner: 'o', name: 'r' }, number: 99 }
const OTHER_URL = 'https://github.com/o/r/pull/99'

function stubForge({ root, bare, main }) {
  const openSnapshot = () => ({
    state: 'open', draft: false, author: 'agent', title: 'Release backport', headBranch: BRANCH,
    headSha: git(bare, 'rev-parse', `refs/heads/${BRANCH}`), baseSha: git(bare, 'rev-parse', 'refs/heads/main'),
    checksRollup: 'success', reviewDecision: 'approved', mergeReady: true, mergeMethods: ['merge'],
  })
  let state = null
  let mergedHead
  const calls = { create: [], merge: [], track: [], onMerged: [], status: [] }
  const behavior = { readiness: { state: 'ready' }, failure: undefined, overrideHead: null, squashMerge: null }
  const forge = {
    repositoryFromRemote: url => url === bare ? REPOSITORY : undefined,
    changeRequestFromUrl: url => url === URL ? REF : undefined,
    changeRequestUrl: () => URL,
    async readiness() { return behavior.readiness },
    async findByHead(repo, branch) {
      assert.deepEqual(repo, REPOSITORY)
      // Newest first, whatever the target: a PR into another base may come first.
      const other = behavior.otherBasePr && branch === BRANCH ? [OTHER_REF] : []
      return [...other, ...(state === 'open' && branch === BRANCH ? [REF] : [])]
    },
    async fetchChecks(ref) {
      if (ref.number === OTHER_REF.number) {
        return { ...openSnapshot(), ref: OTHER_REF, url: OTHER_URL, baseBranch: 'release' }
      }
      assert.deepEqual(ref, REF)
      calls.status.push(state)
      if (state === 'merged' && behavior.mergedReadFailure) return behavior.mergedReadFailure
      if (!state) return { code: 'not-found', message: 'PR not found' }
      return {
        ref: REF, url: URL, title: 'M1.1: CI setup', state, draft: false, author: 'agent',
        headBranch: BRANCH, headSha: behavior.overrideHead ?? mergedHead ?? git(bare, 'rev-parse', `refs/heads/${BRANCH}`), baseBranch: 'main',
        baseSha: git(bare, 'rev-parse', 'refs/heads/main'), additions: 1, deletions: 0,
        mergeability: 'mergeable', checksRollup: 'success', reviewDecision: 'approved', mergeReady: true,
        mergeMethods: ['squash', 'merge'], branchUpdates: [], reviewers: [], reviewersTruncated: false,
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
      if (behavior.failure) return behavior.failure
      const scratch = path.join(root, 'forge-clone')
      git(root, 'clone', '-q', '--branch', 'main', bare, scratch)
      identity(scratch)
      if (behavior.squashMerge === 'full') git(scratch, 'merge', '-q', '--squash', `origin/${BRANCH}`)
else git(scratch, 'merge', '-q', '--no-ff', '-m', 'Forge merged #7', `origin/${BRANCH}`)
      if (behavior.squashMerge === 'full') git(scratch, 'commit', '-qm', 'Squash #7')
      git(scratch, 'push', '-q', 'origin', 'main')
      mergedHead = headSha
      state = 'merged'
    },
  }
  return { behavior, calls, state: { set: value => { state = value; if (value !== 'merged') mergedHead = undefined } }, ports: {
    forge: () => forge,
    forgeSession: () => ({ track: (session, url) => calls.track.push({ session, url }) }),
    session: id => id === 'agent' ? { id } : undefined,
    async run(command, args, { cwd }) {
      assert.equal(command, 'gh')
      assert.equal(cwd, main)
      assert.deepEqual(args.slice(0, -1), ['pr', 'create', '--repo', 'github.com/o/r', '--head', BRANCH,
        '--base', 'main', '--title', 'M1.1: CI setup', '--body-file'])
      const bodyFile = args.at(-1)
      assert.match(await fs.readFile(bodyFile, 'utf8'), /Opened from the DSH roadmap board for task M1\.1\./)
      assert.ok(git(bare, 'rev-parse', `refs/heads/${BRANCH}`), 'push happens before create')
      calls.create.push(bodyFile)
      state = 'open'
      return { exitCode: 0, stdout: `${URL}\n`, stderr: '' }
    },
    onMerged: (...args) => calls.onMerged.push(args),
  } }
}

async function fixture(t, { local = false, noForge = false, changeRequests } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rb-forge-sync-test-')))
  const main = path.join(root, 'repo')
  const wt = path.join(root, 'repo-worktrees', 'm1-1')
  const bare = path.join(root, 'origin.git')
  git(root, 'init', '-q', '-b', 'main', main)
  git(root, 'init', '-q', '--bare', '-b', 'main', bare)
  identity(main)
  await commit(main, 'ROADMAP.md', ROADMAP)
  git(main, 'remote', 'add', 'origin', bare)
  git(main, 'push', '-q', 'origin', 'main')
  const base = git(main, 'rev-parse', 'main')
  git(main, 'worktree', 'add', '-q', '-b', BRANCH, wt, 'main')
  await commit(wt, 'ci.txt', 'task changes\n')
  const tip = git(wt, 'rev-parse', 'HEAD')
  const { behavior, calls, state, ports } = stubForge({ root, bare, main })
  const service = createRoadmapService({
    table: memoryTable(), changeRequests, config: resolveConfig({ gitTimeoutMs: 20_000 }),
    forgeSyncPorts: noForge ? {} : ports, logger: { warn() {} },
  })
  const projectId = await service.projectForCwd(main)
  if (!local) await service.setProjectSettings(projectId, { syncMode: 'origin' })
  const actor = { sessionId: 'agent', cwd: wt, taskId: TASK }
  await service.claim(actor)
  await service.submit({ ...actor, text: 'Ready' })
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
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return { status: response.status, json: await response.json() }
  }
  const action = (suffix = '', input = {}) => request('POST', `/tasks/${TASK}/change-request${suffix}`, { projectId, ...input })
  const task = async () => (await service.readView(projectId)).milestones[0].tasks[0]
  const confirm = async () => ({ confirmation: (await task()).integrationToken })
  return { main, bare, wt, root, base, tip, behavior, calls, state, service, projectId, request, action, task, confirm }
}

test('Open pushes the task tip, tracks the link and reuses the stored PR', async t => {
  const f = await fixture(t)
  const opened = await f.action()
  assert.equal(opened.status, 201, JSON.stringify(opened.json))
  assert.equal(git(f.bare, 'rev-parse', `refs/heads/${BRANCH}`), f.tip)
  assert.equal(opened.json.changeRequest.url, URL)
  assert.equal(opened.json.changeRequest.state, 'open')
  assert.deepEqual(f.calls.track, [{ session: { id: 'agent' }, url: URL }])
  assert.equal((await f.action()).status, 201)
  assert.equal(f.calls.create.length, 1)
  await assert.rejects(fs.access(f.calls.create[0]), { code: 'ENOENT' })
  assert.equal((await f.task()).status, 'review')
})

async function assertMerged(f, answer) {
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal(answer.json.changeRequest.state, 'merged')
  assert.equal(answer.json.changeRequest.retryable, false)
  const newHead = git(f.bare, 'rev-parse', 'refs/heads/main')
  assert.notEqual(newHead, f.base)
  assert.equal(git(f.main, 'rev-parse', 'main'), newHead)
  assert.equal(git(f.main, 'rev-parse', 'main^2'), git(f.bare, 'rev-parse', `refs/heads/${BRANCH}`))
  assert.equal(git(f.main, 'branch', '--list', BRANCH), '')
  await assert.rejects(fs.access(f.wt), { code: 'ENOENT' })
  const task = await f.task()
  assert.equal(task.status, 'done')
  assert.equal(task.integration.outcome, 'merged')
  assert.equal(task.integration.commit, newHead)
  assert.deepEqual(f.calls.onMerged, [[f.projectId, 'M1.1 CI setup']])
  assert.equal(answer.json.view.integrating, null)
}

for (const alreadyOpen of [true, false]) {
  test(`Merge fast-forwards to the host commit ${alreadyOpen ? 'using an existing PR' : 'after creating a PR'}`, async t => {
    const f = await fixture(t)
    if (alreadyOpen) assert.equal((await f.action()).status, 201)
    await assertMerged(f, await f.action('/merge', await f.confirm()))
    assert.equal(f.calls.create.length, 1)
  })
}

test('Open refuses local mode or an absent forge without pushing', async t => {
  for (const [options, status, code] of [[{ local: true }, 409, 'forge-mode-required'], [{ noForge: true }, 503, 'forge-unavailable']]) {
    const f = await fixture(t, options)
    const refused = await f.action()
    assert.equal(refused.status, status)
    assert.equal(refused.json.code, code)
    assert.equal(git(f.bare, 'branch', '--list', BRANCH), '')
  }
})

test('Open, Merge and Retry all require origin mode', async t => {
  const f = await fixture(t, { local: true })
  for (const suffix of ['', '/merge', '/retry']) {
    const answer = await f.action(suffix, await f.confirm())
    assert.equal(answer.status, 409)
    assert.equal(answer.json.code, 'forge-mode-required')
  }
})

test('Merge requires a current, well-formed confirmation before touching the remote', async t => {
  const f = await fixture(t)
  assert.equal((await f.action('/merge', { confirmation: 'not-a-token' })).status, 400)
  const refused = await f.action('/merge', { confirmation: 'a'.repeat(64) })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.code, 'integration-confirmation-required')
  assert.equal(git(f.bare, 'branch', '--list', BRANCH), '')
})

async function assertRefused(f, answer, { code = 'forge-action-failed', reason, step = 'merge', kind = 'merge' } = {}) {
  assert.equal(answer.status, 409, JSON.stringify(answer.json))
  assert.equal(answer.json.code, code)
  const row = answer.json.changeRequest
  assert.equal(row.lastAction.kind, kind)
  assert.equal(row.lastAction.step, step)
  if (typeof reason === 'string') assert.equal(row.lastAction.reason, reason)
  else assert.match(row.lastAction.reason, reason)
  assert.equal(row.retryable, true)
  assert.equal((await f.task()).status, 'review')
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  assert.equal(f.service.view(f.projectId).integrating, null)
  const status = await f.request('GET', `/projects/${f.projectId}/change-requests`)
  assert.deepEqual(status.json.changeRequests[0].lastAction, row.lastAction)
}

for (const [code, message] of [
  ['failed', 'Required status check "ci" is failing'], ['failed', 'Review required'], ['failed', 'Protected branch rules'],
  ['stale', 'Head branch was modified'], ['unauthenticated', 'gh auth required'],
]) {
  test(`${message}: keep the task in review until Retry succeeds`, async t => {
    const f = await fixture(t)
    f.behavior.failure = { code, message }
    await assertRefused(f, await f.action('/merge', await f.confirm()), {
      reason: message, code: code === 'unauthenticated' ? 'forge-sign-in-required' : 'forge-action-failed',
    })
    f.behavior.failure = undefined
    await assertMerged(f, await f.action('/retry', await f.confirm()))
    assert.equal(f.calls.create.length, 1)
  })
}

test('Open records the sign-in command and Retry opens after login', async t => {
  const f = await fixture(t)
  f.behavior.readiness = { state: 'unauthenticated', message: 'Sign in first.', signIn: { command: 'gh auth login' } }
  await assertRefused(f, await f.action(), {
    reason: 'Sign in first. Run: gh auth login', code: 'forge-sign-in-required', step: 'sign-in', kind: 'open',
  })
  assert.equal(git(f.bare, 'branch', '--list', BRANCH), '')
  f.behavior.readiness = { state: 'ready' }
  const retried = await f.action('/retry')
  assert.ok([200, 201].includes(retried.status))
  assert.equal(retried.json.changeRequest.url, URL)
  assert.equal(retried.json.changeRequest.retryable, false)
})

test('Non-fast-forward task push records a refusal and Retry works after resolving divergence', async t => {
  const f = await fixture(t)
  const other = path.join(f.root, 'other')
  git(f.root, 'clone', '-q', f.bare, other)
  identity(other)
  await commit(other, 'other.txt', 'remote task changes\n')
  git(other, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`)
  const remoteTip = git(other, 'rev-parse', 'HEAD')
  await assertRefused(f, await f.action('/merge', await f.confirm()), { reason: /rejected/, step: 'push' })
  assert.equal(git(f.bare, 'rev-parse', `refs/heads/${BRANCH}`), remoteTip)
  git(f.wt, 'fetch', '-q', 'origin')
  git(f.wt, 'merge', '-q', '--no-edit', `origin/${BRANCH}`)
  await assertMerged(f, await f.action('/retry', await f.confirm()))
})

test('A dirty base blocks fast-forward; Retry does not merge again on the host', async t => {
  const f = await fixture(t)
  const roadmap = path.join(f.main, 'ROADMAP.md')
  await fs.appendFile(roadmap, '\nLocal edit\n')
  await assertRefused(f, await f.action('/merge', await f.confirm()), { reason: /uncommitted changes/, step: 'fast-forward' })
  assert.notEqual(git(f.bare, 'rev-parse', 'main'), f.base)
  assert.equal(f.calls.merge.length, 1)
  await fs.writeFile(roadmap, ROADMAP)
  await assertMerged(f, await f.action('/retry', await f.confirm()))
  assert.equal(f.calls.merge.length, 1)
  assert.equal(f.calls.create.length, 1)
})

test('Merge fetches the authoritative base even when the tracking ref is stale', async t => {
  const f = await fixture(t)
  git(f.main, 'config', 'remote.origin.fetch', `+refs/heads/${BRANCH}:refs/remotes/origin/${BRANCH}`)
  git(f.main, 'update-ref', 'refs/remotes/origin/main', f.base)
  await assertMerged(f, await f.action('/merge', await f.confirm()))
})

test('A diverged local base refuses to finalize and retains the task worktree and branch', async t => {
  const f = await fixture(t)
  await commit(f.main, 'local.txt', 'local-only history\n')
  const local = git(f.main, 'rev-parse', 'main')
  const answer = await f.action('/merge', await f.confirm())
  assert.equal(answer.status, 409)
  assert.equal(answer.json.changeRequest.lastAction.step, 'fast-forward')
  assert.equal((await f.task()).status, 'review')
  assert.equal(git(f.main, 'rev-parse', 'main'), local)
  assert.equal(git(f.main, 'rev-parse', BRANCH), f.tip)
  assert.equal(git(f.wt, 'rev-parse', 'HEAD'), f.tip)
})

function faultTable(when) {
  const table = memoryChangeRequestsTable()
  let pending = true
  return {
    ...table,
    async put(row) {
      // Journal writes from the merge pipeline are part of the operation's progress,
      // not the success write under test.
      if (pending && when(row) && row.lastAction?.outcome !== 'failed') {
        pending = false
        throw new Error('temporary storage failure')
      }
      return table.put(row)
    },
  }
}

/** A table whose merged-state writes can be made to fail a fixed number of times. */
function flakyMergedTable() {
  const table = memoryChangeRequestsTable()
  let remaining = 0
  return {
    ...table,
    failNextMergedWrites(count) { remaining = count },
    async put(row) {
      if (remaining > 0 && row.state === 'merged') {
        remaining -= 1
        throw new Error('temporary storage failure')
      }
      return table.put(row)
    },
  }
}

test('Uncertain host status after a lost finalize write blocks pushing a deleted head', async t => {
  const changeRequests = flakyMergedTable()
  const f = await fixture(t, { changeRequests })
  assert.equal((await f.action()).status, 201)
  // The host merge succeeded, but both the "merged" checkpoint and the failure
  // record could not be written: the stored row still says "checking status".
  changeRequests.failNextMergedWrites(2)
  const first = await f.action('/merge', await f.confirm())
  assert.equal(first.status, 409)
  assert.match(first.json.message, /temporary storage failure/)
  assert.equal((await f.task()).status, 'review')
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  // The host merged the PR and auto-deleted its source branch.
  git(f.bare, 'update-ref', '-d', `refs/heads/${BRANCH}`, f.tip)
  f.behavior.mergedReadFailure = { code: 'unavailable', message: 'host hiccup' }
  const unavailable = await f.action('/retry', await f.confirm())
  assert.equal(unavailable.status, 409)
  assert.equal(unavailable.json.changeRequest.lastAction.step, 'status')
  assert.match(unavailable.json.changeRequest.lastAction.reason, /host hiccup/)
  assert.equal(git(f.bare, 'branch', '--list', BRANCH), '')
  f.behavior.mergedReadFailure = undefined
  assert.equal((await f.action('/retry', await f.confirm())).status, 200)
  assert.equal((await f.task()).status, 'done')
  assert.equal(git(f.bare, 'branch', '--list', BRANCH), '')
  assert.equal(f.calls.merge.length, 1)
})

test('Retry completes an approved task after the success row write fails', async t => {
  const changeRequests = faultTable(row => row.lastAction?.kind === 'merge' && row.lastAction.outcome === 'ok')
  const f = await fixture(t, { changeRequests })
  const first = await f.action('/merge', await f.confirm())
  assert.equal(first.status, 409)
  assert.equal(first.json.changeRequest.lastAction.step, 'finalize')
  assert.equal((await f.task()).status, 'done')
  const retried = await f.action('/retry', await f.confirm())
  await assertMerged(f, retried)
  assert.equal(retried.json.changeRequest.lastAction.outcome, 'ok')
  assert.equal(f.calls.merge.length, 1)
})

test('A host "accepted" without a confirming merged status refuses and changes nothing locally', async t => {
  const f = await fixture(t)
  // The merge call succeeds but the follow-up status cannot be read: no proof, no local change.
  f.behavior.mergedReadFailure = { code: 'unavailable', message: 'host hiccup' }
  const refusedNoRead = await f.action('/merge', await f.confirm())
  assert.equal(refusedNoRead.status, 409, JSON.stringify(refusedNoRead.json))
  assert.match(refusedNoRead.json.changeRequest.lastAction.reason, /did not confirm the merge/)
  assert.equal((await f.task()).status, 'review')
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  assert.ok(await fs.access(f.wt).then(() => true, () => false))
  // The next read says the PR is merged at a different head: still no proof.
  f.behavior.mergedReadFailure = undefined
  f.behavior.overrideHead = 'e'.repeat(40)
  const refusedWrongHead = await f.action('/merge', await f.confirm())
  assert.equal(refusedWrongHead.status, 409, JSON.stringify(refusedWrongHead.json))
  assert.match(refusedWrongHead.json.changeRequest.lastAction.reason, /does not match the pushed branch/)
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  assert.match(git(f.main, 'branch', '--list', BRANCH), new RegExp(BRANCH))
  // Once the host reports the merge of exactly this head, Retry finalizes it.
  f.behavior.overrideHead = null
  await assertMerged(f, await f.action('/retry', await f.confirm()))
})

test('Retry does not recreate a merged source branch deleted by the host', async t => {
  const f = await fixture(t)
  const roadmap = path.join(f.main, 'ROADMAP.md')
  await fs.appendFile(roadmap, '\nLocal edit\n')
  await assertRefused(f, await f.action('/merge', await f.confirm()), { reason: /uncommitted changes/, step: 'fast-forward' })
  // Simulate the code host's delete-source-branch policy on the fixture only.
  git(f.bare, 'update-ref', '-d', `refs/heads/${BRANCH}`, f.tip)
  await fs.writeFile(roadmap, ROADMAP)
  const retried = await f.action('/retry', await f.confirm())
  assert.equal(retried.status, 200, JSON.stringify(retried.json))
  assert.equal(f.calls.merge.length, 1)
  assert.equal((await f.task()).status, 'done')
  assert.equal(git(f.bare, 'branch', '--list', BRANCH), '')
})

test('Merge keeps a dirty task worktree and its branch without failing approval', async t => {
  const f = await fixture(t)
  const untracked = path.join(f.wt, 'local.txt')
  await fs.writeFile(untracked, 'do not remove')
  const merged = await f.action('/merge', await f.confirm())
  assert.equal(merged.status, 200, JSON.stringify(merged.json))
  const task = await f.task()
  assert.equal(task.status, 'done')
  assert.match(task.integration.detail, /Kept worktree/)
  assert.match(task.integration.detail, /Kept branch/)
  assert.equal(await fs.readFile(untracked, 'utf8'), 'do not remove')
  assert.equal(git(f.main, 'rev-parse', BRANCH), f.tip)
})

test('a squash merge the board cannot prove is refused and keeps the local work', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  f.behavior.squashMerge = 'full'
  const refused = await f.action('/merge', await f.confirm())
  assert.equal(refused.status, 409, JSON.stringify(refused.json))
  // No ancestry proves it; the board refuses rather than delete work it cannot prove merged.
  assert.match(refused.json.changeRequest.lastAction.reason, /does not contain the merged PR\/MR head .* by ancestry/)
  assert.equal((await f.task()).status, 'review')
  assert.equal(git(f.main, 'rev-parse', 'main'), f.base)
  assert.ok(await fs.access(f.wt).then(() => true, () => false))
  assert.match(git(f.main, 'branch', '--list', BRANCH), new RegExp(BRANCH))
})


test('a fresh Merge that stops before the host accepts retires the old receipt; Retry runs the host again', async (t) => {
  const f = await fixture(t)
  // Run 1: the host accepts, then the local fast-forward fails (dirty main): a receipt is journaled.
  await commit(f.main, 'dirty.txt', 'x\n')
  const first = await f.action('/merge', await f.confirm())
  assert.equal(first.status, 409, JSON.stringify(first.json))
  assert.equal(first.json.changeRequest.mergeReceipt.headSha, f.tip)
  git(f.main, 'reset', '-q', '--hard', f.base)
  // Run 2: a fresh Merge stops at sign-in, before any host call: the old receipt is gone.
  f.behavior.readiness = { state: 'unauthenticated', message: 'gh auth login required' }
  const fresh = await f.action('/merge', await f.confirm())
  assert.equal(fresh.status, 409, JSON.stringify(fresh.json))
  assert.equal(fresh.json.changeRequest.mergeReceipt ?? null, null)
  assert.equal(fresh.json.changeRequest.lastAction.step, 'sign-in')
  // Retry re-reads the host (it does not finalize run 1's receipt blindly) and then finishes.
  f.behavior.readiness = { state: 'ready' }
  const readsBefore = f.calls.status.length
  const retried = await f.action('/retry', await f.confirm())
  await assertMerged(f, retried)
  assert.equal(f.calls.merge.length, 1, 'the host already reports the PR merged, so it is not merged twice')
  assert.ok(f.calls.status.length > readsBefore, 'Retry read the host status again instead of resuming the old receipt')
})

test('a Retry resumes a receipt left by a failed fetch step without calling the host again', async (t) => {
  const f = await fixture(t)
  // The host accepted; reading the fetched base then failed (a busy main checkout).
  await commit(f.main, 'dirty.txt', 'x\n')
  const first = await f.action('/merge', await f.confirm())
  assert.equal(first.status, 409, JSON.stringify(first.json))
  assert.equal(first.json.changeRequest.lastAction.step, 'fast-forward')
  assert.equal(first.json.changeRequest.mergeReceipt.headSha, f.tip)
  git(f.main, 'reset', '-q', '--hard', f.base)
  // Retry resumes the journaled merge: the host is not asked to merge again.
  const retried = await f.action('/retry', await f.confirm())
  await assertMerged(f, retried)
  assert.equal(f.calls.merge.length, 1)
})

test('a closed PR/MR is replaced by a new one on Merge, which then merges', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  // The host closes the first PR/MR.
  f.state.set('closed')
  const merged = await f.action('/merge', await f.confirm())
  assert.equal(merged.status, 200, JSON.stringify(merged.json))
  // A second create happened, and the merge went through the new request.
  assert.equal(f.calls.create.length, 2)
  assert.equal(git(f.main, 'rev-parse', 'main'), git(f.bare, 'rev-parse', 'refs/heads/main'))
  assert.equal((await f.task()).status, 'done')
})


test('Open ignores an open PR from the same branch into another base and creates the right one', async (t) => {
  const f = await fixture(t)
  f.behavior.otherBasePr = true
  const opened = await f.action()
  assert.equal(opened.status, 201, JSON.stringify(opened.json))
  // The release-bound #99 was skipped; the board created and recorded #7 into main.
  assert.equal(opened.json.changeRequest.url, 'https://github.com/o/r/pull/7')
  assert.equal(opened.json.changeRequest.number, 7)
  assert.equal(f.calls.create.length, 1)
  // Merge then works through #7 rather than aborting on a mismatched identity.
  await assertMerged(f, await f.action('/merge', await f.confirm()))
})

test('if the receipt\'s own journal write fails, the failure record keeps this run\'s receipt and Retry resumes it', async (t) => {
  const table = memoryChangeRequestsTable()
  let failNext = true
  const changeRequests = {
    ...table,
    async put(row) {
      // The first write that journals the confirmed host merge fails once.
      if (failNext && row.mergeReceipt && row.lastAction?.step === 'finalize' && row.lastAction.outcome === 'failed') {
        failNext = false
        throw new Error('temporary storage failure')
      }
      return table.put(row)
    },
  }
  const f = await fixture(t, { changeRequests })
  const first = await f.action('/merge', await f.confirm())
  assert.equal(first.status, 409, JSON.stringify(first.json))
  const stored = await f.service.forgeRowOf(f.projectId, 'task', 'M1.1')
  assert.equal(stored.mergeReceipt?.headSha, f.tip, 'the failure record carries the receipt of this run')
  assert.equal(stored.lastAction.step, 'finalize')
  const retried = await f.action('/retry', await f.confirm())
  await assertMerged(f, retried)
  assert.equal(f.calls.merge.length, 1, 'Retry resumed the receipt; the host was not asked to merge again')
})

test('a merge Retry is bound to the consent of the failed merge: a remote switch needs a new confirmation', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.action()).status, 201)
  f.behavior.failure = { code: 'failed', message: 'Review required' }
  const refused = await f.action('/merge', await f.confirm())
  assert.equal(refused.status, 409)
  // The project now syncs through another remote name (here, the same repository).
  git(f.main, 'remote', 'add', 'mirror', f.bare)
  await f.service.setProjectSettings(f.projectId, { remoteName: 'mirror' })
  f.behavior.failure = undefined
  // Retry with the freshly rendered token: the human never confirmed it for this merge.
  const retried = await f.action('/retry', await f.confirm())
  assert.equal(retried.status, 409, JSON.stringify(retried.json))
  assert.equal(retried.json.code, 'integration-confirmation-required')
  assert.equal(f.calls.merge.length, 1, 'no host merge ran on the unconfirmed Retry')
  // Merge, through the confirmation the human sees, works.
  await assertMerged(f, await f.action('/merge', await f.confirm()))
})
