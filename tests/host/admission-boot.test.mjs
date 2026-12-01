/**
 * Host boot on DSH >= 0.2.3 and DSH <= 0.2.2:
 * - registers the HTTP prefix with auth: 'required'
 * - admits only live owner Peers on DSH >= 0.2.3, refuses non-owner (403) and
 *   missing/aborted Peers (401) with Cache-Control: no-store
 * - preserves connection.requestRejection on DSH <= 0.2.2
 * - closes open SSE streams when peer.signal aborts on logout while keeping
 *   other Peers' streams and M10 Master tools intact.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { apply, installHost, resolveConfig } from '../../index.mjs'

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-admission-'))
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' })
  git('init', '-qb', 'main')
  git('config', 'user.email', 'a@b')
  git('config', 'user.name', 't')
  fs.copyFileSync(new URL('../fixtures/ROADMAP.md', import.meta.url), path.join(root, 'ROADMAP.md'))
  git('add', '.')
  git('commit', '-qm', 'init')
  return root
}

function fakeCtx(root, connection) {
  const routes = [], disposers = [], tools = new Map()
  const sess = id => ({ header: { id }, cwd: root })
  const services = {
    tools: { register: d => { tools.set(d.name, d); return () => tools.delete(d.name) } },
    workingDirectory: { get: s => s.cwd },
    sessions: { get: id => (id === 's1' ? sess(id) : undefined) },
    webServer: { register: r => { routes.push(r); return () => routes.splice(routes.indexOf(r), 1) } },
    connection,
  }
  const effect = f => { disposers.push(f()) }
  const ctx = {
    get: n => services[n],
    effect,
    on() {},
    logger: { warn() {}, info() {} },
    inject: (names, callback) => callback({
      get: n => services[n],
      effect,
      ...Object.fromEntries(names.map(n => [n, services[n]])),
    }),
  }
  const exec = id => ({ agent: { session: sess(id) } })
  return {
    ctx,
    routes,
    tools,
    exec,
    dispose: async () => { for (const d of disposers.reverse()) await d?.() },
  }
}

/** Serve the registered route the way the DSH >= 0.2.3 web server does: the Peer is a trailing argument. */
async function serve(t, route, peers) {
  const srv = http.createServer((req, res) => route.handler(req, res, peers[req.headers['x-peer']])).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const checkView = async (peerKey) => {
    const res = await fetch(`${base}/view?sessionId=s1`, { headers: peerKey ? { 'x-peer': peerKey } : {} })
    if (res.status >= 400) {
      assert.equal(res.headers.get('cache-control'), 'no-store', 'an admission refusal is never cached')
      assert.equal(await res.text(), '', 'admission refusals carry an empty body')
    }
    return res.status
  }
  return { base, checkView }
}

test('admission boot: the API registers with auth required and admits only a live owner Peer', async (t) => {
  const root = repo()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const f = fakeCtx(root, {})
  t.after(() => f.dispose())
  await apply(f.ctx, {})
  assert.equal(f.routes.length, 1)
  assert.equal(f.routes[0].kind, 'prefix')
  assert.equal(f.routes[0].path, '/api/roadmap-board')
  assert.equal(f.routes[0].auth, 'required')
  assert.ok(f.tools.has('master_board_status'), 'M10 Master tools remain wired')

  const abortedController = new AbortController()
  abortedController.abort()
  const { checkView } = await serve(t, f.routes[0], {
    owner: { principal: { kind: 'owner' }, signal: new AbortController().signal },
    guest: { principal: { kind: 'guest' }, signal: new AbortController().signal },
    aborted: { principal: { kind: 'owner' }, signal: abortedController.signal },
  })
  assert.equal(await checkView('owner'), 200)
  assert.equal(await checkView('guest'), 403)
  assert.equal(await checkView('aborted'), 401)
  assert.equal(await checkView(undefined), 401)
})

test('admission boot: a DSH <= 0.2.2 Host still decides through requestRejection with no-store refusals', async (t) => {
  const root = repo()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const f = fakeCtx(root, {
    requestRejection: req => {
      if (req.headers['x-peer'] === 'owner') return undefined
      if (req.headers['x-peer'] === 'forbidden') return 403
      return 401
    },
  })
  t.after(() => f.dispose())
  await apply(f.ctx, {})
  const { checkView } = await serve(t, f.routes[0], {
    owner: { principal: { kind: 'owner' }, signal: new AbortController().signal },
  })
  assert.equal(await checkView('owner'), 200)
  assert.equal(await checkView('forbidden'), 403)
  assert.equal(await checkView(undefined), 401)
})

function openSseReader(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const frames = []
  let buffer = ''
  let ended = false
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) {
        ended = true
        return
      }
      buffer += decoder.decode(value, { stream: true })
      let at
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        if (raw.startsWith('data: ')) frames.push(JSON.parse(raw.slice(6)))
      }
    }
  })()
  return { frames, pump, ended: () => ended }
}

test('admission boot: aborting peer.signal on logout closes open SSE streams over HTTP', async (t) => {
  const root = repo()
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const f = fakeCtx(root, {})
  t.after(() => f.dispose())
  const host = installHost(f.ctx, resolveConfig())
  await host.ready

  const ctrlA = new AbortController()
  const ctrlB = new AbortController()
  const { base, checkView } = await serve(t, f.routes[0], {
    peerA: { principal: { kind: 'owner' }, signal: ctrlA.signal },
    peerB: { principal: { kind: 'owner' }, signal: ctrlB.signal },
  })

  const initialView = await (await fetch(`${base}/view?sessionId=s1`, { headers: { 'x-peer': 'peerA' } })).json()
  const projectId = initialView.project.projectId
  const streamUrl = `${base}/stream?projectId=${encodeURIComponent(projectId)}`

  const resA = await fetch(streamUrl, { headers: { 'x-peer': 'peerA' } })
  const resB = await fetch(streamUrl, { headers: { 'x-peer': 'peerB' } })
  assert.equal(resA.status, 200)
  assert.equal(resB.status, 200)

  const streamA = openSseReader(resA)
  const streamB = openSseReader(resB)
  const until = async (pred) => {
    for (let i = 0; i < 100 && !pred(); i++) await new Promise(r => setTimeout(r, 20))
    assert.ok(pred())
  }
  await until(() => streamA.frames.length >= 1 && streamB.frames.length >= 1)
  assert.equal(host.api.openStreams(), 2)

  const within = (promise, label, ms = 2000) => {
    let timer
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms) }),
    ]).finally(() => clearTimeout(timer))
  }

  // Peer A logs out -> DSH aborts peerA.signal.
  ctrlA.abort()
  await within(streamA.pump, 'peerA SSE stream to close on abort')
  assert.equal(streamA.ended(), true, 'peerA SSE HTTP stream reaches EOF on peer.signal abort')
  assert.equal(host.api.openStreams(), 1)
  assert.equal(streamB.ended(), false, 'peerB SSE HTTP stream stays open')
  assert.equal(await checkView('peerA'), 401, 'aborted peerA is refused on subsequent HTTP requests')

  // Mutate board state: peerB receives the new frame, peerA does not.
  const countABefore = streamA.frames.length
  await f.tools.get('roadmap_claim').execute({ task_id: 'M1.1' }, f.exec('s1'))
  await until(() => streamB.frames.at(-1)?.milestones[0]?.tasks[0]?.status === 'in_progress')
  assert.equal(streamA.frames.length, countABefore)

  // Peer B logs out -> last stream closes cleanly.
  ctrlB.abort()
  await within(streamB.pump, 'peerB SSE stream to close on abort')
  assert.equal(streamB.ended(), true)
  assert.equal(host.api.openStreams(), 0)
})
