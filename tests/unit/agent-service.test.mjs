/** Agent directory service (spec 2026-11-28-agent-directory §3). */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { createAgentService } from '../../src/agent-service.mjs'
import { RoadmapError, fail } from '../../src/errors.mjs'

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function setup(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agent-service-'))
  roots.push(root)
  const rootOf = (projectId) => {
    if (projectId !== 'p1') throw fail('unknown-project', `unknown project: ${projectId}`)
    return root
  }
  return { root, agents: createAgentService({ rootOf, ...options }) }
}
const code = expected => error => error instanceof RoadmapError && error.code === expected
const REVIEWER = { name: 'reviewer', description: '  Reviews diffs.  ', body: '\nFind bugs.\n' }

test('create, list, update and remove an agent', async () => {
  const { agents } = await setup()
  const created = await agents.create('p1', REVIEWER)
  assert.deepEqual({ ...created, hash: typeof created.hash }, {
    name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.', hash: 'string', error: null, model: null, status: 'not-assigned',
  })
  assert.deepEqual((await agents.list('p1')).map(a => a.name), ['reviewer'])
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews diffs and tests.', body: 'Find bugs.', hash: created.hash })
  assert.equal(updated.description, 'Reviews diffs and tests.')
  assert.deepEqual(await agents.remove('p1', 'reviewer', { hash: updated.hash }), { removed: 'reviewer' })
  assert.deepEqual(await agents.list('p1'), [])
})

test('update and remove need the hash; unknown projects and bare repositories are refused', async () => {
  const { agents } = await setup()
  await agents.create('p1', REVIEWER)
  await assert.rejects(agents.update('p1', 'reviewer', { description: 'x', body: 'y' }), code('invalid-agent'))
  await assert.rejects(agents.remove('p1', 'reviewer', {}), code('invalid-agent'))
  await assert.rejects(agents.list('nope'), code('unknown-project'))
  const bare = createAgentService({ rootOf: () => null })
  await assert.rejects(bare.list('p1'), code('not-a-project'))
})

test('two creates of the same name: one wins, the other is a conflict', async () => {
  const { agents } = await setup()
  const results = await Promise.allSettled([agents.create('p1', REVIEWER), agents.create('p1', REVIEWER)])
  assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'agent-conflict')
})

test('create, update and remove keep the Codex copy in step', async () => {
  const { root, agents } = await setup()
  const created = await agents.create('p1', REVIEWER)
  const file = path.join(root, '.agent/targets/codex/agents/reviewer.toml')
  assert.match(await readFile(file, 'utf8'), /^description = "Reviews diffs\."$/m)
  const updated = await agents.update('p1', 'reviewer', { description: 'Reviews.', body: 'Find bugs.', hash: created.hash })
  assert.match(await readFile(file, 'utf8'), /^description = "Reviews\."$/m)
  await agents.remove('p1', 'reviewer', { hash: updated.hash })
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' })
})

test('a Codex sync failure warns without failing the Markdown save', async () => {
  const { root, agents } = await setup()
  await mkdir(path.join(root, '.agent'))
  await writeFile(path.join(root, '.agent/targets'), 'blocks target directory')
  const created = await agents.create('p1', REVIEWER)
  assert.match(created.warning, /Codex copy not updated/)
  assert.equal((await agents.list('p1'))[0].hash, created.hash)
})

test('a hand-written Codex copy is kept and reported in the save answer', async () => {
  const { root, agents } = await setup()
  const dir = path.join(root, '.agent/targets/codex/agents')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'reviewer.toml')
  await writeFile(file, 'name = "manual"\n')
  const created = await agents.create('p1', REVIEWER)
  assert.match(created.warning, /hand-written.*reviewer\.toml/)
  assert.equal(await readFile(file, 'utf8'), 'name = "manual"\n')
})

test('the link action reports a hand-written Codex copy instead of hiding it', async () => {
  const { root, agents } = await setup()
  await agents.create('p1', REVIEWER)
  const file = path.join(root, '.agent/targets/codex/agents/reviewer.toml')
  await writeFile(file, 'name = "manual"\n')
  const result = await agents.applyLinks('p1')
  assert.deepEqual(result.links.map(link => link.state), ['linked', 'linked', 'linked', 'linked'])
  assert.match(result.warning, /hand-written.*reviewer\.toml/)
  assert.equal(await readFile(file, 'utf8'), 'name = "manual"\n')
  const clean = await setup()
  assert.equal('warning' in await clean.agents.applyLinks('p1'), false)
})
