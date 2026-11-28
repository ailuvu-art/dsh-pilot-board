/**
 * M3.3 — the board's review flow over the real Host HTTP API: list a task's
 * revisions, read each, approve spec v1, request changes to plan v1, approve
 * plan v2, and read every decision back on the right revision ID (with DSH
 * storage peers, from a fresh process).
 *
 * Durable case: NODE_PATH=<DSH profile>/node_modules ROADMAP_REVISIONS_DSH=1 node --test tests/host/revision-review.test.mjs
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
      return tool.execute(args, { agent: { session: { header: { id: 'review-author' }, cwd } } })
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


async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'roadmap-review-'))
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

/** What the board shows per revision: ID, type, version, current decision and reason. */
const shown = list => list.revisions.map(row => ({
  id: row.id, type: row.type, version: row.version,
  decision: row.decision?.current?.decision ?? null, reason: row.decision?.current?.reason ?? null,
}))

async function scenario(t, useDurableStorage) {
  const { cwd, storageRoot } = await repo(t)
  const host = await boot(cwd, useDurableStorage ? storageRoot : undefined)
  let projectId, expected
  try {
    assert.match(await host.call('roadmap_claim', { task_id: 'M1.1' }), /^Claimed M1\.1/)
    const ids = {}
    for (const [key, type, content] of [['spec1', 'spec', '# Spec\n'], ['plan1', 'plan', '# Steps\n- a\n'], ['plan2', 'plan', '# Steps\n- a\n- b\n']]) {
      const text = await host.call('roadmap_submit_revision', { type, content })
      const match = /\/projects\/([0-9a-f]+)\/revisions\/([0-9a-f-]{36})$/m.exec(text)
      assert.ok(match, text)
      projectId = match[1]
      ids[key] = match[2]
    }
    const list = async (query = '') => {
      const response = await host.request(`/projects/${projectId}/revisions${query}`)
      assert.equal(response.status, 200, JSON.stringify(response.json))
      return response.json
    }
    const decide = async (id, body) => {
      const response = await host.request(`/projects/${projectId}/revisions/${id}/decision`, { method: 'POST', body })
      assert.equal(response.status, 200, JSON.stringify(response.json))
      return response.json
    }

    const before = await list()
    assert.deepEqual(shown(before), [
      { id: ids.spec1, type: 'spec', version: 1, decision: null, reason: null },
      { id: ids.plan1, type: 'plan', version: 1, decision: null, reason: null },
      { id: ids.plan2, type: 'plan', version: 2, decision: null, reason: null },
    ])
    assert.ok(before.revisions.every(row => !('content' in row) && row.taskId === 'M1.1' && row.author === 'review-author'))
    assert.deepEqual((await list('?taskId=M1.1')).revisions, before.revisions)
    assert.deepEqual((await list('?taskId=M1.2')).revisions, [])

    // The board's flow: each decision carries the version the list showed.
    await decide(ids.spec1, { decision: 'approve', expectedVersion: before.revisions[0].decision.version })
    await decide(ids.plan1, { decision: 'request-changes', reason: 'Split step 2.', expectedVersion: before.revisions[1].decision.version })
    // Compare reads both plan bodies by ID.
    const plan1 = await host.request(`/projects/${projectId}/revisions/${ids.plan1}`)
    const plan2 = await host.request(`/projects/${projectId}/revisions/${ids.plan2}`)
    assert.deepEqual([plan1.json.content, plan2.json.content], ['# Steps\n- a\n', '# Steps\n- a\n- b\n'])
    await decide(ids.plan2, { decision: 'approve', reason: 'Looks right.', expectedVersion: before.revisions[2].decision.version })

    expected = [
      { id: ids.spec1, type: 'spec', version: 1, decision: 'approve', reason: null },
      { id: ids.plan1, type: 'plan', version: 1, decision: 'request-changes', reason: 'Split step 2.' },
      { id: ids.plan2, type: 'plan', version: 2, decision: 'approve', reason: 'Looks right.' },
    ]
    assert.deepEqual(shown(await list()), expected)

    // Rejections.
    assert.equal((await host.request(`/projects/${projectId}/revisions`, { authorized: false })).status, 401)
    assert.equal((await host.request('/projects/ffffffffffffffff/revisions')).json.code, 'unknown-project')
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await host.request(`/projects/${projectId}/revisions`, { method })
      assert.equal(response.status, 405)
      assert.equal(response.allow, 'GET')
    }
  } finally {
    await host.close()
  }

  if (useDurableStorage) {
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read', storageRoot, projectId],
      { encoding: 'utf8', timeout: 15_000 })
    const reopened = JSON.parse(output)
    assert.notEqual(reopened.pid, process.pid)
    assert.deepEqual(shown(reopened.list), expected)
  }
}

if (process.argv[2] === '--read') {
  const [, , , storageRoot, projectId] = process.argv
  const host = await boot(undefined, storageRoot)
  try {
    console.log(JSON.stringify({ pid: process.pid, list: (await host.request(`/projects/${projectId}/revisions`)).json }))
  } finally {
    await host.close()
  }
} else {
  test('board review over HTTP: list, decide spec v1 / plan v1 / plan v2, read back on the right IDs', t => scenario(t, false))
  test('board review decisions survive a fresh process on the durable DSH domain', {
    skip: !durable && 'Set ROADMAP_REVISIONS_DSH=1 with DSH storage peers available to Node',
  }, t => scenario(t, true))
}
