/**
 * M3.2 — human decisions on exact revisions, end to end: the registered
 * revision tool creates real revisions, the real Host HTTP handler records
 * decisions, and (with DSH storage peers) a fresh process reads them back.
 *
 * Durable case: NODE_PATH=<DSH profile>/node_modules ROADMAP_REVISIONS_DSH=1 node --test tests/host/decisions.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { installHost, resolveConfig } from '../../index.mjs'
import { BASE_PATH } from '../../src/api.mjs'

const require = createRequire(import.meta.url)
const durable = process.env.ROADMAP_REVISIONS_DSH === '1'

async function boot(cwd, storageRoot) {
  const tools = new Map()
  const effects = []
  let route
  let backend, facility
  if (storageRoot !== undefined) {
    const { DomainFacility } = require('@deepseek-ai/dsh-storage-domain')
    const { JsonStorageBackend } = require('@deepseek-ai/dsh-storage-json')
    backend = new JsonStorageBackend(storageRoot)
    facility = new DomainFacility({ storage: { backend: { get: () => backend } }, emit() {} }, { backend: 'json' })
  }
  const services = {
    storageDomain: facility,
    workingDirectory: { get: session => session.cwd },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    webServer: { register: value => { route = value; return () => { route = undefined } } },
    connection: { requestRejection: req => req.headers.authorization === 'test-token' ? undefined : 401 },
  }
  const ctx = { get: name => services[name], on() {}, effect: fn => effects.push(fn()) }
  const host = installHost(ctx, resolveConfig())
  let server
  const close = async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      for (const dispose of effects.reverse()) await dispose()
    } finally {
      await facility?.closeAll()
      await backend?.close()
    }
  }
  try {
    await host.ready
    server = http.createServer(route.handler).listen(0, '127.0.0.1')
    await once(server, 'listening')
  } catch (error) {
    await close()
    throw error
  }
  return {
    close,
    call(name, args) {
      const tool = tools.get(name)
      assert.ok(tool, `missing registered tool ${name}`)
      return tool.execute(args, { agent: { session: { header: { id: 'decision-author' }, cwd } } })
    },
    async request(path, { method = 'GET', body, authorized = true, contentType = 'application/json' } = {}) {
      const headers = authorized ? { authorization: 'test-token' } : {}
      if (body !== undefined) headers['content-type'] = contentType
      const response = await fetch(`http://127.0.0.1:${server.address().port}${BASE_PATH}${path}`, {
        method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      })
      const text = await response.text()
      return { status: response.status, allow: response.headers.get('allow'), json: text ? JSON.parse(text) : null }
    },
  }
}

const decisionPath = (projectId, revisionId) => `/projects/${projectId}/revisions/${revisionId}/decision`

async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'roadmap-decisions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-qb', 'main')
  await copyFile(new URL('../fixtures/ROADMAP.md', import.meta.url), join(cwd, 'ROADMAP.md'))
  git('add', 'ROADMAP.md')
  git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', 'Fixture')
  return { cwd, storageRoot: join(root, 'storage') }
}

/** Claim M1.1 and submit two revisions of one type through the registered tool. */
async function submitTwo(host) {
  assert.match(await host.call('roadmap_claim', { task_id: 'M1.1' }), /^Claimed M1\.1/)
  const ids = []
  for (const content of ['# Revision v1\n', '# Revision v2\n']) {
    const text = await host.call('roadmap_submit_revision', { type: 'plan', content })
    const [, projectId, id] = /\/projects\/([0-9a-f]+)\/revisions\/([0-9a-f-]{36})$/m.exec(text) ?? []
    assert.ok(id, text)
    ids.push({ projectId, id })
  }
  return ids
}

async function scenario(t, useDurableStorage) {
  const { cwd, storageRoot } = await repo(t)
  const host = await boot(cwd, useDurableStorage ? storageRoot : undefined)
  let v1, v2, finalV1, finalV2
  try {
    [v1, v2] = await submitTwo(host)
    const { projectId } = v1
    const decide = (rev, body, options) => host.request(decisionPath(projectId, rev.id), { method: 'POST', body, ...options })
    const read = async rev => {
      const response = await host.request(decisionPath(projectId, rev.id))
      assert.equal(response.status, 200, JSON.stringify(response.json))
      return response.json
    }

    // Undecided revisions start at version 0.
    const undecidedV2 = await read(v2)
    assert.deepEqual(undecidedV2, { revisionId: v2.id, projectId, taskId: 'M1.1', version: 0, current: null, history: [] })

    // Unauthorized decisions are rejected before routing and write nothing.
    assert.equal((await decide(v1, { decision: 'approve', expectedVersion: 0 }, { authorized: false })).status, 401)
    assert.equal((await host.request(decisionPath(projectId, v1.id), { authorized: false })).status, 401)
    assert.equal((await read(v1)).version, 0)

    // 1. Approving v1 never approves v2.
    const approvedV1 = await decide(v1, { decision: 'approve', expectedVersion: 0, actor: 'spoofed' })
    assert.equal(approvedV1.status, 200, JSON.stringify(approvedV1.json))
    assert.equal(approvedV1.json.revisionId, v1.id)
    assert.deepEqual(approvedV1.json.current, { ...approvedV1.json.current, version: 1, decision: 'approve', reason: null, actor: 'human' })
    assert.deepEqual(await read(v2), undecidedV2)

    // 2. A change request without a reason is rejected.
    for (const body of [
      { decision: 'request-changes', expectedVersion: 0 },
      { decision: 'request-changes', reason: '   ', expectedVersion: 0 },
    ]) {
      const response = await decide(v2, body)
      assert.equal(response.status, 400)
      assert.equal(response.json.code, 'decision-reason-required')
    }
    assert.deepEqual(await read(v2), undecidedV2)
    const requested = await decide(v2, { decision: 'request-changes', reason: 'Split step 2.', expectedVersion: 0 })
    assert.equal(requested.status, 200, JSON.stringify(requested.json))
    assert.equal(requested.json.current.reason, 'Split step 2.')

    // 3. A stale view (still showing v2 undecided) cannot modify v2's decision.
    const stale = await decide(v2, { decision: 'approve', expectedVersion: 0 })
    assert.equal(stale.status, 409)
    assert.equal(stale.json.code, 'stale-decision')
    assert.equal(stale.json.currentVersion, 1)
    assert.deepEqual(await read(v2), requested.json)
    // A stale view that only knew v1 may decide v1 again, never v2.
    const staleV1 = await decide(v1, { decision: 'request-changes', reason: 'Old tab', expectedVersion: 1 })
    assert.equal(staleV1.status, 200)
    assert.deepEqual(await read(v2), requested.json)
    // A fresh view supersedes and keeps history.
    const fresh = await decide(v2, { decision: 'approve', expectedVersion: 1 })
    assert.equal(fresh.status, 200)
    assert.deepEqual(fresh.json.history.map(entry => entry.decision), ['request-changes', 'approve'])

    // Rejected inputs and routes.
    const cases = [
      [{ decision: 'approved', expectedVersion: 2 }, 400, 'invalid-decision'],
      [{ decision: 'approve' }, 400, 'invalid-decision'],
      [{ decision: 'approve', expectedVersion: '2' }, 400, 'invalid-decision'],
    ]
    for (const [body, status, code] of cases) {
      const response = await decide(v2, body)
      assert.equal(response.status, status, JSON.stringify(body))
      assert.equal(response.json.code, code)
    }
    assert.equal((await decide(v2, 'not json')).status, 400)
    assert.equal((await decide(v2, { decision: 'approve', expectedVersion: 2 }, { contentType: 'text/plain' })).status, 415)
    const unknownId = '00000000-0000-4000-8000-000000000000'
    assert.equal((await decide({ id: unknownId }, { decision: 'approve', expectedVersion: 0 })).json.code, 'unknown-revision')
    assert.equal((await host.request(decisionPath('ffffffffffffffff', v2.id), { method: 'POST', body: { decision: 'approve', expectedVersion: 2 } })).status, 404)
    assert.equal((await decide({ id: 'not-a-uuid' }, { decision: 'approve', expectedVersion: 0 })).json.code, 'invalid-revision-id')
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const response = await host.request(decisionPath(projectId, v2.id), { method })
      assert.equal(response.status, 405)
      assert.equal(response.allow, 'GET, POST')
    }
    finalV1 = await read(v1)
    finalV2 = await read(v2)
    assert.deepEqual(finalV2, fresh.json)
    // The revision rows themselves are untouched by decisions.
    const row = await host.request(`/projects/${projectId}/revisions/${v2.id}`)
    assert.deepEqual(row.json, { id: v2.id, projectId, taskId: 'M1.1', type: 'plan', author: 'decision-author', content: '# Revision v2\n', number: 2, at: row.json.at })
  } finally {
    await host.close()
  }

  if (useDurableStorage) {
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read', storageRoot, v1.projectId, v1.id, v2.id],
      { encoding: 'utf8', timeout: 15_000 })
    const reopened = JSON.parse(output)
    assert.notEqual(reopened.pid, process.pid)
    assert.deepEqual(reopened.decisions, [finalV1, finalV2])
    t.diagnostic(`writer PID ${process.pid}; reader PID ${reopened.pid}; v1 version ${finalV1.version}, v2 version ${finalV2.version}`)
  }
}

if (process.argv[2] === '--read') {
  const [, , , storageRoot, projectId, ...ids] = process.argv
  const host = await boot(undefined, storageRoot)
  try {
    const decisions = []
    for (const id of ids) decisions.push((await host.request(decisionPath(projectId, id))).json)
    console.log(JSON.stringify({ pid: process.pid, decisions }))
  } finally {
    await host.close()
  }
} else {
  test('decisions over HTTP: exact revision, required reason, stale views refused', t => scenario(t, false))
  test('decisions survive a fresh process on the durable DSH domain', {
    skip: !durable && 'Set ROADMAP_REVISIONS_DSH=1 with DSH storage peers available to Node',
  }, t => scenario(t, true))
}
