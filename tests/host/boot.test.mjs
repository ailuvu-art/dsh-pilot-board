import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { apply, installHost, resolveConfig } from '../../index.mjs'
import { DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC, FEEDBACK_DOMAIN_SPEC, AGENTS_DOMAIN_SPEC } from '../../src/core/store.mjs'

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-boot-'))
  const main = path.join(root, 'main'), wt = path.join(root, 'wt')
  fs.mkdirSync(main)
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' })
  git(main, 'init', '-qb', 'main'); git(main, 'config', 'user.email', 'a@b'); git(main, 'config', 'user.name', 't')
  fs.copyFileSync(new URL('../fixtures/ROADMAP.md', import.meta.url), path.join(main, 'ROADMAP.md'))
  git(main, 'add', '.'); git(main, 'commit', '-qm', 'init'); git(main, 'worktree', 'add', '-q', wt, '-b', 'feat')
  return { root, main, wt }
}

function fakeCtx(cwds) {
  const tools = new Map(), handlers = {}, routes = [], disposers = []
  const sess = id => ({ header: { id }, cwd: cwds[id] })
  const services = {
    tools: { register: d => { tools.set(d.name, d); return () => tools.delete(d.name) } },
    workingDirectory: { get: s => s.cwd, set: async (_agent, dir) => dir },
    sessions: { get: id => (id in cwds ? sess(id) : undefined) },
    webServer: { register: r => { routes.push(r); return () => routes.splice(routes.indexOf(r), 1) } },
    connection: { requestRejection: () => undefined },
  }
  // Cordis-style inject: run the callback once every named service exists,
  // whether that is now or later (a cold start can order providers after us).
  const waiting = []
  const effect = f => { disposers.push(f()) }
  const fire = () => {
    for (const w of [...waiting]) {
      if (w.names.every(n => services[n] !== undefined)) {
        waiting.splice(waiting.indexOf(w), 1)
        w.callback({ get: n => services[n], effect, ...Object.fromEntries(w.names.map(n => [n, services[n]])) })
      }
    }
  }
  const ctx = {
    get: n => services[n], effect,
    // Cordis keeps every listener of an event; handlers[n] fans out to all of them.
    on: (n, f) => { const prev = handlers[n]; handlers[n] = prev === undefined ? f : (...a) => { prev(...a); f(...a) } }, logger: { warn() {}, info() {} },
    inject: (names, callback) => { waiting.push({ names, callback }); fire() },
  }
  const exec = id => ({ agent: { session: sess(id) } })
  const dispose = async () => { for (const d of disposers.reverse()) await d?.() }
  /** Remove a service now and make it available later, as a late provider would. */
  const late = name => { const svc = services[name]; delete services[name]; return () => { services[name] = svc; fire() } }
  return { ctx, tools, handlers, routes, exec, dispose, late }
}

test('host boot: HTTP API and tools register when webServer and tools appear after activation', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.main })
  const provideWeb = f.late('webServer')
  const provideTools = f.late('tools')
  await apply(f.ctx, {})
  assert.equal(f.routes.length, 0)
  assert.equal(f.tools.size, 0)

  provideWeb()
  provideTools()
  assert.equal(f.routes.length, 1, 'the HTTP API registers once webServer exists')
  assert.ok(f.tools.has('roadmap_status'), 'tools register once the tools service exists')

  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/roadmap-board/view?sessionId=s1`)
  assert.equal(res.status, 200)
  await f.dispose()
  assert.equal(f.routes.length, 0)
})

test('host boot: tools in two worktrees share one board; HTTP approve; auto-release; dispose', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.main, s2: r.wt })
  assert.equal(await apply(f.ctx, {}), undefined, 'Cordis rejects non-function apply results')
  assert.deepEqual([...f.tools.keys()].sort(), ['master_activity', 'master_board_status', 'master_list_agents', 'master_message_session', 'master_propose_agent_remove', 'master_propose_agent_upsert', 'master_propose_milestone_add', 'master_propose_milestone_drop', 'master_propose_milestone_restore', 'master_propose_model_map', 'master_stop_session', 'roadmap_acknowledge', 'roadmap_ask', 'roadmap_attach_artifact', 'roadmap_block', 'roadmap_claim', 'roadmap_note', 'roadmap_report_qa', 'roadmap_status', 'roadmap_submit', 'roadmap_submit_revision', 'roadmap_unblock'])
  const call = (name, args, id) => f.tools.get(name).execute(args, f.exec(id))
  assert.match(await call('roadmap_claim', { task_id: 'M1.1' }, 's1'), /^Claimed M1\.1/)
  assert.match(await call('roadmap_claim', { task_id: 'M1.1' }, 's2'), /already-claimed/)
  assert.match(await call('roadmap_submit', { task_id: 'M1.1', summary: 'ci ok' }, 's1'), /review/)

  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const view = await (await fetch(`${base}/view?sessionId=s2`)).json()
  assert.equal(view.milestones[0].tasks[0].status, 'review')
  const approved = await (await fetch(`${base}/tasks/M1.1/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: view.project.projectId }) })).json()
  assert.deepEqual(approved.milestones[0].progress, { done: 1, total: 2 })

  assert.match(await call('roadmap_claim', { task_id: 'M1.2' }, 's2'), /^Claimed M1\.2/)
  f.handlers['session/event']({ header: { id: 's2' } }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'boom' } } } })
  let status
  for (let i = 0; i < 100 && status !== 'todo'; i++) {
    await new Promise(res => setTimeout(res, 20))
    const after = await (await fetch(`${base}/view?projectId=${view.project.projectId}`)).json()
    status = after.milestones[0].tasks[1].status
  }
  assert.equal(status, 'todo')

  await f.dispose()
  assert.equal(f.tools.size, 0)
  assert.equal(f.routes.length, 0)
})

/**
 * A storage facility double shaped like DSH's DomainFacility: `open` records
 * the domain name and loads every declared table of the spec (that is what
 * makes an eagerly opened archive table expensive), and `table(name)` serves a
 * memory-backed handle.
 * @param {Map<string, Map<string, Map<string, unknown>>>} medium domain → table → records
 */
function fakeFacility(medium) {
  const opens = []
  const loads = []
  /** @type {{ spec: any, handle: any } | null} last opened domain, so a test can reuse the Host's handle */
  let last = null
  const open = async (spec) => {
    opens.push(spec.name)
    const tables = Object.keys(spec.tables)
    for (const name of tables) loads.push(`${spec.name}/${name}`)
    const records = new Map(tables.map((name) => [name, medium.get(spec.name)?.get(name) ?? new Map()]))
    medium.set(spec.name, records)
    const handle = {
      table: (name) => ({
        get: (key) => records.get(name).get(key),
        entries: () => records.get(name).entries(),
        put: async (key, value) => { records.get(name).set(key, value) },
        delete: async (key) => records.get(name).delete(key),
      }),
      close: async () => {},
    }
    last = { spec, handle }
    return handle
  }
  return { open, opens, loads, last: () => last }
}

/**
 * Minimal spec shapes: the Host only needs `name` and the table names, and a
 * plain `{ parse: v => v }` stands in for a zod schema (the real schemas are
 * exercised through DSH's own domain open, which the fake facility mirrors).
 * @param {string} name @param {string[]} tables
 */
function fakeSpec(name, tables) {
  const pass = { parse: (value) => value }
  return { name, version: 1, layout: 'per-record', tables: Object.fromEntries(tables.map((table) => [table, { valueSchema: pass }])) }
}

test('boot: normal load opens only the active domain; the archive domain opens on the first compaction', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const medium = new Map([[`${ARCHIVE_DOMAIN_SPEC.name}`, new Map([['archives', new Map()]])]])
  const specs = {
    roadmapDomainSpec: () => fakeSpec(`${DOMAIN_SPEC.name}`, ['projects']),
    roadmapArchiveDomainSpec: () => fakeSpec(`${ARCHIVE_DOMAIN_SPEC.name}`, ['archives']),
  }
  function start() {
    const facility = fakeFacility(medium)
    const f = fakeCtx({ s1: r.main })
    const get = f.ctx.get
    f.ctx.get = name => name === 'storageDomain' ? facility : get(name)
    return { facility, f, host: installHost(f.ctx, resolveConfig(), specs) }
  }
  const { facility, f, host } = start()
  await host.ready
  const service = host.service
  const id = await service.projectForCwd(r.main)
  const op = { sessionId: 's1', cwd: r.main, taskId: 'M1.1' }
  await service.claim(op)
  for (let i = 0; i < 51; i++) await service.note({ ...op, text: `note ${i}` })
  await service.submit({ ...op, text: 'done' })
  assert.deepEqual(facility.loads, [`${DOMAIN_SPEC.name}/projects`])
  await service.approve({ projectId: id, taskId: op.taskId })
  assert.deepEqual(facility.loads, [`${DOMAIN_SPEC.name}/projects`, `${ARCHIVE_DOMAIN_SPEC.name}/archives`])
  const archived = medium.get(`${ARCHIVE_DOMAIN_SPEC.name}`).get('archives')
  assert.equal(archived.size, 4)
  await f.dispose()

  const restart = start()
  await restart.host.ready
  const view = await restart.host.service.refresh(id, { force: true })
  assert.equal(view.milestones[0].tasks[0].status, 'done')
  assert.deepEqual(restart.facility.opens, [`${DOMAIN_SPEC.name}`])
  assert.deepEqual(restart.facility.loads, [`${DOMAIN_SPEC.name}/projects`])
  await restart.f.dispose()
})

test('host boot: claimed tasks carry the live agent tree on /view and the SSE stream', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.main })
  const get = f.ctx.get
  const child = { id: 'c1', createdAt: 2, isSeeded: false, parentSession: 's1', origin: 'subagent' }
  const archived = []
  const sessionQuery = {
    filterSessions: async () => [{ header: { id: 's1', createdAt: 1, isSeeded: false }, live: true }, { header: child, live: true }],
    inspectSession: async (id, read) => read({ snapshotEvents: () => id === 'c1'
      ? [{ type: 'subagent/descriptor', data: { label: 'impl-1' } }, { type: 'model/selection', data: { provider: 'p', model: 'm', reasoningEffort: 'high' } }]
      : [{ type: 'agent-preset/selected', data: { agentPreset: 'default' } }] }),
  }
  f.ctx.get = name => name === 'sessionQuery' ? sessionQuery : name === 'workspaceRegistry' ? { archivedSessionIds: archived } : get(name)
  await apply(f.ctx, {})
  const call = (name, args, id) => f.tools.get(name).execute(args, f.exec(id))
  assert.match(await call('roadmap_claim', { task_id: 'M1.1' }, 's1'), /^Claimed M1\.1/)

  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const first = await (await fetch(`${base}/view?sessionId=s1`)).json()
  assert.equal(first.milestones[0].tasks[0].activity.sessionId, 's1')
  assert.equal(first.milestones[0].tasks[1].activity, null)
  const projectId = first.project.projectId

  // Open the stream, then let the rebuild land and a live turn start.
  const frames = []
  const controller = new AbortController()
  const stream = await fetch(`${base}/stream?projectId=${encodeURIComponent(projectId)}`, { signal: controller.signal })
  const reader = stream.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        let at
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, at)
          buffer = buffer.slice(at + 2)
          if (frame.startsWith('data: ')) frames.push(JSON.parse(frame.slice(6)))
        }
      }
    } catch {}
  })()
  const until = async (predicate) => {
    for (let i = 0; i < 150 && !predicate(); i++) await new Promise(res => setTimeout(res, 20))
    assert.ok(predicate())
  }
  const activity = () => frames.at(-1)?.milestones[0].tasks[0].activity
  await until(() => activity()?.children?.[0]?.name === 'impl-1')
  assert.deepEqual(activity(), {
    sessionId: 's1', name: 'main', preset: 'default', state: 'idle',
    children: [{ sessionId: 'c1', name: 'impl-1', provider: 'p', model: 'm', effort: 'high', state: 'idle', children: [] }],
  })
  f.handlers['session/event']({ header: child }, { type: 'turn/start', data: { turn: 1 } })
  await until(() => activity()?.children?.[0]?.state === 'working')
  f.handlers['session/event']({ header: child }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await until(() => activity()?.children?.[0]?.state === 'idle')
  archived.push('c1')
  f.handlers['workspace/session-archived']({ sessionId: 'c1' })
  await until(() => activity()?.children?.length === 0)
  const view = await (await fetch(`${base}/view?projectId=${encodeURIComponent(projectId)}`)).json()
  assert.deepEqual(view.milestones[0].tasks[0].activity.children, [])

  controller.abort()
  await pump
  await f.dispose()
})

test('host boot: /capabilities reports start once a sessionController exists', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.main })
  const get = f.ctx.get
  let controller
  f.ctx.get = name => name === 'sessionController' ? controller : get(name)
  await apply(f.ctx, {})
  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const url = `http://127.0.0.1:${srv.address().port}/api/roadmap-board/capabilities`
  assert.deepEqual(await (await fetch(url)).json(), { start: false })
  controller = { create: async () => ({ sessionId: 'S-new' }), resolveAgent: async () => ({ error: { code: 'session/not-found' } }) }
  assert.deepEqual(await (await fetch(url)).json(), { start: true }, 'a sessionController provided later is noticed')
  await f.dispose()
})

test('host boot: milestone feedback persists in its own lazily opened domain and survives a restart', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const medium = new Map()
  const specs = {
    roadmapDomainSpec: () => fakeSpec(`${DOMAIN_SPEC.name}`, ['projects']),
    roadmapArchiveDomainSpec: () => fakeSpec(`${ARCHIVE_DOMAIN_SPEC.name}`, ['archives']),
    roadmapFeedbackDomainSpec: () => fakeSpec(`${FEEDBACK_DOMAIN_SPEC.name}`, ['feedback']),
  }
  async function start() {
    const facility = fakeFacility(medium)
    const f = fakeCtx({ s1: r.main })
    const get = f.ctx.get
    f.ctx.get = name => name === 'storageDomain' ? facility : get(name)
    const host = installHost(f.ctx, resolveConfig(), specs)
    await host.ready
    const srv = http.createServer(f.routes[0].handler).listen(0)
    await new Promise(res => srv.on('listening', res))
    t.after(() => srv.close())
    const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
    const send = async (method, path, body) => {
      const res = await fetch(`${base}${path}`, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }
    return { facility, f, host, send }
  }

  const first = await start()
  const projectId = await first.host.service.projectForCwd(r.main)
  const before = await first.host.service.readView(projectId)
  assert.deepEqual(first.facility.opens, [`${DOMAIN_SPEC.name}`], 'a normal load does not open the feedback domain')
  const path = `/projects/${encodeURIComponent(projectId)}/milestones/M1/feedback`
  const created = await first.send('POST', path, { text: 'Needs docs.', category: 'change' })
  assert.equal(created.status, 201)
  assert.equal(created.body.feedback.actor, 'human')
  assert.deepEqual(first.facility.opens, [`${DOMAIN_SPEC.name}`, `${FEEDBACK_DOMAIN_SPEC.name}`])
  const closed = await first.send('POST', `/projects/${encodeURIComponent(projectId)}/feedback/${created.body.feedback.id}/resolve`, { version: 1, reason: 'later' })
  assert.equal(closed.status, 200)
  assert.equal(closed.body.feedback.status, 'closed')
  await first.f.dispose()

  const second = await start()
  const listed = await second.send('GET', path)
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.body.feedback.map(item => [item.text, item.status, item.version, item.resolution.reason]), [['Needs docs.', 'closed', 2, 'later']])
  const after = await second.host.service.readView(projectId)
  assert.deepEqual(after.milestones.map(m => [m.progress, m.tasks.map(task => task.status)]), before.milestones.map(m => [m.progress, m.tasks.map(task => task.status)]))
  await second.f.dispose()
})

test('unload during resolve persists a retryable refusal before closing storage', async t => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const medium = new Map()
  const specs = { roadmapDomainSpec: () => fakeSpec(DOMAIN_SPEC.name, ['projects']) }
  const queued = [], durable = []
  const session = { header: { id: 's1' } }
  const agent = { session, followup: msg => queued.push(msg) }
  const sessions = { get: id => id === 's1' ? session : undefined, async flush() {
    durable.push(...queued.splice(0).map(message => ({ type: 'agent/inbox/spliced', data: { target: 'next-turn', inserted: [message] } })))
    return true
  } }
  const persistence = { flush: () => sessions.flush(), open: async () => ({ read: async () => ({ events: durable }), close: async () => {} }) }
  function start(resolveAgent) {
    const f = fakeCtx({ s1: r.main })
    const facility = fakeFacility(medium)
    const storageDomain = { async open(spec) {
      const domain = await facility.open(spec)
      let closed = false
      return { close: async () => { closed = true }, table(name) {
        const table = domain.table(name)
        return { ...table, async put(key, value) {
          assert.equal(closed, false, 'cannot write a closed domain')
          await table.put(key, value)
        } }
      } }
    } }
    const deps = { storageDomain, sessionController: { resolveAgent }, sessions, sessionPersistence: persistence }
    const get = f.ctx.get
    f.ctx.get = name => deps[name] ?? get(name)
    return { f, host: installHost(f.ctx, resolveConfig(), specs) }
  }
  const entered = Promise.withResolvers()
  const resolve = Promise.withResolvers()
  const first = start(() => { entered.resolve(); return resolve.promise })
  await first.host.ready
  const { service } = first.host
  const projectId = await service.projectForCwd(r.main)
  const board = { projectId }
  await service.claim({ cwd: r.main, sessionId: 's1', taskId: 'M1.1' })
  const question = await service.askQuestion({ cwd: r.main, sessionId: 's1' }, { text: 'Choice?' })
  const request = { questionId: question.id, text: 'Use A' }
  const pending = service.replyQuestion(board, request)
  pending.catch(() => {})
  await entered.promise
  const stopped = first.f.dispose()
  await new Promise(resolve => setImmediate(resolve))
  resolve.resolve({ agent })
  await stopped
  const failed = await pending
  assert.equal(failed.reply.status, 'failed')
  assert.equal(durable.length + queued.length, 0)
  const second = start(async () => ({ agent }))
  await second.host.ready
  t.after(() => second.f.dispose())
  assert.deepEqual(second.host.service.listQuestions(board), [failed])
  const retried = await second.host.service.retryQuestion(board, request)
  assert.equal(retried.reply.status, 'delivered')
  assert.equal(retried.reply.messageId, failed.reply.messageId)
  assert.deepEqual(await second.host.service.retryQuestion(board, request), retried)
  assert.equal(durable.length, 1)
})

test('dispose stops the integrator and awaits its runs before closing the service', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.main })
  const host = installHost(f.ctx, resolveConfig())
  await host.ready
  const order = []
  const settled = Promise.withResolvers()
  host.integrator.stop = () => { order.push('stop') }
  host.integrator.settledAll = () => { order.push('settledAll'); return settled.promise }
  const close = host.service.close.bind(host.service)
  host.service.close = async () => { order.push('close'); return close() }
  const disposed = f.dispose()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(order, ['stop', 'settledAll'], 'the service stays open while a run finishes')
  settled.resolve()
  await disposed
  assert.deepEqual(order, ['stop', 'settledAll', 'close'])
})

test('host boot: agents created from a worktree land in .agent/agents of the main working tree', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.wt })
  await apply(f.ctx, {})
  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const view = await (await fetch(`${base}/view?sessionId=s1`)).json()
  const res = await fetch(`${base}/projects/${encodeURIComponent(view.project.projectId)}/agents`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' }),
  })
  assert.equal(res.status, 201)
  assert.ok(fs.existsSync(path.join(r.main, '.agent/agents/reviewer.md')))
  assert.equal(fs.existsSync(path.join(r.wt, '.agent')), false)
  await f.dispose()
})

test('host boot: model mappings persist in the lazily opened agents domain', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const medium = new Map()
  const specs = {
    roadmapDomainSpec: () => fakeSpec(`${DOMAIN_SPEC.name}`, ['projects']),
    roadmapArchiveDomainSpec: () => fakeSpec(`${ARCHIVE_DOMAIN_SPEC.name}`, ['archives']),
    roadmapFeedbackDomainSpec: () => fakeSpec(`${FEEDBACK_DOMAIN_SPEC.name}`, ['feedback']),
    roadmapAgentsDomainSpec: () => fakeSpec(`${AGENTS_DOMAIN_SPEC.name}`, ['mappings', 'delegations']),
  }
  const catalog = { default: { provider: 'omni', model: 'codex' }, groups: [{ id: 'omni', name: 'Omni', models: [{ id: 'codex', name: 'Codex' }] }], failures: [] }
  async function start() {
    const facility = fakeFacility(medium)
    const f = fakeCtx({ s1: r.main })
    const get = f.ctx.get
    const extra = {
      storageDomain: facility,
      sessionController: { modelCatalog: async () => catalog },
      agentDefaultModel: { currentSelection: () => catalog.default },
      llm: { resolveCallConfig: async () => ({}) },
    }
    f.ctx.get = name => (name in extra ? extra[name] : get(name))
    const host = installHost(f.ctx, resolveConfig(), specs)
    await host.ready
    const srv = http.createServer(f.routes[0].handler).listen(0)
    await new Promise(res => srv.on('listening', res))
    t.after(() => srv.close())
    const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
    const send = async (method, p, body) => {
      const res = await fetch(`${base}${p}`, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: res.status, body: await res.json() }
    }
    return { facility, f, host, send }
  }
  const first = await start()
  const projectId = await first.host.service.projectForCwd(r.main)
  assert.deepEqual(first.facility.opens, [`${DOMAIN_SPEC.name}`], 'a normal load does not open the agents domain')
  const agentsPath = `/projects/${encodeURIComponent(projectId)}/agents`
  await first.send('POST', agentsPath, { name: 'qa', description: 'Checks.', body: 'Check.' })
  const mapped = await first.send('PUT', `${agentsPath}/qa/model`, { selection: { kind: 'route', provider: 'omni', model: 'codex' } })
  assert.equal(mapped.status, 200, JSON.stringify(mapped.body))
  assert.equal(mapped.body.agent.status, 'ready')
  assert.ok(first.facility.opens.includes(`${AGENTS_DOMAIN_SPEC.name}`))
  await first.f.dispose()
  const second = await start()
  const listed = await second.send('GET', agentsPath)
  assert.deepEqual(listed.body.agents.map(a => [a.name, a.status, a.model]), [['qa', 'ready', { kind: 'route', provider: 'omni', model: 'codex' }]])
  await second.f.dispose()
})
