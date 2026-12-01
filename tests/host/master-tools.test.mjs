/**
 * Host test: the Master read tools over the real service, real git and memory
 * tables (M10.2). Only the project's registered Master session may call them.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable } from '../../src/core/store.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Master fixture

## M1: Foundation
### M1.1: CI setup
- Done when: pipeline green on PR
- Depends: —
`

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
let repo

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-master-'))
  repo = path.join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Roadmap Test')
  git(repo, 'config', 'user.email', 'roadmap@test.local')
  git(repo, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(repo, 'ROADMAP.md'), ROADMAP)
  git(repo, 'add', '--', 'ROADMAP.md')
  git(repo, 'commit', '-q', '-m', 'roadmap')
})

after(async () => {
  if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

test('master_* read tools answer the Master session only', async () => {
  const created = []
  const delivered = []
  const sessions = {
    available: () => true,
    create: async (dir) => { created.push(dir); return 'm1' },
    deliver: async (id, text) => { delivered.push({ id, text }); return { ok: true } },
    isArchived: () => false,
    exists: async () => true,
    selectModel: async () => {},
    cancel: async () => {},
  }
  const config = resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 })
  const service = createRoadmapService({
    table: memoryTable(), config,
    masterSessions: memoryTable(), masterProposals: memoryTable(), masterPorts: { sessions },
  })
  try {
    const projectId = await service.projectForCwd(repo)
    const opened = await service.masterOpen(projectId)
    assert.deepEqual([opened.sessionId, opened.state], ['m1', 'ready'])
    assert.deepEqual(created, [realpathSync(repo)])
    assert.match(delivered[0].text, /\[Roadmap master\] .*repo/)
    assert.equal((await service.masterOpen(projectId)).sessionId, 'm1')
    assert.equal(created.length, 1)

    const tools = createTools({ service, config, cwdOf: () => repo })
    const tool = name => tools.find(definition => definition.name === name)
    const exec = id => ({ agent: { session: { header: { id } } } })

    assert.equal(tool('master_board_status').description, 'Master only. Milestones with progress, tasks with status and claimant, tasks waiting for human input, blocked tasks and dropped milestones, from the live board.')
    const status = await tool('master_board_status').execute({}, exec('m1'))
    assert.match(status, /M1 Foundation — 0\/1 done/)
    assert.match(status, /M1\.1 CI setup — todo/)
    assert.equal(await tool('master_activity').execute({}, exec('m1')), 'No agent is working on a task.')
    assert.equal(await tool('master_list_agents').execute({}, exec('m1')), 'No project agents in .agent/agents.')

    for (const name of ['master_board_status', 'master_activity', 'master_list_agents']) {
      assert.match(await tool(name).execute({}, exec('other')), /^Error not-master:/, name)
    }
  } finally {
    await service.close?.()
  }
})
