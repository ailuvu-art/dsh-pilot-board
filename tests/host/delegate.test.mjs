/**
 * Delegation end to end through the Host wiring (M7.3): a claimed main session
 * starts mapped project agents as subagents in the task worktree, the card
 * labels them, and refusals keep the claim with the main agent.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { installHost, resolveConfig } from '../../index.mjs'

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-delegate-'))
  const main = path.join(root, 'main'), wt = path.join(root, 'wt')
  fs.mkdirSync(main)
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' })
  git(main, 'init', '-qb', 'main'); git(main, 'config', 'user.email', 'a@b'); git(main, 'config', 'user.name', 't')
  fs.copyFileSync(new URL('../fixtures/ROADMAP.md', import.meta.url), path.join(main, 'ROADMAP.md'))
  git(main, 'add', '.'); git(main, 'commit', '-qm', 'init'); git(main, 'worktree', 'add', '-q', wt, '-b', 'task/m1-1')
  return { root, main, wt }
}

/** Cordis-shaped doubles: only the services delegation and the board need. */
function fakeCtx(cwds) {
  const tools = new Map(), routes = [], disposers = []
  const sess = id => ({ header: { id }, cwd: cwds[id] })
  const starts = []
  const services = {
    tools: { register: d => { tools.set(d.name, d); return () => tools.delete(d.name) } },
    workingDirectory: { get: s => s.cwd, set: async (_agent, dir) => dir },
    sessions: { get: id => (id in cwds ? sess(id) : undefined) },
    webServer: { register: r => { routes.push(r); return () => routes.splice(routes.indexOf(r), 1) } },
    connection: { requestRejection: () => undefined },
    sessionController: { modelCatalog: async () => ({ default: { provider: 'p', model: 'm' }, groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }, { id: 'other', name: 'Other' }] }] }) },
    llm: { resolveCallConfig: async route => (services.llm.refuse === route.model ? Promise.reject(new Error('quota exhausted')) : {}) },
    agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    subagents: {
      getProvider: name => (name === 'spawn' ? {} : undefined),
      resolveMaxDepth: () => 1,
      startActivation: async (spec) => { starts.push(spec); return { childId: `child-${starts.length}`, name: `agent-${starts.length}` } },
    },
    sessionQuery: {
      filterSessions: async () => [
        { header: { id: 's1', createdAt: 1, isSeeded: false }, live: true },
        { header: { id: 'child-1', createdAt: 2, isSeeded: false, origin: 'subagent', parentSession: 's1' }, live: true },
        { header: { id: 'child-2', createdAt: 3, isSeeded: false, origin: 'subagent', parentSession: 's1' }, live: true },
      ],
      inspectSession: async (id, read) => read({ snapshotEvents: () => id === 'child-1'
        ? [{ type: 'subagent/descriptor', data: { label: 'reviewer' } }, { type: 'model/selection', data: { provider: 'p', model: 'm' } }]
        : id === 'child-2'
          ? [{ type: 'subagent/descriptor', data: { label: 'other' } }, { type: 'model/selection', data: { provider: 'p', model: 'm' } }]
          : [] }),
    },
    workspaceRegistry: { archivedSessionIds: [] },
  }
  const fire = () => {}
  const effect = f => { disposers.push(f()) }
  const ctx = {
    get: n => services[n], effect,
    on: () => {}, logger: { warn() {}, info() {} },
    inject: (names, callback) => {
      if (names.every(n => services[n] !== undefined)) {
        callback({ get: n => services[n], effect, ...Object.fromEntries(names.map(n => [n, services[n]])) })
      }
    },
  }
  const exec = id => ({ agent: { session: sess(id) } })
  const dispose = async () => { for (const d of disposers.reverse()) await d?.() }
  return { ctx, tools, routes, starts, services, exec, dispose, fire }
}

test('host: a claimed main session delegates to two mapped agents in the worktree; refusals keep the claim', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.wt, s2: r.main })
  const host = installHost(f.ctx, resolveConfig({}))
  t.after(() => f.dispose())
  await host.ready
  assert.ok(host.api, 'the HTTP API registered')

  const srv = http.createServer(host.api).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const json = async (url, init) => (await fetch(`${base}${url}`, init)).json()
  const view = await json('/view?sessionId=s1')
  const projectId = view.project.projectId
  const call = (name, args, id) => f.tools.get(name).execute(args, f.exec(id))

  // Two project agents: reviewer and qa; only reviewer gets a model.
  for (const [index, [name, description]] of [['reviewer', 'Reviews diffs.'], ['qa', 'Verifies the work.'], ['other', 'Second reviewer.']].entries()) {
    const created = await json(`/projects/${projectId}/agents`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, description, body: `You are ${name}.`, baseVersion: index }),
    })
    assert.equal(created.agent.name, name)
  }
  for (const [name, model] of [['reviewer', 'm'], ['other', 'm']]) {
    const mapped = await json(`/projects/${projectId}/agents/${name}/model`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ selection: { kind: 'route', provider: 'p', model } }),
    })
    assert.equal(mapped.agent.status, 'ready')
  }

  assert.match(await call('roadmap_claim', { task_id: 'M1.1' }, 's1'), /^Claimed M1\.1[\s\S]*Project agents — delegate with roadmap_delegate/)
  const before = await json('/view?sessionId=s1')
  assert.equal(before.milestones[0].tasks[0].claim.sessionId, 's1')

  const text = await call('roadmap_delegate', { agent: 'reviewer', assignment: 'Review src/ci.mjs.' }, 's1')
  assert.match(text, /^Started reviewer as subagent agent-1 on p\/m in /)
  assert.equal(f.starts.length, 1)
  const [spec] = f.starts
  assert.equal(spec.parent.session.header.id, 's1', 'the child runs under the calling main agent')
  assert.equal(spec.cwd, fs.realpathSync(r.wt), 'the child runs in the task worktree')
  assert.deepEqual(spec.agentOptions, { provider: 'p', model: 'm' })
  assert.equal(spec.delivery, 'parent')
  assert.match(spec.prompt[0].text, /Review src\/ci\.mjs\./)

  const second = await call('roadmap_delegate', { agent: 'other', assignment: 'Review the tests.' }, 's1')
  assert.match(second, /^Started other as subagent agent-2 on p\/m in /)
  assert.equal(f.starts.length, 2)
  assert.equal(f.starts[1].cwd, fs.realpathSync(r.wt))
  assert.deepEqual(f.starts[1].agentOptions, { provider: 'p', model: 'm' })

  // The task card labels both children with their agent and model (the claim is s1's).
  const card = await json('/view?sessionId=s1')
  const task = card.milestones[0].tasks[0]
  assert.equal(task.claim.sessionId, 's1')
  assert.deepEqual(task.activity.children.map(child => [child.sessionId, child.name, child.provider, child.model, child.delegated, child.agent]), [
    ['child-1', 'reviewer', 'p', 'm', true, 'reviewer'],
    ['child-2', 'other', 'p', 'm', true, 'other'],
  ])

  // Refusals: no claim, unknown, unassigned, unavailable. Each keeps s1's claim.
  assert.match(await call('roadmap_delegate', { agent: 'reviewer', assignment: 'x' }, 's2'), /^Error not-claimant:/)
  assert.match(await call('roadmap_delegate', { agent: 'nobody', assignment: 'x' }, 's1'), /^Error agent-not-found:[\s\S]*- reviewer — Reviews diffs\. \(p\/m\)/)
  assert.match(await call('roadmap_delegate', { agent: 'qa', assignment: 'x' }, 's1'), /^Error model-not-assigned:/)
  f.services.llm.refuse = 'm'
  const unavailable = await call('roadmap_delegate', { agent: 'reviewer', assignment: 'x' }, 's1')
  assert.match(unavailable, /^Error model-unavailable:[\s\S]*quota exhausted/)
  assert.match(unavailable, /No project agent is ready for delegation/, 'the refusal names why no roster remains')
  assert.equal(f.starts.length, 2, 'no child starts on a refusal')

  const after = await json('/view?sessionId=s1')
  const claimTask = after.milestones[0].tasks[0]
  assert.equal(claimTask.claim.sessionId, 's1', 'the main agent keeps the claim')
  const notes = claimTask.timeline.filter(event => event.kind === 'note').map(event => event.text)
  assert.ok(notes.includes('Delegated to reviewer on p/m as agent-1 (session child-1).'), JSON.stringify(notes))
  assert.ok(notes.includes('Delegated to other on p/m as agent-2 (session child-2).'), JSON.stringify(notes))
  assert.match(await call('roadmap_status', {}, 's1'), /Your active claim: M1\.1/)
})
