/** Agent files on a real file system (spec 2026-11-28-agent-directory §2–§3). */
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { AGENT_LINKS, applyLinks, planLinks, BODY_MAX_BYTES, GENERATED_HEADER, syncCodexAgents, FILE_MAX_BYTES, hashOf, listAgents, readAgent, removeAgent, writeAgent } from '../../src/features/agents/directory.mjs'
import { RoadmapError } from '../../src/core/errors.mjs'

const roots = []
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function project() {
  const dir = await mkdtemp(path.join(tmpdir(), 'rb-agents-'))
  roots.push(dir)
  return dir
}
const REVIEWER = { name: 'reviewer', description: 'Reviews diffs.', body: 'Find bugs.' }
const code = expected => error => error instanceof RoadmapError && error.code === expected

test('writeAgent creates .agent/agents/<name>.md and listAgents reads it back', async () => {
  const root = await project()
  const created = await writeAgent(root, { ...REVIEWER, hash: null })
  assert.equal(created.error, null)
  const text = await readFile(path.join(root, '.agent/agents/reviewer.md'), 'utf8')
  assert.equal(created.hash, hashOf(text))
  assert.deepEqual((await listAgents(root)).map(a => [a.name, a.description, a.body]), [['reviewer', 'Reviews diffs.', 'Find bugs.']])
  assert.deepEqual(await readdir(path.join(root, '.agent/agents')), ['reviewer.md'], 'no temporary file is left')
})

test('listAgents is empty without .agent/agents and sorts by name', async () => {
  const root = await project()
  assert.deepEqual(await listAgents(root), [])
  await writeAgent(root, { ...REVIEWER, name: 'qa', hash: null })
  await writeAgent(root, { ...REVIEWER, hash: null })
  assert.deepEqual((await listAgents(root)).map(a => a.name), ['qa', 'reviewer'])
})

test('writeAgent refuses to create an agent that exists', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  await assert.rejects(writeAgent(root, { ...REVIEWER, hash: null }), error => code('agent-conflict')(error) && error.details.agent.name === 'reviewer')
})

test('an update needs the hash of the file on disk', async () => {
  const root = await project()
  const created = await writeAgent(root, { ...REVIEWER, hash: null })
  const updated = await writeAgent(root, { ...REVIEWER, description: 'Reviews diffs and tests.', hash: created.hash })
  assert.equal(updated.description, 'Reviews diffs and tests.')
  const file = path.join(root, '.agent/agents/reviewer.md')
  await writeFile(file, '---\nname: reviewer\ndescription: Edited outside.\n---\nOutside body\n')
  await assert.rejects(
    writeAgent(root, { ...REVIEWER, hash: updated.hash }),
    error => code('agent-conflict')(error) && error.details.agent.description === 'Edited outside.',
  )
  assert.match(await readFile(file, 'utf8'), /Edited outside/, 'the outside edit is kept')
  await assert.rejects(writeAgent(root, { ...REVIEWER, name: 'qa', hash: 'abc' }), code('agent-not-found'))
})

test('an update keeps frontmatter fields the board does not manage', async () => {
  const root = await project()
  await mkdir(path.join(root, '.agent/agents'), { recursive: true })
  const file = path.join(root, '.agent/agents/reviewer.md')
  await writeFile(file, '---\nname: reviewer\ndescription: Old.\ntools: Read, Grep\nmodel: sonnet\n---\nOld body\n')
  const current = await readAgent(root, 'reviewer')
  await writeAgent(root, { ...REVIEWER, hash: current.hash })
  const text = await readFile(file, 'utf8')
  assert.match(text, /^tools: Read, Grep$/m)
  assert.match(text, /^model: sonnet$/m)
  assert.match(text, /Find bugs\./)
})

test('removeAgent deletes the file only with the current hash', async () => {
  const root = await project()
  const created = await writeAgent(root, { ...REVIEWER, hash: null })
  await assert.rejects(removeAgent(root, 'reviewer', 'stale'), code('agent-conflict'))
  await removeAgent(root, 'reviewer', created.hash)
  assert.deepEqual(await listAgents(root), [])
  await assert.rejects(removeAgent(root, 'reviewer', created.hash), code('agent-not-found'))
})

test('invalid input is rejected before anything is written', async () => {
  const root = await project()
  await assert.rejects(writeAgent(root, { ...REVIEWER, name: 'Bad', hash: null }), code('invalid-agent'))
  await assert.rejects(writeAgent(root, { ...REVIEWER, body: ' ', hash: null }), code('invalid-agent'))
  await assert.rejects(lstat(path.join(root, '.agent')), { code: 'ENOENT' })
})

test('a linked .agent directory is refused', async () => {
  const root = await project()
  const outside = await project()
  await symlink(outside, path.join(root, '.agent'))
  await assert.rejects(writeAgent(root, { ...REVIEWER, hash: null }), code('agent-invalid'))
  assert.deepEqual(await readdir(outside), [], 'nothing is written through the link')
})

test('a linked or oversized agent file is listed as invalid', async () => {
  const root = await project()
  const dir = path.join(root, '.agent/agents')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(root, 'target.md'), '---\nname: linked\ndescription: x\n---\nBody\n')
  await symlink(path.join(root, 'target.md'), path.join(dir, 'linked.md'))
  await writeFile(path.join(dir, 'big.md'), 'x'.repeat(FILE_MAX_BYTES + 1))
  const listed = await listAgents(root)
  assert.deepEqual(listed.map(a => a.name), ['big', 'linked'])
  assert.match(listed[0].error, /larger than/)
  assert.match(listed[1].error, /regular file/)
  assert.equal(listed[1].hash, null)
})

test('readAgent returns null for a missing agent and rejects an invalid name', async () => {
  const root = await project()
  assert.equal(await readAgent(root, 'reviewer'), null)
  await assert.rejects(readAgent(root, '../etc'), code('invalid-agent'))
})

test('an oversized file cannot be edited or removed on the board and is left unchanged', async () => {
  const root = await project()
  const dir = path.join(root, '.agent/agents')
  await mkdir(dir, { recursive: true })
  const big = '---\nname: big\ndescription: x\n---\n' + 'x'.repeat(FILE_MAX_BYTES)
  await writeFile(path.join(dir, 'big.md'), big)
  const [listed] = await listAgents(root)
  assert.equal(listed.hash, null, 'without its content the board offers no edit')
  assert.match(listed.error, /by hand/)
  await assert.rejects(writeAgent(root, { ...REVIEWER, name: 'big', hash: hashOf(big) }), code('agent-conflict'))
  await assert.rejects(removeAgent(root, 'big', hashOf(big)), code('agent-conflict'))
  assert.equal(await readFile(path.join(dir, 'big.md'), 'utf8'), big)
})

test('syncCodexAgents writes valid agents and removes only stale generated files', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  await writeFile(path.join(root, '.agent/agents/invalid.md'), 'no frontmatter')
  const dir = path.join(root, '.agent/targets/codex/agents')
  await mkdir(dir, { recursive: true })
  for (const name of ['gone', 'invalid']) {
    await writeFile(path.join(dir, `${name}.toml`), `${GENERATED_HEADER}${name}.md\nname = "${name}"\n`)
  }
  await writeFile(path.join(dir, 'mine.toml'), 'name = "mine"\n')
  assert.deepEqual(await syncCodexAgents(root), { written: ['reviewer.toml'], removed: ['gone.toml', 'invalid.toml'], skipped: [] })
  assert.match(await readFile(path.join(dir, 'reviewer.toml'), 'utf8'), /^developer_instructions = "Find bugs\."$/m)
  assert.deepEqual((await readdir(dir)).sort(), ['mine.toml', 'reviewer.toml'])
  assert.deepEqual(await syncCodexAgents(root), { written: [], removed: [], skipped: [] })
})

test('syncCodexAgents preserves hand-written and linked destinations', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  await writeAgent(root, { ...REVIEWER, name: 'linked', hash: null })
  const dir = path.join(root, '.agent/targets/codex/agents')
  await mkdir(dir, { recursive: true })
  const handwritten = path.join(dir, 'reviewer.toml')
  await writeFile(handwritten, 'name = "hand written"\n')
  await symlink(handwritten, path.join(dir, 'linked.toml'))
  assert.deepEqual(await syncCodexAgents(root), { written: [], removed: [], skipped: ['linked.toml', 'reviewer.toml'] })
  assert.equal(await readFile(handwritten, 'utf8'), 'name = "hand written"\n')
  assert.ok((await lstat(path.join(dir, 'linked.toml'))).isSymbolicLink())
})

test('syncCodexAgents recognizes generated files that expand beyond the Markdown size limit', async () => {
  const root = await project()
  const agent = await writeAgent(root, { ...REVIEWER, body: '\u0001'.repeat(BODY_MAX_BYTES), hash: null })
  assert.deepEqual((await syncCodexAgents(root)).written, ['reviewer.toml'])
  assert.deepEqual(await syncCodexAgents(root), { written: [], removed: [], skipped: [] })
  await removeAgent(root, agent.name, agent.hash)
  assert.deepEqual((await syncCodexAgents(root)).removed, ['reviewer.toml'])
})

test('applyLinks creates the four relative links with real parent directories', async () => {
  const root = await project()
  await writeAgent(root, { ...REVIEWER, hash: null })
  assert.deepEqual((await planLinks(root)).map(link => link.state), ['missing', 'missing', 'missing', 'missing'])
  const links = await applyLinks(root)
  assert.deepEqual(links.map(link => link.state), ['linked', 'linked', 'linked', 'linked'])
  for (const link of AGENT_LINKS) {
    assert.equal(await readlink(path.join(root, link.path)), link.target)
    assert.ok((await lstat(path.dirname(path.join(root, link.path)))).isDirectory())
  }
  assert.match(await readFile(path.join(root, '.claude/agents/reviewer.md'), 'utf8'), /Find bugs/)
  assert.match(await readFile(path.join(root, '.codex/agents/reviewer.toml'), 'utf8'), /developer_instructions/)
  assert.ok((await lstat(path.join(root, '.agent/skills'))).isDirectory())
  assert.deepEqual((await applyLinks(root)).map(link => link.state), ['linked', 'linked', 'linked', 'linked'], 'idempotent')
})

test('an existing path stops the link action and nothing is changed', async () => {
  const root = await project()
  await mkdir(path.join(root, '.claude/agents'), { recursive: true })
  await writeFile(path.join(root, '.claude/agents/mine.md'), 'mine')
  await mkdir(path.join(root, '.agents'))
  await writeFile(path.join(root, '.agents/skills'), '../.agent/skills')
  await assert.rejects(applyLinks(root), error => error.code === 'link-conflict'
    && error.details.links.filter(link => link.state === 'conflict').map(link => link.path).join(',') === '.claude/agents,.agents/skills'
    && /core\.symlinks/.test(error.message))
  await assert.rejects(lstat(path.join(root, '.codex')), { code: 'ENOENT' })
  assert.equal(await readFile(path.join(root, '.claude/agents/mine.md'), 'utf8'), 'mine')
  assert.deepEqual((await readdir(root)).sort(), ['.agents', '.claude'])
  assert.equal(await readFile(path.join(root, '.agents/skills'), 'utf8'), '../.agent/skills')
})

test('a symlinked link parent blocks all setup and is not followed', async () => {
  const root = await project()
  const outside = await project()
  await symlink(outside, path.join(root, '.claude'))
  const plan = await planLinks(root)
  assert.deepEqual(plan.map(link => link.state), ['conflict', 'missing', 'missing', 'conflict'])
  await assert.rejects(applyLinks(root), { code: 'link-conflict' })
  assert.deepEqual(await readdir(root), ['.claude'])
  assert.deepEqual(await readdir(outside), [])
})

test('a conflicting canonical directory blocks setup before any directory is created', async () => {
  const root = await project()
  await mkdir(path.join(root, '.agent/targets'), { recursive: true })
  await writeFile(path.join(root, '.agent/targets/codex'), 'keep')
  const plan = await planLinks(root)
  assert.deepEqual(plan.map(link => link.state), ['missing', 'conflict', 'missing', 'missing'])
  await assert.rejects(applyLinks(root), { code: 'link-conflict' })
  assert.deepEqual(await readdir(root), ['.agent'])
  assert.deepEqual(await readdir(path.join(root, '.agent')), ['targets'])
  assert.equal(await readFile(path.join(root, '.agent/targets/codex'), 'utf8'), 'keep')
})

test('a link parent replaced after the preview is reported as link-conflict', async () => {
  const root = await project()
  const real = (await import('node:fs/promises')).default
  const original = real.mkdir
  // Simulate a racing process: when setup creates .codex, a file named .codex appears first.
  real.mkdir = async (dir, ...rest) => {
    if (path.basename(String(dir)) === '.codex') {
      await writeFile(dir, 'racer')
      real.mkdir = original
    }
    return original.call(real, dir, ...rest)
  }
  try {
    await assert.rejects(applyLinks(root), error => error.code === 'link-conflict' && Array.isArray(error.details.links))
  } finally {
    real.mkdir = original
  }
  assert.equal(await readFile(path.join(root, '.codex'), 'utf8'), 'racer')
})
