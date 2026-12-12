/**
 * Host tests for the forge-sync status route (M17.2; src/features/forge-sync):
 * `GET /projects/:projectId/change-requests` over a real temporary repository
 * and a real bare remote, with a stub DSH forge port.
 */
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
import { emptyRow } from '../../src/features/forge-sync/model.mjs'
import { createRoadmapService } from '../../src/service.mjs'

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trim()
}

async function tempRoot(t) {
  const raw = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-forge-sync-'))
  const real = await fs.realpath(raw)
  t.after(() => fs.rm(real, { recursive: true, force: true, maxRetries: 3 }))
  return real
}

async function initRepo(root, name = 'repo') {
  const dir = path.join(root, name)
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Forge Sync Test')
  git(dir, 'config', 'user.email', 'forge-sync@test.local')
  git(dir, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(dir, 'README.md'), '# Demo\n', 'utf8')
  git(dir, 'add', 'README.md')
  git(dir, 'commit', '-q', '-m', 'chore: initial commit')
  return dir
}

async function initBare(root, name) {
  const dir = path.join(root, name)
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '--bare')
  return dir
}

const repository = { forge: 'github', host: 'github.com', owner: 'acme', name: 'widgets' }

/** A stub DSH forge: every remote is the same GitHub repository; `fetchChecks` answers `answer`. */
function stubForge(answer) {
  const calls = []
  return {
    calls,
    repositoryFromRemote: url => (typeof url === 'string' && url !== '' ? repository : undefined),
    async fetchChecks(ref, signal) {
      calls.push({ ref, aborted: signal?.aborted })
      return typeof answer === 'function' ? answer(ref) : answer
    },
  }
}

function snapshotOf(state) {
  return {
    ref: { repository, number: 42 },
    url: 'https://github.com/acme/widgets/pull/42',
    title: 'M1.1: Thing',
    state,
    draft: false,
    headSha: 'b'.repeat(40),
    mergeReady: false,
    mergeMethods: ['merge'],
    reviewDecision: 'approved',
    checksRollup: 'success',
  }
}

/** Boot the composed service on a real repository and expose its HTTP routes. */
async function boot(t, { forgeSyncPorts, clock } = {}) {
  const changeRequests = memoryChangeRequestsTable()
  const service = createRoadmapService({
    table: memoryTable(),
    changeRequests,
    forgeSyncPorts,
    now: clock ? () => clock.at : undefined,
    config: resolveConfig({ gitTimeoutMs: 20_000, pollIntervalMs: 1000 }),
    logger: { warn() {} },
  })
  const handler = createApiHandler({ service })
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`

  t.after(async () => {
    handler.close()
    server.closeAllConnections?.()
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await service.close()
  })

  const request = async (method, apiPath) => {
    const res = await fetch(`${origin}${BASE_PATH}${apiPath}`, { method })
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }
  return { service, request, changeRequests }
}

test('status without a forge port: local mode, bundle missing, no change requests', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const { service, request } = await boot(t, { forgeSyncPorts: {} })
  const projectId = await service.projectForCwd(repo)

  const res = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(res.status, 200)
  assert.equal(res.json.syncMode, 'local')
  assert.equal(res.json.remoteName, 'origin')
  assert.deepEqual(res.json.remote, { name: 'origin', exists: false, url: null })
  assert.equal(res.json.configVersion, 1)
  assert.equal(res.json.forge.available, false)
  assert.equal(res.json.forge.reason, 'bundle-missing')
  assert.deepEqual(res.json.changeRequests, [])
})

test('status with no ports at all still answers (production default)', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const { service, request } = await boot(t)
  const projectId = await service.projectForCwd(repo)
  const res = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json.forge, { available: false, reason: 'bundle-missing', forge: null, host: null })
})

test('status of an unknown project is 404', async (t) => {
  const { request } = await boot(t, { forgeSyncPorts: {} })
  const res = await request('GET', '/projects/nope/change-requests')
  assert.equal(res.status, 404)
  assert.equal(res.json.code, 'unknown-project')
})

test('a forge without a configured remote reports remote-missing', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const forge = stubForge(snapshotOf('open'))
  const { service, request } = await boot(t, { forgeSyncPorts: { forge: () => forge } })
  const projectId = await service.projectForCwd(repo)
  const res = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(res.json.forge.available, false)
  assert.equal(res.json.forge.reason, 'remote-missing')
})

test('a remote the forge cannot address reports host-unsupported', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  const forge = { repositoryFromRemote: () => undefined, fetchChecks: async () => { throw new Error('unused') } }
  const { service, request } = await boot(t, { forgeSyncPorts: { forge: () => forge } })
  const projectId = await service.projectForCwd(repo)
  const res = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(res.json.forge.available, false)
  assert.equal(res.json.forge.reason, 'host-unsupported')
  assert.equal(res.json.remote.exists, true)
})

test('with a forge and origin the forge is available and open rows refresh at most every 20 s', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  const forge = stubForge(snapshotOf('merged'))
  const clock = { at: 1_000_000 }
  const { service, request, changeRequests } = await boot(t, { forgeSyncPorts: { forge: () => forge }, clock })
  const projectId = await service.projectForCwd(repo)

  const empty = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(empty.status, 200)
  assert.deepEqual(empty.json.forge, { available: true, reason: null, forge: 'github', host: 'github.com' })
  assert.deepEqual(empty.json.remote, { name: 'origin', exists: true, url: bare })

  const row = {
    ...emptyRow({ projectId, subject: 'task', subjectId: 'M1.1', label: 'M1.1', branch: 'task/m1-1', baseBranch: 'main', sessionId: null, now: 1 }),
    ...repository, number: 42, state: 'open', url: 'https://github.com/acme/widgets/pull/42',
  }
  await service.forgeSaveRow(row)
  // An open row without a number (creation still pending) is never sent to the forge.
  await service.forgeSaveRow({
    ...emptyRow({ projectId, subject: 'pilot', subjectId: 'pilot-1', label: 'M2', branch: 'pilot/m2', baseBranch: 'main', sessionId: null, now: 1 }),
    state: 'open', number: null,
  })

  // A read with nothing to refresh does not take the project's refresh slot.
  const first = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(first.status, 200)
  assert.equal(forge.calls.length, 1)
  assert.deepEqual(forge.calls[0].ref, { repository, number: 42 }, 'only the numbered open row is fetched')
  assert.equal(first.json.changeRequests.find(entry => entry.subject === 'pilot').refreshedAt, 0, 'the numberless open row is not refreshed')
  const task = first.json.changeRequests.find(entry => entry.subject === 'task')
  assert.equal(task.state, 'merged')
  assert.equal(task.headSha, 'b'.repeat(40))
  assert.equal(task.refreshedAt, clock.at)
  assert.equal(task.retryable, false)
  assert.equal(first.json.changeRequests.length, 2)
  assert.equal((await service.forgeRowOf(projectId, 'task', 'M1.1')).state, 'merged', 'the refreshed row is stored')
  assert.equal((await changeRequests.listByProject(projectId)).length, 2)

  // A merged row is no longer refreshed; reopen it to prove the 20 s throttle.
  await service.forgeSaveRow({ ...(await service.forgeRowOf(projectId, 'task', 'M1.1')), state: 'open' })
  clock.at += 5_000
  await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(forge.calls.length, 1, 'a second read within 20 s does not call fetchChecks')

  clock.at += 15_001
  await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(forge.calls.length, 2, 'after 20 s the open row refreshes again')
})

test('a ForgeFailure keeps the row and records stateError', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  const forge = stubForge({ code: 'unauthenticated', message: 'Sign in to GitHub.' })
  const { service, request } = await boot(t, { forgeSyncPorts: { forge: () => forge } })
  const projectId = await service.projectForCwd(repo)
  await service.forgeSaveRow({
    ...emptyRow({ projectId, subject: 'task', subjectId: 'M1.1', label: 'M1.1', branch: 'task/m1-1', baseBranch: 'main', sessionId: null, now: 1 }),
    ...repository, number: 42, state: 'open',
  })
  const res = await request('GET', `/projects/${projectId}/change-requests`)
  assert.equal(res.status, 200)
  assert.equal(forge.calls.length, 1)
  assert.equal(res.json.changeRequests[0].state, 'open')
  assert.equal(res.json.changeRequests[0].stateError, 'Sign in to GitHub.')
})
