/**
 * Host test: a human marks To Do work done over the real service, real git,
 * and a real socket (spec 2026-12-02-mark-task-done-design). The event is
 * durable, dependents unlock, and illegal transitions write nothing.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { BASE_PATH, createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Manual completion

## M1: Foundation

### M1.1: CI setup
- Done when: pipeline green
- Depends: —

### M1.2: Schema
- Done when: tables exist
- Depends: M1.1

## M2: Later
<!-- roadmap-dropped: 2026-12-01 | not now -->

### M2.1: Deferred work
- Depends: —
`

let root
let count = 0

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'manual-completion-'))
})

after(async () => {
  if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

async function newRepo() {
  count += 1
  const repo = path.join(root, `repo${count}`)
  await fs.mkdir(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  git(repo, 'add', '--', 'ROADMAP.md')
  git(repo, 'commit', '-q', '-m', 'roadmap')
  return repo
}

function newService() {
  return createRoadmapService({ table: memoryTable(), config: resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 }) })
}

async function serve(service) {
  const handler = createApiHandler({ service })
  const server = http.createServer(handler)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const call = async (method, route, body) => {
    const headers = body === undefined ? {} : { 'content-type': 'application/json' }
    const response = await fetch(`${origin}${BASE_PATH}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, body: text === '' ? undefined : JSON.parse(text) }
  }
  return { call, close: () => new Promise(resolve => server.close(resolve)) }
}

const taskOf = (view, id) => view.milestones.flatMap(milestone => milestone.tasks).find(task => task.id === id)

test('a human marks a To Do task done; dependents unlock and the decision persists', async (t) => {
  const repo = await newRepo()
  const service = newService()
  const projectId = await service.projectForCwd(repo)
  const { call, close } = await serve(service)
  t.after(close)

  const before = await service.refresh(projectId, { force: true })
  assert.equal(taskOf(before, 'M1.1').status, 'todo')
  assert.equal(taskOf(before, 'M1.2').status, 'todo')

  const answer = await call('POST', '/tasks/M1.1/mark-done', { projectId })
  assert.equal(answer.status, 200)
  assert.equal(taskOf(answer.body, 'M1.1').status, 'done')
  const event = taskOf(answer.body, 'M1.1').timeline.at(-1)
  assert.equal(event.kind, 'mark-done')
  assert.equal(event.actor, 'human')
  assert.equal(event.sessionId, undefined)
  assert.equal(answer.body.errors.length, 0)

  const state = taskOf(answer.body, 'M1.1')
  assert.equal(state.claim, null)
  assert.equal(state.integration, null, 'manual completion has no Git side effects')
  assert.equal(state.lastSummary, null)

  // A fresh read (not the reply) proves the event was persisted.
  const reloaded = await service.refresh(projectId, { force: true })
  assert.equal(taskOf(reloaded, 'M1.1').status, 'done')
  // M1.2 is claimable now that its only dependency is done.
  const claimed = await service.claim({ sessionId: 's1', cwd: repo, taskId: 'M1.2' })
  assert.equal(claimed.task.id, 'M1.2')
})

test('repeated, unknown, dropped, and claimed targets are refused with nothing written', async (t) => {
  const repo = await newRepo()
  const service = newService()
  const projectId = await service.projectForCwd(repo)
  const { call, close } = await serve(service)
  t.after(close)

  assert.equal((await call('POST', '/tasks/M1.1/mark-done', { projectId })).status, 200)
  const again = await call('POST', '/tasks/M1.1/mark-done', { projectId })
  assert.equal(again.status, 409)
  assert.equal(again.body.code, 'invalid-transition')
  assert.equal(taskOf(await service.refresh(projectId, { force: true }), 'M1.1').timeline.filter(event => event.kind === 'mark-done').length, 1)

  const unknown = await call('POST', '/tasks/NOPE/mark-done', { projectId })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.code, 'unknown-task')

  const dropped = await call('POST', '/tasks/M2.1/mark-done', { projectId })
  assert.equal(dropped.status, 409)
  assert.equal(dropped.body.code, 'milestone-dropped')
  assert.equal(taskOf(await service.refresh(projectId, { force: true }), 'M2.1').status, 'dropped')

  await service.claim({ sessionId: 's1', cwd: repo, taskId: 'M1.2' })
  const claimed = await call('POST', '/tasks/M1.2/mark-done', { projectId })
  assert.equal(claimed.status, 409)
  assert.equal(claimed.body.code, 'invalid-transition')
  assert.equal(taskOf(await service.refresh(projectId, { force: true }), 'M1.2').status, 'in_progress')

  // The project body is required.
  assert.equal((await call('POST', '/tasks/M1.2/mark-done', {})).status, 400)
})

test('the board exposes manual completion only as a human HTTP action', async () => {
  const service = newService()
  const tools = createTools({ service, config: resolveConfig({}), cwdOf: () => process.cwd() })
  const names = tools.map(tool => tool.name)
  assert.equal(names.some(name => /mark.?done/i.test(String(name))), false,
    `no agent tool may mark a task done: ${names.join(', ')}`)
})
