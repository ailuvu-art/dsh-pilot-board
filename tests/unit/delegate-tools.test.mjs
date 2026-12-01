/** The roster a claimant sees in roadmap_status and roadmap_claim (M7.3). */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { resolveConfig } from '../../src/core/config.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable, newProjectRecord } from '../../src/core/store.mjs'
import { createToolKit } from '../../src/core/tool-kit.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Demo project

## M1: Foundation
### M1.1: CI setup
Set up the pipeline.
- Done when: pipeline green on PR
- Depends: —

### M1.2: Database schema
- Depends: M1.1
`
const REPO = { projectId: 'a1b2c3d4e5f60718', commonDir: '/repos/demo/.git', repoName: 'demo' }
const WT = '/worktrees/demo-a'
const fakeGit = () => ({
  resolveProject: async cwd => (cwd === WT ? { ...REPO, toplevel: cwd } : null),
  readBaseFile: async () => ({ commit: 'c0ffee0000000000000000000000000000000001', text: ROADMAP }),
  baseHead: async () => 'c0ffee0000000000000000000000000000000001',
  currentBranch: async () => 'feat/a',
})

function setup() {
  const table = memoryTable()
  const config = resolveConfig({})
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const service = createRoadmapService({ table, config, git: fakeGit() })
  const roster = [{ name: 'reviewer', description: 'Reviews diffs.', route: { provider: 'omni', model: 'codex' } }]
  const tools = createTools({ service, config, cwdOf: () => WT, agents: { roster: async () => roster } })
  /** @param {string} sessionId */
  const exec = sessionId => ({ agent: { session: { header: { id: sessionId } } } })
  const tool = name => tools.find(entry => entry.name === name)
  return { tool, exec }
}

test('a claimant gets the agent roster in roadmap_claim and roadmap_status; other sessions do not', async () => {
  const { tool, exec } = setup()
  const claim = await tool('roadmap_claim').execute({ task_id: 'M1.1' }, exec('sess-a'))
  assert.match(claim, /^Claimed M1\.1[\s\S]*Project agents — delegate with roadmap_delegate[\s\S]*- reviewer — Reviews diffs\. \(omni\/codex\)$/)
  const mine = await tool('roadmap_status').execute({}, exec('sess-a'))
  assert.match(mine, /\(yours\)[\s\S]*Project agents — delegate with roadmap_delegate[\s\S]*- reviewer — Reviews diffs\. \(omni\/codex\)$/)
  const other = await tool('roadmap_status').execute({}, exec('sess-b'))
  assert.doesNotMatch(other, /Project agents/)
})

test('a roster read failure is said in the tool result', async () => {
  const table = memoryTable()
  const config = resolveConfig({})
  table.put(REPO.projectId, newProjectRecord({ ...REPO, baseBranch: 'main', roadmapPath: 'ROADMAP.md' }, 1))
  const service = createRoadmapService({ table, config, git: fakeGit() })
  const tools = createTools({
    service,
    config,
    cwdOf: () => WT,
    agents: { roster: async () => { throw new Error('catalog offline') } },
  })
  const exec = { agent: { session: { header: { id: 'sess-a' } } } }
  const claim = await tools.find(entry => entry.name === 'roadmap_claim').execute({ task_id: 'M1.1' }, exec)
  assert.match(claim, /Project agents could not be read \(catalog offline\)/)
})

test('appendRoster keeps the whole result within toolResultMaxChars', async () => {
  const config = resolveConfig({ toolResultMaxChars: 500 })
  const kit = createToolKit({ service: {}, config, cwdOf: () => WT, rosterText: async () => `R${'x'.repeat(400)}` })
  const text = await kit.appendRoster('B'.repeat(2000), REPO.projectId)
  assert.ok(text.length <= 500, `result ${text.length} > 500`)
  assert.match(text, /Rxxxx/, 'the roster is kept')

  const huge = createToolKit({ service: {}, config, cwdOf: () => WT, rosterText: async () => 'R'.repeat(5000) })
  const bounded = await huge.appendRoster('B'.repeat(5000), REPO.projectId)
  assert.ok(bounded.length <= 500, `result ${bounded.length} > 500`)
})
