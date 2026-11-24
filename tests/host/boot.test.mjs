import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { apply } from '../../index.mjs'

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
    workingDirectory: { get: s => s.cwd },
    sessions: { get: id => (id in cwds ? sess(id) : undefined) },
    webServer: { register: r => { routes.push(r); return () => routes.splice(routes.indexOf(r), 1) } },
    connection: { requestRejection: () => undefined },
  }
  const ctx = { get: n => services[n], on: (n, f) => { handlers[n] = f }, effect: f => { disposers.push(f()) }, logger: { warn() {}, info() {} } }
  const exec = id => ({ agent: { session: sess(id) } })
  const dispose = async () => { for (const d of disposers.reverse()) await d?.() }
  return { ctx, tools, handlers, routes, exec, dispose }
}

test('host boot: tools in two worktrees share one board; HTTP approve; auto-release; dispose', async (t) => {
  const r = repo()
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }))
  const f = fakeCtx({ s1: r.main, s2: r.wt })
  assert.equal(await apply(f.ctx, {}), undefined, 'Cordis rejects non-function apply results')
  assert.deepEqual([...f.tools.keys()].sort(), ['roadmap_block', 'roadmap_claim', 'roadmap_note', 'roadmap_status', 'roadmap_submit', 'roadmap_unblock'])
  const call = (name, args, id) => f.tools.get(name).execute(args, f.exec(id))
  assert.match(await call('roadmap_claim', { plan_id: 'P1.1' }, 's1'), /^Claimed P1\.1/)
  assert.match(await call('roadmap_claim', { plan_id: 'P1.1' }, 's2'), /already-claimed/)
  assert.match(await call('roadmap_submit', { plan_id: 'P1.1', summary: 'ci ok' }, 's1'), /review/)

  const srv = http.createServer(f.routes[0].handler).listen(0)
  await new Promise(res => srv.on('listening', res))
  t.after(() => srv.close())
  const base = `http://127.0.0.1:${srv.address().port}/api/roadmap-board`
  const view = await (await fetch(`${base}/view?sessionId=s2`)).json()
  assert.equal(view.phases[0].plans[0].status, 'review')
  const approved = await (await fetch(`${base}/plans/P1.1/approve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: view.project.projectId }) })).json()
  assert.deepEqual(approved.phases[0].progress, { done: 1, total: 2 })

  assert.match(await call('roadmap_claim', { plan_id: 'P1.2' }, 's2'), /^Claimed P1\.2/)
  f.handlers['session/event']({ header: { id: 's2' } }, { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'boom' } } } })
  let status
  for (let i = 0; i < 100 && status !== 'todo'; i++) {
    await new Promise(res => setTimeout(res, 20))
    const after = await (await fetch(`${base}/view?projectId=${view.project.projectId}`)).json()
    status = after.phases[0].plans[1].status
  }
  assert.equal(status, 'todo')

  await f.dispose()
  assert.equal(f.tools.size, 0)
  assert.equal(f.routes.length, 0)
})
