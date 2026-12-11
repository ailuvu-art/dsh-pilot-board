/**
 * Host tests for the per-project sync mode, remote detection, and pushing the
 * base branch to its Git remote (`src/features/origin-sync`), with the
 * `.roadmap/` push integration in `src/features/project-sync`.
 *
 * Every test uses a real temporary repository. Remote scenarios use a real
 * bare repository (pushed, rejected non-fast-forward, unreachable path, retry)
 * so the Git failure text a human sees is the real one.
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
import * as gitRemoteModule from '../../src/core/git-remote.mjs'
import { feedbackTable, memoryTable } from '../../src/core/store.mjs'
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
  const raw = await fs.mkdtemp(path.join(os.tmpdir(), 'rb-origin-sync-'))
  const real = await fs.realpath(raw)
  t.after(() => fs.rm(real, { recursive: true, force: true, maxRetries: 3 }))
  return real
}

async function initRepo(root, name = 'repo') {
  const dir = path.join(root, name)
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Origin Sync Test')
  git(dir, 'config', 'user.email', 'origin-sync@test.local')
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

/** Boot the composed service on a real repository and expose its HTTP routes. */
async function boot(t, table = memoryTable()) {
  const service = createRoadmapService({
    table,
    feedbackTable: feedbackTable(memoryTable()),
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

  const request = async (method, apiPath, body) => {
    const headers = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    const res = await fetch(`${origin}${BASE_PATH}${apiPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }
  return { service, request, table }
}

const projectOf = async (service, repo) => service.projectForCwd(repo)

test('the sync setting persists per project and origin needs a configured remote', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')

  const table = memoryTable()
  const first = await boot(t, table)
  const projectId = await projectOf(first.service, repo)

  const initial = await first.request('GET', `/projects/${projectId}/origin`)
  assert.equal(initial.status, 200)
  assert.equal(initial.json.syncMode, 'local')
  assert.equal(initial.json.remoteName, 'origin')
  assert.deepEqual(initial.json.remote, { name: 'origin', exists: true, url: bare })
  assert.equal(initial.json.push, null)
  assert.equal(initial.json.retryable, false)

  const saved = await first.request('PUT', `/projects/${projectId}/settings`, { syncMode: 'origin' })
  assert.equal(saved.status, 200)
  assert.equal((await first.request('GET', `/projects/${projectId}/origin`)).json.syncMode, 'origin')

  // A fresh service on the same storage reads the persisted setting.
  const second = await boot(t, table)
  const resumed = await second.request('GET', `/projects/${projectId}/origin`)
  assert.equal(resumed.status, 200)
  assert.equal(resumed.json.syncMode, 'origin')
  assert.equal(resumed.json.remote.exists, true)

  const bad = await second.request('PUT', `/projects/${projectId}/settings`, { syncMode: 'remote' })
  assert.equal(bad.status, 400)

  // A project without that remote refuses origin and keeps its setting.
  const bareRepo = await initRepo(root, 'no-remote')
  const noRemoteId = await projectOf(second.service, bareRepo)
  const refused = await second.request('PUT', `/projects/${noRemoteId}/settings`, { syncMode: 'origin' })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.code, 'origin-missing')
  assert.equal((await second.request('GET', `/projects/${noRemoteId}/origin`)).json.syncMode, 'local')

  const upstreamMissing = await second.request('PUT', `/projects/${noRemoteId}/settings`, { syncMode: 'origin', remoteName: 'upstream' })
  assert.equal(upstreamMissing.status, 409)
  assert.equal(upstreamMissing.json.code, 'origin-missing')

  const upstream = await initBare(root, 'upstream.git')
  git(bareRepo, 'remote', 'add', 'upstream', upstream)
  const accepted = await second.request('PUT', `/projects/${noRemoteId}/settings`, { syncMode: 'origin', remoteName: 'upstream' })
  assert.equal(accepted.status, 200)
  const detected = (await second.request('GET', `/projects/${noRemoteId}/origin`)).json
  assert.equal(detected.syncMode, 'origin')
  assert.equal(detected.remoteName, 'upstream')
  assert.deepEqual(detected.remote, { name: 'upstream', exists: true, url: upstream })
})

test('local mode .roadmap/ sync commits locally and never touches the remote', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  const remoteBefore = git(bare, 'rev-parse', 'refs/heads/main')

  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)

  const pushed = await request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(pushed.status, 200)
  assert.equal(pushed.json.status, 'synced')
  assert.match(pushed.json.commit, /^[0-9a-f]{40}$/)
  assert.equal(pushed.json.push, null)
  assert.equal(git(repo, 'rev-parse', 'main'), pushed.json.commit)
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), remoteBefore, 'local mode must not push')
  assert.match(git(repo, 'show', '-s', '--format=%s', 'HEAD'), /^chore\(roadmap\): sync/)
})

test('origin mode .roadmap/ sync commits locally and pushes the configured remote', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const originBare = await initBare(root, 'origin.git')
  const mirror = await initBare(root, 'mirror.git')
  git(repo, 'remote', 'add', 'origin', originBare)
  git(repo, 'remote', 'add', 'mirror', mirror)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  git(repo, 'push', '-q', 'mirror', 'main')

  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)
  assert.equal((await request('PUT', `/projects/${projectId}/settings`, { syncMode: 'origin' })).status, 200)

  const beforeOrigin = git(originBare, 'rev-parse', 'refs/heads/main')
  const pushed = await request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(pushed.status, 200)
  assert.equal(pushed.json.status, 'synced')
  assert.equal(pushed.json.push.outcome, 'pushed')
  assert.equal(pushed.json.push.reason, null)
  assert.equal(pushed.json.push.remote, 'origin')
  assert.equal(pushed.json.push.commit, pushed.json.commit)
  assert.equal(git(repo, 'rev-parse', 'main'), pushed.json.commit)
  assert.equal(git(originBare, 'rev-parse', 'refs/heads/main'), pushed.json.commit)
  assert.notEqual(git(originBare, 'rev-parse', 'refs/heads/main'), beforeOrigin)
  assert.match(git(originBare, 'show', 'HEAD:.roadmap/manifest.json'), /schemaVersion/)

  // The target follows the per-project remote name, defaulting to origin.
  assert.equal((await request('PUT', `/projects/${projectId}/settings`, { remoteName: 'mirror' })).status, 200)
  await request('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm test' })
  const mirrored = await request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(mirrored.status, 200)
  assert.equal(mirrored.json.push.outcome, 'pushed')
  assert.equal(mirrored.json.push.remote, 'mirror')
  assert.equal(git(mirror, 'rev-parse', 'refs/heads/main'), mirrored.json.commit)
  assert.notEqual(git(originBare, 'rev-parse', 'refs/heads/main'), mirrored.json.commit)

  const status = (await request('GET', `/projects/${projectId}/origin`)).json
  assert.equal(status.remoteName, 'mirror')
  assert.equal(status.push.outcome, 'pushed')
  assert.equal(status.retryable, false)
})

test('a rejected push keeps the local commit, records the reason, and Retry pushes after the remote is fixed', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')

  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)
  await request('PUT', `/projects/${projectId}/settings`, { syncMode: 'origin' })
  const first = await request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(first.json.push.outcome, 'pushed')

  // Another machine moves the remote main, so the next push is rejected.
  const other = path.join(root, 'other')
  git(root, 'clone', '-q', bare, other)
  git(other, 'config', 'user.name', 'Other Machine')
  git(other, 'config', 'user.email', 'other@test.local')
  await fs.writeFile(path.join(other, 'other.txt'), 'from another machine\n', 'utf8')
  git(other, 'add', 'other.txt')
  git(other, 'commit', '-q', '-m', 'chore: move the remote ahead')
  git(other, 'push', '-q', 'origin', 'main')
  const remoteAhead = git(bare, 'rev-parse', 'refs/heads/main')

  await request('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm test' })
  const rejected = await request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(rejected.status, 200)
  assert.match(rejected.json.commit, /^[0-9a-f]{40}$/)
  assert.equal(rejected.json.push.outcome, 'failed')
  assert.equal(typeof rejected.json.push.reason, 'string')
  assert.ok(rejected.json.push.reason.length > 0, 'a rejected push records a reason')
  assert.equal(rejected.json.push.commit, rejected.json.commit)
  assert.ok(rejected.json.warnings.some(warning => warning.includes(rejected.json.push.reason)), 'the failed remote push is a visible warning')
  assert.equal(git(repo, 'rev-parse', 'main'), rejected.json.commit, 'the local commit is kept')
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), remoteAhead, 'a rejected push changes nothing on the remote')

  const recorded = (await request('GET', `/projects/${projectId}/origin`)).json
  assert.equal(recorded.push.outcome, 'failed')
  assert.equal(recorded.retryable, true)
  assert.equal(recorded.push.reason, rejected.json.push.reason)

  // The human resolves the divergence on the host; Retry pushes the kept commit.
  git(repo, 'push', '-q', '--force', 'origin', 'main')
  const retried = await request('POST', `/projects/${projectId}/origin/retry`, {})
  assert.equal(retried.status, 200)
  assert.equal(retried.json.push.outcome, 'pushed')
  assert.equal(retried.json.retryable, false)
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), rejected.json.commit)
})

test('an offline push keeps the local commit and Retry pushes once the remote is reachable', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  const remoteBefore = git(bare, 'rev-parse', 'refs/heads/main')

  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)
  await request('PUT', `/projects/${projectId}/settings`, { syncMode: 'origin' })
  git(repo, 'remote', 'set-url', 'origin', path.join(root, 'offline.git'))

  const failed = await request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(failed.status, 200)
  assert.equal(failed.json.push.outcome, 'failed')
  assert.ok(failed.json.push.reason.length > 0)
  assert.equal(git(repo, 'rev-parse', 'main'), failed.json.commit)
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), remoteBefore)

  git(repo, 'remote', 'set-url', 'origin', bare)
  const retried = await request('POST', `/projects/${projectId}/origin/retry`, {})
  assert.equal(retried.status, 200)
  assert.equal(retried.json.push.outcome, 'pushed')
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), failed.json.commit)
})

test('manual push and retry are refused while the project is in local mode', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)

  for (const route of ['push', 'retry']) {
    const res = await request('POST', `/projects/${projectId}/origin/${route}`, {})
    assert.equal(res.status, 409)
    assert.equal(res.json.code, 'origin-mode-required')
  }
})

test('manual push refuses during an integration and succeeds after it finishes', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')

  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)
  await request('PUT', `/projects/${projectId}/settings`, { syncMode: 'origin' })

  service.setIntegrating(projectId, { taskId: 'M1.1', step: 'merge' })
  const refused = await request('POST', `/projects/${projectId}/origin/push`, {})
  assert.equal(refused.status, 409)
  assert.equal(refused.json.code, 'integration-running')
  assert.equal((await request('GET', `/projects/${projectId}/origin`)).json.push, null)
  service.setIntegrating(projectId, null)

  const pushed = await request('POST', `/projects/${projectId}/origin/push`, {})
  assert.equal(pushed.status, 200)
  assert.equal(pushed.json.syncMode, 'origin')
  assert.equal(pushed.json.push.outcome, 'pushed')
  assert.equal(pushed.json.retryable, false)
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), pushed.json.commit)
})

test('post-merge .roadmap/ auto-sync pushes the new base commit in origin mode', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  const bare = await initBare(root, 'origin.git')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')

  const { service, request } = await boot(t)
  const projectId = await projectOf(service, repo)
  await request('PUT', `/projects/${projectId}/settings`, { syncMode: 'origin' })
  await request('POST', `/projects/${projectId}/sync/push`, {})

  // A board edit leaves the stored bundle ahead of the base branch; the
  // post-merge hook commits it and must push that new base commit.
  await request('PUT', `/projects/${projectId}/settings`, { verifyCommand: 'npm test' })
  await service.projectSyncAutoAfterMerge(projectId, 'M1.1')

  const head = git(repo, 'rev-parse', 'main')
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), head)
  const status = (await request('GET', `/projects/${projectId}/origin`)).json
  assert.equal(status.push.outcome, 'pushed')
  assert.equal(status.push.commit, head)
})

test('the git helper reports a configured remote and its URL, or null', async (t) => {
  const root = await tempRoot(t)
  const repo = await initRepo(root)
  assert.equal(await gitRemoteModule.remoteUrl(repo, 'origin'), null)
  git(repo, 'remote', 'add', 'origin', '/tmp/example.git')
  assert.equal(await gitRemoteModule.remoteUrl(repo, 'origin'), '/tmp/example.git')
  await assert.rejects(() => gitRemoteModule.remoteUrl(repo, '--upload-pack=evil'), TypeError)
})
