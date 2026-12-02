import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createApiHandler } from '../../src/api.mjs'
import { resolveConfig } from '../../src/core/config.mjs'
import { memoryPilotsTable, memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { commitProjectSuperpowersInWorktree } from '../../src/features/pilot/skills.mjs'

async function fixture(t) {
  const repo = await mkdtemp(join(tmpdir(), 'pilot-skills-host-'))
  const home = await mkdtemp(join(tmpdir(), 'pilot-skills-home-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  t.after(() => rm(home, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-qb', 'main')
  git('config', 'user.email', 'test@example.test')
  git('config', 'user.name', 'Test')
  await writeFile(join(repo, 'ROADMAP.md'), '# Roadmap: Demo\n\n## M1: Ship\n\n### M1.1: One\n- Done when: One works\n')
  git('add', '.')
  git('commit', '-qm', 'Base')
  const service = createRoadmapService({
    table: memoryTable(), pilots: memoryPilotsTable(), config: resolveConfig({}), pilotPorts: { homeDir: home, cloneRepo: async () => {} },
  })
  const { view } = await service.status({ sessionId: 'observer', cwd: repo })
  const projectId = view.project.projectId
  const handle = createApiHandler({ service })
  const call = async (path, input, method = 'POST') => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(input ?? {}))]), { method, url: `/pilot/${path}`, headers: { 'content-type': 'application/json' } })
    const res = { setHeader() {}, end(data) { this.body = JSON.parse(data) } }
    await handle(req, res)
    return [res.statusCode, res.body]
  }
  return { repo, home, git, service, projectId, call }
}

test('skills status, the enable toggle and its version check', async t => {
  const f = await fixture(t)
  const [status, body] = await f.call(`skills/${f.projectId}`, undefined, 'GET')
  assert.equal(status, 200)
  assert.equal(body.skills.status, 'missing')
  assert.equal(body.skills.enabled, false)
  assert.equal(body.skills.installQueued, false)

  const [ok, toggled] = await f.call('skills/enabled', { projectId: f.projectId, enabled: true, baseConfigVersion: 1 }, 'PUT')
  assert.equal(ok, 200)
  assert.equal(toggled.skills.enabled, true)
  assert.equal(f.service.view(f.projectId).project.configVersion, 2)
  assert.equal(f.service.view(f.projectId).project.pilotConfig.superpowers, true)

  const [stale, conflict] = await f.call('skills/enabled', { projectId: f.projectId, enabled: false, baseConfigVersion: 1 }, 'PUT')
  assert.equal(stale, 409)
  assert.equal(conflict.code, 'config-version-conflict')
  assert.equal(f.service.view(f.projectId).project.pilotConfig.superpowers, true)
})

test('a project-level install is queued without touching the main checkout', async t => {
  const f = await fixture(t)
  const [status, body] = await f.call('skills/install', { projectId: f.projectId, scope: 'project', baseConfigVersion: 1 })
  assert.equal(status, 200)
  assert.equal(body.skills.installQueued, true)
  assert.equal(body.skills.enabled, true)
  // The main working tree must stay clean for the merge pipeline.
  assert.equal(f.git('status', '--porcelain'), '')

  // A user-level install is refused for an unknown scope, and needs no queue.
  assert.equal((await f.call('skills/install', { projectId: f.projectId, scope: 'world' }))[1].code, 'bad-request')
})

test('committing the queued skills on the pilot branch clears the request', async t => {
  const f = await fixture(t)
  await f.call('skills/install', { projectId: f.projectId, scope: 'project', baseConfigVersion: 1 })
  const worktree = join(f.repo, '.git', 'pilot-tree')
  f.git('worktree', 'add', '-qb', 'pilot/m1-ship', worktree)
  const fakeClone = async (dir) => {
    const { mkdir } = await import('node:fs/promises')
    for (const name of ['brainstorming', 'writing-plans']) {
      await mkdir(join(dir, 'skills', name), { recursive: true })
      await writeFile(join(dir, 'skills', name, 'SKILL.md'), `# ${name}\n`)
    }
  }
  const committed = await commitProjectSuperpowersInWorktree({ worktree, missingOnly: ['brainstorming', 'writing-plans'], cloneRepo: fakeClone })
  assert.match(committed.commit, /^[0-9a-f]{40}$/)
  assert.equal(f.service.view(f.projectId).project.pilotConfig.superpowersInstall, 'project')

  const applied = await f.service.pilotSkillsApplied({ projectId: f.projectId })
  assert.equal(applied.installQueued, false)
  assert.equal(f.service.view(f.projectId).project.pilotConfig.superpowersInstall, null)
  // The commit landed on the pilot branch, not on main.
  assert.equal(execFileSync('git', ['-C', worktree, 'log', '-1', '--format=%s'], { encoding: 'utf8' }).trim(), 'pilot: add superpowers skills')
  assert.equal(await readFile(join(worktree, '.agent', 'skills', 'brainstorming', 'SKILL.md'), 'utf8'), '# brainstorming\n')
  assert.equal(f.git('log', '-1', '--format=%s'), 'Base')
})
