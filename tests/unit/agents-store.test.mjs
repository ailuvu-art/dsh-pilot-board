/** M12.4: stored agent definitions and explicit .agent/agents import/export (docs/features/roadmap-store.md §7.3). */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { createAgentService } from '../../src/features/agents/service.mjs'
import { listAgents, parseAgentFile, GENERATED_HEADER } from '../../src/features/agents/directory.mjs'
import { importFiles, syncStatusOf } from '../../src/features/agents/directory-doc.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'
import { agentTables, memoryTable } from '../../src/core/store.mjs'

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function setup(options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rb-agents-store-'))
  roots.push(root)
  const mappings = agentTables({ mappings: memoryTable(), delegations: memoryTable(), definitions: memoryTable() })
  let clock = 100
  const agents = createAgentService({ rootOf: () => root, mappings, now: () => clock++, ...options })
  return { root, agents, mappings }
}
const code = expected => error => error instanceof RoadmapError && error.code === expected
const file = (root, name) => path.join(root, '.agent/agents', `${name}.md`)
const write = async (root, name, text) => {
  await mkdir(path.join(root, '.agent/agents'), { recursive: true })
  await writeFile(file(root, name), text)
}
const agentText = (name, description, body, extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`

test('export writes valid .agent/agents/<name>.md files and the Codex copy, then records hashes', async () => {
  const { root, agents } = await setup()
  await agents.create('p1', { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.', baseVersion: 0 })
  await agents.create('p1', { name: 'qa', description: 'Checks "quotes".', body: 'Check.\n\nTwice.', baseVersion: 1 })
  assert.equal((await agents.directory('p1')).syncStatus, 'unsynced')
  const exported = await agents.exportFiles('p1')
  assert.deepEqual([exported.version, exported.syncStatus, exported.written], [3, 'synced', ['qa', 'reviewer']])
  // What M7.4's CLIs discover: valid frontmatter whose name matches the file.
  const disk = await listAgents(root)
  assert.deepEqual(disk.map(a => [a.name, a.error, a.description, a.body]), [['qa', null, 'Checks "quotes".', 'Check.\n\nTwice.'], ['reviewer', null, 'Reviews diffs.', 'Find bugs.']])
  assert.ok(exported.agents.every(a => a.fileHash === disk.find(d => d.name === a.name).hash))
  const toml = await readFile(path.join(root, '.agent/targets/codex/agents/reviewer.toml'), 'utf8')
  assert.ok(toml.startsWith(GENERATED_HEADER))
  assert.match(toml, /^developer_instructions = "Find bugs\."$/m)
})

test('export never overwrites an outside edit unless forced, and never deletes an agent file', async () => {
  const { root, agents } = await setup()
  await agents.create('p1', { name: 'reviewer', description: 'Reviews.', body: 'Find bugs.', baseVersion: 0 })
  await agents.exportFiles('p1')
  await writeFile(file(root, 'reviewer'), agentText('reviewer', 'Hand edited.', 'Mine.'))
  await write(root, 'extra', agentText('extra', 'Hand made.', 'Keep me.'))
  await agents.update('p1', 'reviewer', { description: 'Board edit.', body: 'Find bugs.', baseVersion: 2 })
  const refused = await agents.exportFiles('p1').catch(error => error)
  assert.equal(refused.code, 'agent-file-conflict')
  assert.equal(refused.status, 409)
  assert.deepEqual(refused.details.files.map(f => f.name), ['reviewer'])
  assert.match(await readFile(file(root, 'reviewer'), 'utf8'), /Hand edited/)
  const forced = await agents.exportFiles('p1', { force: true })
  assert.deepEqual(forced.overwritten, ['reviewer'])
  assert.match(await readFile(file(root, 'reviewer'), 'utf8'), /Board edit/)
  assert.match(await readFile(file(root, 'extra'), 'utf8'), /Keep me/)
  await agents.remove('p1', 'reviewer', { baseVersion: forced.version })
  await agents.exportFiles('p1')
  assert.match(await readFile(file(root, 'reviewer'), 'utf8'), /Board edit/, 'a removed agent keeps its file')
})

test('an export that crashed before the document write re-runs without a conflict', async () => {
  const { root, agents, mappings } = await setup()
  await agents.create('p1', { name: 'reviewer', description: 'Reviews.', body: 'Find bugs.', baseVersion: 0 })
  await agents.exportFiles('p1')
  await agents.update('p1', 'reviewer', { description: 'New text.', body: 'Find bugs.', baseVersion: 2 })
  const put = mappings.putDirectory
  mappings.putDirectory = async () => { throw new Error('disk full') }
  await assert.rejects(agents.exportFiles('p1'), /disk full/)
  assert.match(await readFile(file(root, 'reviewer'), 'utf8'), /New text/, 'the file was written first')
  mappings.putDirectory = put
  const again = await agents.exportFiles('p1')
  assert.deepEqual([again.syncStatus, again.written], ['synced', []])
})

test('import merge upserts files and keeps document agents without a file', async () => {
  const { root, agents } = await setup()
  await agents.create('p1', { name: 'board-only', description: 'Board.', body: 'Board.', baseVersion: 0 })
  await agents.create('p1', { name: 'shared', description: 'Old.', body: 'Old.', baseVersion: 1 })
  await write(root, 'shared', agentText('shared', 'From disk.', 'Disk.', 'tools: Read\n'))
  await write(root, 'fresh', agentText('fresh', 'New.', 'New.'))
  const result = await agents.importFiles('p1', { baseVersion: 2 })
  assert.deepEqual(result.counts, { added: 1, updated: 1, removed: 0, kept: 1 })
  assert.deepEqual(result.agents.map(a => a.name), ['board-only', 'fresh', 'shared'])
  const shared = result.agents.find(a => a.name === 'shared')
  assert.deepEqual([shared.description, shared.extra], ['From disk.', ['tools: Read']])
  assert.equal(result.version, 3)
  await assert.rejects(agents.importFiles('p1', { baseVersion: 2 }), code('agent-conflict'))
})

test('import replace removes document agents without a file and sweeps their mappings', async () => {
  const { root, agents, mappings } = await setup({ models: { available: () => true, catalog: async () => ({ default: { provider: 'p', model: 'm' }, choices: [], failures: [] }), defaultSelection: () => ({ provider: 'p', model: 'm' }), check: async () => null } })
  await agents.create('p1', { name: 'gone', description: 'Gone.', body: 'Gone.', baseVersion: 0 })
  await agents.setModel('p1', 'gone', { selection: { kind: 'default' } })
  await mappings.putMapping({ projectId: 'p1', agent: 'orphan', kind: 'default', updatedAt: 1 })
  await write(root, 'kept', agentText('kept', 'Kept.', 'Kept.'))
  const result = await agents.importFiles('p1', { baseVersion: 1, mode: 'replace' })
  assert.deepEqual(result.counts, { added: 1, updated: 0, removed: 1, kept: 0 })
  assert.deepEqual(result.agents.map(a => a.name), ['kept'])
  assert.deepEqual(await mappings.listMappings('p1'), [])
  assert.equal(result.syncStatus, 'synced')
})

test('import refuses an invalid file and an unknown mode, writing nothing', async () => {
  const { root, agents } = await setup()
  await write(root, 'broken', 'no frontmatter')
  const refused = await agents.importFiles('p1', { baseVersion: 0 }).catch(error => error)
  assert.equal(refused.code, 'agent-invalid')
  assert.deepEqual(refused.details.invalid.map(i => i.name), ['broken'])
  await assert.rejects(agents.importFiles('p1', { baseVersion: 0, mode: 'wipe' }), code('invalid-agent'))
  assert.equal((await agents.directory('p1')).version, 0)
})

test('pure model: syncStatusOf and importFiles', () => {
  const qa = parseAgentFile('qa.md', agentText('qa', 'Checks.', 'Check.'))
  const entry = { name: 'qa', description: 'Checks.', body: 'Check.', extra: [], fileHash: null, updatedAt: 0 }
  assert.equal(syncStatusOf([entry], null), 'no-worktree')
  assert.equal(syncStatusOf([entry], [qa]), 'synced')
  assert.equal(syncStatusOf([{ ...entry, body: 'Other.' }], [qa]), 'unsynced')
  assert.equal(syncStatusOf([], [qa]), 'unsynced')
  const merged = importFiles([entry], [qa], 'merge', 5)
  assert.deepEqual(merged.counts, { added: 0, updated: 1, removed: 0, kept: 0 }, 'a new file hash counts as updated')
  assert.equal(merged.agents[0].fileHash, qa.hash)
  assert.deepEqual(importFiles(merged.agents, [qa], 'merge', 6).counts, { added: 0, updated: 0, removed: 0, kept: 0 })
})

test('a remove whose mapping delete fails is still a removal, with a warning', async () => {
  const { agents, mappings } = await setup()
  await agents.create('p1', { name: 'qa', description: 'Checks.', body: 'Check.', baseVersion: 0 })
  mappings.deleteMapping = async () => { throw new Error('offline') }
  const removed = await agents.remove('p1', 'qa', { baseVersion: 1 })
  assert.deepEqual([removed.removed, removed.version], ['qa', 2])
  assert.match(removed.warning, /mapping of qa was not removed: offline/)
  assert.deepEqual((await agents.list('p1')).map(a => a.name), [])
})

test('a file with more frontmatter than the storage keeps is invalid, so it never blocks a write', async () => {
  const { root, agents } = await setup()
  const lots = Array.from({ length: 51 }, (_, i) => `k${i}: v`).join('\n') + '\n'
  await write(root, 'big', agentText('big', 'Big.', 'Big.', lots))
  await write(root, 'wide', agentText('wide', 'Wide.', 'Wide.', `k: ${'x'.repeat(1030)}\n`))
  assert.deepEqual((await agents.directory('p1')).invalid.map(i => i.name), ['big', 'wide'])
  assert.equal((await agents.create('p1', { name: 'qa', description: 'Checks.', body: 'Check.', baseVersion: 0 })).version, 1)
})
