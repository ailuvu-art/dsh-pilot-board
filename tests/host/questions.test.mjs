import assert from 'node:assert/strict'
import test from 'node:test'
import * as lifecycle from '../../src/core/lifecycle.mjs'

function fixture() {
  const session = { header: { id: 'session-a' } }
  const other = { header: { id: 'session-b' } }
  const queued = []
  const stored = []
  const archivedSessionIds = new Set()
  const agent = { session, followup: input => queued.push(input) }
  const services = {
    sessions: { get: id => id === session.header.id ? session : id === 'session-b' ? other : undefined, async flush(target) {
      if (target !== session) throw new Error('unrelated writer failed')
      stored.push(...queued.splice(0).map(message => ({ type: 'agent/inbox/spliced', data: { target: 'next-turn', inserted: [message] } })))
      return true
    } },
    sessionController: { resolveAgent: async () => ({ agent }) },
    workspaceRegistry: { archivedSessionIds },
    sessionPersistence: {
      async flush() { throw new Error('unrelated writer failed') },
      async open(id, access) {
        assert.equal(id, session.header.id)
        assert.equal(access, 'read')
        return { read: async () => ({ events: stored.slice() }), close: async () => {} }
      },
    },
  }
  let stopped = false
  return { services, queued, stored, agent, stop: () => { stopped = true },
    make: () => lifecycle.createQuestionDelivery({ get: name => services[name] }, () => stopped) }
}

test('destination A is verified despite a failing B writer, and only after A flush succeeds', async () => {
  const f = fixture()
  const port = f.make()
  const prepared = await port.prepare('session-a')
  assert.equal(prepared.ok, true)
  assert.deepEqual(f.queued, [])
  const message = { messageId: 'stable-message-id', text: 'Question context and reply' }
  await prepared.send(message)
  const flush = f.services.sessions.flush
  f.services.sessions.flush = async () => { throw new Error('write error') }
  assert.notEqual(await port.hasMessage('session-a', message.messageId).catch(() => false), true)
  f.services.sessions.flush = flush
  assert.equal(await port.hasMessage('session-a', message.messageId), true)
  assert.deepEqual(f.stored[0].data.inserted[0], { id: message.messageId, role: 'user', content: [{ type: 'text', text: message.text }], source: { kind: 'user' } })
})

test('prepare blocks unavailable and archived sessions', async () => {
  const f = fixture()
  const port = f.make()
  assert.equal((await port.prepare('other-session')).ok, false)
  f.services.workspaceRegistry.archivedSessionIds.add('session-a')
  assert.equal((await port.prepare('session-a')).ok, false)
  delete f.services.sessionController
  assert.equal((await port.prepare('session-a')).ok, false)
  assert.deepEqual(f.queued, [])
})

test('unload during target resolution prevents enqueue', async () => {
  const f = fixture()
  let resume
  f.services.sessionController.resolveAgent = () => new Promise(resolve => { resume = resolve })
  const pending = f.make().prepare('session-a')
  f.stop()
  resume({ agent: f.agent })
  assert.equal((await pending).ok, false)
  assert.deepEqual(f.queued, [])
})

test('a previously prepared sender cannot enqueue after unload', async () => {
  const f = fixture()
  const prepared = await f.make().prepare('session-a')
  f.stop()
  assert.deepEqual(await prepared.send({ messageId: 'id', text: 'reply' }), { notEnqueued: true })
  assert.deepEqual(f.queued, [])
})

// Source-checkout integration is opt-in (the standard suite has no DSH peers).
test('DSH host: restart, unavailable destination, interrupted success and compaction', {
  skip: process.env.ROADMAP_QUESTIONS_DSH !== '1', timeout: 30000,
}, async t => {
  const { createRequire } = await import('node:module')
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createServer } = await import('node:http')
  const { execFileSync } = await import('node:child_process')
  const { randomUUID } = await import('node:crypto')
  const { installHost, resolveConfig } = await import('../../index.mjs')
  const require = createRequire(import.meta.url)
  const runtime = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { Context } = runtime('@deepseek-ai/cordis')
  const { DomainFacility } = require('@deepseek-ai/dsh-storage-domain')
  const { JsonStorageBackend } = require('@deepseek-ai/dsh-storage-json')
  const root = await mkdtemp(join(tmpdir(), 'roadmap-questions-dsh-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '-qb', 'main')
  await writeFile(join(root, 'ROADMAP.md'), '# Roadmap: Scratch\n\n## M1: Tasks\n\n### M1.1: Task A\n\n### M1.2: Task B\n')
  git('add', 'ROADMAP.md'); git('-c', 'user.name=QA', '-c', 'user.email=qa@example.test', 'commit', '-qm', 'fixture')
  const ids = { a: randomUUID(), b: randomUUID() }
  const archivedSessionIds = new Set()
  let faultStatus
  let onDeliveredPut
  let suppressFollowup = false
  let starts = 0
  async function start() {
    const ctx = new Context()
    const use = async (name, config) => {
      const mod = runtime(`@deepseek-ai/dsh-${name}`)
      await ctx.plugin(mod.default ?? mod, config)
    }
    for (const name of ['llm', 'session', 'session-projection', 'system-prompt', 'tools', 'tool-executor-native', 'agent']) await use(name)
    await use('session-persistence-jsonl', { root: join(root, 'sessions') })
    await use('agent-loop', {})
    const agents = starts++ === 0 ? await Promise.all(Object.values(ids).map(id => ctx.agentLoop.create(id, {}, { cwd: root }))) : []
    const json = new JsonStorageBackend(join(root, 'board'))
    const facility = new DomainFacility({ storage: { backend: { get: () => json } }, emit() {} }, { backend: 'json' })
    const opened = []
    const storage = { async open(spec) {
      const domain = await facility.open(spec)
      opened.push(spec.name)
      return { close: () => domain.close(), table(name) {
        const table = domain.table(name)
        return { get: key => table.get(key), entries: () => table.entries(), async put(key, value) {
          if (faultStatus && value.questions?.at(-1)?.reply?.status === faultStatus) throw new Error('fixture write fault')
          if (value.questions?.at(-1)?.reply?.status === 'delivered') await onDeliveredPut?.()
          return table.put(key, value)
        } }
      } }
    } }
    // The fixture assembles real persistence and AgentLoop but does not mount
    // the full SessionController dependency graph (attachments, Typert, etc.).
    ctx.provide('sessionController'); ctx.set('sessionController', { resolveAgent: async id => ({ agent: suppressFollowup ? {
      session: ctx.sessions.get(id), followup() { throw new Error('fixture ambiguous outcome') },
    } : ctx.agents.get(id) }) })
    ctx.provide('workspaceRegistry'); ctx.set('workspaceRegistry', { archivedSessionIds })
    ctx.provide('workingDirectory'); ctx.set('workingDirectory', { get: () => root })
    ctx.provide('storageDomain'); ctx.set('storageDomain', storage)
    ctx.provide('connection'); ctx.set('connection', { requestRejection: req => req.headers.authorization === 'test' ? undefined : 401 })
    let handler
    ctx.provide('webServer'); ctx.set('webServer', { register: route => { handler = route.handler; return () => {} } })
    await ctx.plugin({ apply: hostCtx => installHost(hostCtx, resolveConfig({ maxEventsPerProject: 100, autoReleaseOnError: false })).ready })
    assert.equal(typeof handler, 'function')
    const server = createServer(handler)
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${server.address().port}/api/roadmap-board`
    const request = async (path, body) => {
      const res = await fetch(base + path, { headers: { authorization: 'test', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) })
      return { status: res.status, body: await res.json() }
    }
    const tool = async (agent, name, args) => {
      const result = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }], signal: new AbortController().signal, agent })
      const outcome = result.results[0].result
      assert.equal(outcome.isError, false, JSON.stringify(outcome))
      return outcome.value
    }
    const messages = async (id, messageId) => {
      const handle = await ctx.sessionPersistence.open(id, 'read')
      try { return (await handle.read()).events.flatMap(event => event.type === 'agent/inbox/spliced' ? event.data.inserted : [])
        .filter(message => message.id === messageId) } finally { await handle.close() }
    }
    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      await ctx.fiber.dispose()
      await facility.closeAll()
      await json.close()
    }
    t.after(close)
    return { agents, close, request, tool, messages, opened }
  }
  const first = await start()
  const [a, b] = first.agents
  assert.match(await first.tool(a, 'roadmap_claim', { task_id: 'M1.1' }), /Claimed M1\.1/)
  assert.match(await first.tool(b, 'roadmap_claim', { task_id: 'M1.2' }), /Claimed M1\.2/)
  const { body: view } = await first.request(`/view?sessionId=${ids.a}`)
  const { projectId } = view.project
  const listing = `/questions?projectId=${projectId}`
  const list = async host => {
    const result = await host.request(listing)
    assert.equal(result.status, 200)
    return result.body.questions
  }
  const ask = async text => {
    const result = await first.tool(a, 'roadmap_ask', { text })
    const question = (await list(first)).at(-1)
    assert.match(result, new RegExp(question.id))
    assert.equal(question.sessionId, ids.a)
    assert.equal(question.text, text)
    return question
  }
  const reply = (host, q, text) => host.request(`/questions/${q.id}/reply`, { projectId, text, sessionId: ids.b })
  const retry = (host, q) => host.request(`/questions/${q.id}/retry`, { projectId })
  const reconcile = (host, q) => host.request(`/questions/${q.id}/reconcile`, { projectId })
  const check = async (host, q, status, expectedCount) => {
    assert.equal(q.reply.status, status)
    const counts = await Promise.all([host.messages(ids.a, q.reply.messageId), host.messages(ids.b, q.reply.messageId)])
    assert.deepEqual(counts.map(messages => messages.length), [expectedCount, 0])
    t.diagnostic(JSON.stringify({ taskId: q.taskId, sessionId: q.sessionId, otherSessionId: ids.b, questionId: q.id, reply: q.reply, counts: counts.map(messages => messages.length) }))
  }
  const q1 = await ask('Which option?')
  const args = { taskId: q1.taskId, questionId: q1.id, text: 'I will use A.' }
  const ack = (session, input = args) => first.tool(session, 'roadmap_acknowledge', input)
  assert.match(await ack(a), /reply-not-delivered/)
  assert.deepEqual((await list(first))[0], q1)
  assert.match(await ack(b), /not-claim-holder/)
  assert.deepEqual((await list(first))[0], q1)

  const persisted = Promise.withResolvers()
  const incoming = Promise.withResolvers()
  onDeliveredPut = async () => {
    incoming.resolve()
    await persisted.promise
  }
  const delivery = reply(first, q1, ' Use A. ')
  let acknowledgment
  try {
    await Promise.race([incoming.promise, delivery.then(result => assert.fail(`Delivery did not reach the persistence barrier: ${JSON.stringify(result)}`))])
    const pendingRow = (await list(first))[0]
    assert.equal(pendingRow.reply.status, 'in_progress')
    const [message] = await first.messages(ids.a, pendingRow.reply.messageId)
    assert.ok(message.content[0].text.includes(q1.id))
    assert.match(message.content[0].text, /roadmap_acknowledge/)
    acknowledgment = ack(a)
  } finally {
    onDeliveredPut = undefined
    persisted.resolve()
  }
  const r1 = (await delivery).body
  await check(first, r1, 'delivered', 1)
  assert.match(await acknowledgment, /Acknowledged/)
  const acknowledged = (await list(first))[0]
  assert.equal(acknowledged.acknowledgment.text, args.text)
  assert.equal(typeof acknowledged.acknowledgment.at, 'number')
  assert.match(await ack(b), /not-claim-holder/)
  assert.match(await ack(a, { ...args, taskId: 'M1.2' }), /question-task-mismatch/)
  assert.match(await ack(a, { ...args, text: '   ' }), /invalid-text/)
  assert.match(await ack(a, { ...args, text: 'Different acknowledgment' }), /acknowledgment-conflict/)
  assert.deepEqual((await list(first))[0], acknowledged)
  assert.match(await ack(a), /Acknowledged/)
  assert.deepEqual((await list(first))[0], acknowledged)
  assert.equal((await reply(first, q1, 'Different')).status, 409)

  const q2 = await ask('What about the retry?')
  archivedSessionIds.add(ids.a)
  const failed = (await reply(first, q2, 'Retry option')).body
  await check(first, failed, 'failed', 0)
  archivedSessionIds.delete(ids.a)
  assert.deepEqual(await reconcile(first, q2), { status: 200, body: failed })
  await check(first, failed, 'failed', 0)
  const retried = (await retry(first, q2)).body
  assert.equal(retried.reply.messageId, failed.reply.messageId)
  assert.deepEqual((await retry(first, q2)).body, retried)
  await check(first, retried, 'delivered', 1)

  const q3 = await ask('What if delivery is interrupted?')
  faultStatus = 'delivered'
  assert.deepEqual(await reply(first, q3, 'Interrupted option'), { status: 500, body: { code: 'internal', message: 'Internal server error.' } })
  faultStatus = undefined
  const interrupted = (await list(first)).find(q => q.id === q3.id)
  await check(first, interrupted, 'in_progress', 1)

  const q4 = await ask('What if evidence is absent?')
  suppressFollowup = true
  const uncertain = (await reply(first, q4, 'Ambiguous option')).body
  suppressFollowup = false
  await check(first, uncertain, 'uncertain', 0)

  // Complete B with many notes to force archive creation without changing A's exchanges.
  for (let i = 0; i < 51; i++) assert.match(await first.tool(b, 'roadmap_note', { task_id: 'M1.2', text: `note ${i}` }), /Note recorded/)
  assert.match(await first.tool(b, 'roadmap_submit', { task_id: 'M1.2', summary: 'fixture completed' }), /Submitted/)
  assert.equal((await first.request('/tasks/M1.2/approve', { projectId })).status, 200)
  assert.equal(first.opened.length, 2, 'approval opened the archive')
  const expected = await list(first)
  await first.close()

  const second = await start()
  const reloaded = (await list(second))[0]
  assert.deepEqual(reloaded.acknowledgment, acknowledged.acknowledgment)
  assert.deepEqual(await list(second), expected)
  assert.equal(second.opened.length, 1, 'cold list does not load the archive')
  await check(second, r1, 'delivered', 1)
  await check(second, retried, 'delivered', 1)
  await check(second, interrupted, 'in_progress', 1)
  const reconciled = (await reconcile(second, q3)).body
  assert.equal(reconciled.reply.messageId, interrupted.reply.messageId)
  await check(second, reconciled, 'delivered', 1)
  assert.deepEqual((await reconcile(second, q4)).body, uncertain)
  await check(second, uncertain, 'uncertain', 0)
})
