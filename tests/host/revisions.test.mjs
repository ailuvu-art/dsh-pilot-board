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
    assert.equal(route.path, '/api/roadmap-board')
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
      return tool.execute(args, { agent: { session: { header: { id: 'revision-author' }, cwd } } })
    },
    request(path, { method = 'GET', authorized = true } = {}) {
      return fetch(`http://127.0.0.1:${server.address().port}${BASE_PATH}${path}`, {
        method, headers: authorized ? { authorization: 'test-token' } : {},
      })
    },
  }
}

async function get(host, projectId, revisionId, status = 200) {
  const response = await host.request(`/projects/${projectId}/revisions/${revisionId}`)
  const row = await response.json()
  assert.equal(response.status, status, JSON.stringify(row))
  return row
}

async function roundTrip(t, useDurableStorage) {
  const root = await mkdtemp(join(tmpdir(), 'roadmap-revisions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  const storageRoot = join(root, 'storage')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-qb', 'main')
  await copyFile(new URL('../fixtures/ROADMAP.md', import.meta.url), join(cwd, 'ROADMAP.md'))
  git('add', 'ROADMAP.md')
  git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', 'Fixture')

  const host = await boot(cwd, useDurableStorage ? storageRoot : undefined)
  const rows = []
  let planV1Before
  try {
    assert.match(await host.call('roadmap_claim', { task_id: 'M1.1' }), /^Claimed M1\.1/)
    for (const [type, content, number] of [
      ['spec', '# Spec\n\nInitial scope.\n', 1],
      ['plan', '  # Plan v1\n\n- First step  \n', 1],
      ['plan', '# Plan v2\n\n- Changed step\r\n', 2],
    ]) {
      const text = await host.call('roadmap_submit_revision', { type, content })
      const [, projectId, id] = /\/projects\/([0-9a-f]+)\/revisions\/([0-9a-f-]{36})$/m.exec(text) ?? []
      assert.ok(id, text)
      const received = await get(host, projectId, id)
      assert.ok(Number.isSafeInteger(received.at), 'M3.3: a new row records its submission time')
      const row = { id, projectId, taskId: 'M1.1', type, author: 'revision-author', content, number, at: received.at }
      assert.deepEqual(received, row)
      rows.push(row)
      if (rows.length === 2) planV1Before = received
    }
    const [, planV1] = rows
    assert.equal(new Set(rows.map(row => row.id)).size, 3)
    assert.deepEqual(await get(host, planV1.projectId, planV1.id), planV1Before)
    for (const badId of ['not-a-uuid', '%ZZ']) {
      assert.match((await get(host, planV1.projectId, badId, 400)).code, /^(invalid-revision-id|bad-request)$/)
    }
    assert.equal((await get(host, planV1.projectId, '00000000-0000-0000-0000-000000000000', 404)).code, 'unknown-revision')
    assert.equal((await get(host, 'ffffffffffffffff', planV1.id, 404)).code, 'unknown-revision')
    const path = `/projects/${planV1.projectId}/revisions/${planV1.id}`
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      const response = await host.request(path, { method })
      assert.equal(response.status, 405)
      assert.equal(response.headers.get('allow'), 'GET')
      await response.text()
    }
    assert.equal((await host.request(path, { authorized: false })).status, 401)
    assert.deepEqual(await get(host, planV1.projectId, planV1.id), planV1Before)
  } finally {
    await host.close()
  }

  if (useDurableStorage) {
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read', storageRoot,
      rows[0].projectId, ...rows.map(row => row.id)], { encoding: 'utf8', timeout: 15_000 })
    const reopened = JSON.parse(output)
    assert.notEqual(reopened.pid, process.pid)
    assert.deepEqual(reopened.rows, rows)
    assert.deepEqual(reopened.rows[1], planV1Before)
    t.diagnostic(`DSH JSON ${require('@deepseek-ai/dsh-storage-json/package.json').version}; writer PID ${process.pid}; reader PID ${reopened.pid}; retrieved all three exact rows`)
  }
}

if (process.argv[2] === '--read') {
  const [, , , storageRoot, projectId, ...ids] = process.argv
  const host = await boot(undefined, storageRoot)
  try {
    const rows = await Promise.all(ids.map(id => get(host, projectId, id)))
    console.log(JSON.stringify({ pid: process.pid, rows }))
  } finally {
    await host.close()
  }
} else {
  test('revision GET validates malformed IDs through the service', async t => {
    const host = await boot()
    t.after(host.close)
    assert.equal((await get(host, 'test-project', 'invalid', 400)).code, 'invalid-revision-id')
  })
  test('registered revision tool and HTTP route preserve three immutable rows', t => roundTrip(t, false))
  test('a fresh process reopens the durable DSH domain and retrieves every exact revision', {
    skip: !durable && 'Set ROADMAP_REVISIONS_DSH=1 with DSH storage peers available to Node',
  }, t => roundTrip(t, true))
}
