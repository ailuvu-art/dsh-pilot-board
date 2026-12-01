/**
 * Host test: the Master HTTP routes over the real service, real git, memory
 * tables and a real socket (M10.2). The API is JSON-only, even for empty POSTs.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { BASE_PATH, createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'

const ROADMAP = `# Roadmap: Master routes fixture

## M1: Foundation
### M1.1: CI setup
- Done when: pipeline green on PR
- Depends: —
`

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
let repo

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-master-routes-'))
  repo = path.join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  git(repo, 'add', '--', 'ROADMAP.md')
  git(repo, 'commit', '-q', '-m', 'roadmap')
})

after(async () => {
  if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

function fakeSessions() {
  let next = 0
  const created = []
  return {
    created,
    available: () => true,
    create: async (dir) => { created.push(dir); next += 1; return `m${next}` },
    deliver: async () => ({ ok: true }),
    isArchived: () => false,
    exists: async () => true,
    selectModel: async () => {},
    cancel: async () => {},
  }
}

const agents = {
  list: async () => [],
  models: async () => ({ choices: [{ provider: 'p', model: 'big', efforts: [] }] }),
}

function newService(masterSessions, sessions) {
  const config = resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 })
  return createRoadmapService({
    table: memoryTable(), config,
    masterSessions, masterProposals: memoryTable(), masterPorts: { sessions, agents, modelsPort: { check: async () => null } },
  })
}

async function serve(service) {
  const handler = createApiHandler({ service })
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (method, route, body, contentType = 'application/json') => {
    const headers = body === undefined ? {} : { 'content-type': contentType }
    const response = await fetch(`${origin}${BASE_PATH}${route}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  const stop = async () => { handler.close(); server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)) }
  return { call, stop }
}

test('master routes: info, open once then reuse, new conversation, model valid and invalid, JSON only', async () => {
  const sessions = fakeSessions()
  const service = newService(memoryTable(), sessions)
  const { call, stop } = await serve(service)
  try {
    const projectId = await service.projectForCwd(repo)
    const base = `/projects/${encodeURIComponent(projectId)}/master`

    const none = await call('GET', base)
    assert.equal(none.status, 200)
    assert.deepEqual([none.body.sessionId, none.body.state, none.body.model], [null, 'none', { kind: 'default' }])

    for (const [route, contentType, payload] of [['/open', 'text/plain', '{}'], ['/open', undefined, undefined], ['/new', 'text/plain', '{}']]) {
      const refused = await call('POST', `${base}${route}`, payload, contentType)
      assert.equal(refused.status, 415, `${route} ${contentType}`)
      assert.equal(refused.body.code, 'unsupported-media-type')
    }
    assert.equal(sessions.created.length, 0, 'a refused POST creates nothing')

    const opened = await call('POST', `${base}/open`, {})
    assert.equal(opened.status, 200)
    assert.deepEqual([opened.body.sessionId, opened.body.state], ['m1', 'ready'])
    assert.equal((await call('POST', `${base}/open`, {})).body.sessionId, 'm1')
    assert.equal(sessions.created.length, 1)
    assert.equal((await call('GET', base)).body.sessionId, 'm1')

    const renewed = await call('POST', `${base}/new`, {})
    assert.equal(renewed.status, 200)
    assert.deepEqual([renewed.body.sessionId, renewed.body.previous], ['m2', ['m1']])

    const set = await call('PUT', `${base}/model`, { selection: { kind: 'route', provider: 'p', model: 'big' } })
    assert.equal(set.status, 200)
    assert.deepEqual([set.body.model, set.body.modelPending], [{ kind: 'route', provider: 'p', model: 'big' }, true])

    const unavailable = await call('PUT', `${base}/model`, { selection: { kind: 'route', provider: 'p', model: 'gone' } })
    assert.deepEqual([unavailable.status, unavailable.body.code], [409, 'master-model-unavailable'])
    const malformed = await call('PUT', `${base}/model`, { selection: { kind: 'route', provider: 'p' } })
    assert.deepEqual([malformed.status, malformed.body.code], [400, 'invalid-master-model'])
    assert.deepEqual((await call('GET', base)).body.model, { kind: 'route', provider: 'p', model: 'big' })
  } finally {
    await stop()
    await service.close?.()
  }
})

test('a reloaded service over the same master table reuses the stored Master session', async () => {
  const table = memoryTable()
  const sessions = fakeSessions()
  const first = newService(table, sessions)
  let projectId
  try {
    projectId = await first.projectForCwd(repo)
    assert.equal((await first.masterOpen(projectId)).sessionId, 'm1')
  } finally {
    await first.close?.()
  }
  const second = newService(table, sessions)
  try {
    assert.equal(await second.projectForCwd(repo), projectId)
    const reopened = await second.masterOpen(projectId)
    assert.deepEqual([reopened.sessionId, reopened.state], ['m1', 'ready'])
    assert.equal(sessions.created.length, 1, 'no new session after reload')
  } finally {
    await second.close?.()
  }
})
