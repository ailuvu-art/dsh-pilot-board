/**
 * Host test: the real service over real git and a memory ledger (SPEC §2's P2
 * exit check, "an agent in two worktrees can claim different plans").
 *
 * A temp repository on `main` with ROADMAP.md, a linked worktree on a feature
 * branch, and a commit on `main` after the board was first read — the three
 * facts the service gets from `src/git.mjs` and nowhere else.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { resolveConfig } from '../../src/config.mjs'
import { createRoadmapService } from '../../src/service.mjs'
import { memoryTable } from '../../src/store.mjs'
import { createTools } from '../../src/tools.mjs'

const ROADMAP = `# Roadmap: Host fixture

## P1: Foundation
### P1.1: CI setup
Set up the pipeline.
- Done when: pipeline green on PR
- Depends: —

### P1.2: Database schema
- Depends: P1.1
`

/** Run git in `cwd`, trimmed stdout. */
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim()
}

let root
/** main checkout on `main` */
let main
/** linked worktree on `feature` */
let linked
/** commit of `main` carrying ROADMAP.md when the board is first read */
let firstCommit

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'roadmap-service-'))
  main = path.join(root, 'repo')
  linked = path.join(root, 'wt-feature')
  mkdirSync(main, { recursive: true })
  git(main, 'init', '-q', '-b', 'main')
  git(main, 'config', 'user.name', 'Roadmap Test')
  git(main, 'config', 'user.email', 'roadmap@test.local')
  git(main, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(main, 'ROADMAP.md'), ROADMAP)
  git(main, 'add', '--', 'ROADMAP.md')
  git(main, 'commit', '-q', '-m', 'roadmap')
  firstCommit = git(main, 'rev-parse', 'HEAD')
  git(main, 'worktree', 'add', '-q', '-b', 'feature', linked)
})

after(async () => {
  if (root !== undefined) await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
})

test('two sessions in two worktrees claim different plans on one board', async () => {
  const table = memoryTable()
  const config = resolveConfig({ gitTimeoutMs: 10_000, pollIntervalMs: 1000 })
  const service = createRoadmapService({ table, config })
  try {
    // The roadmap is read from `main`, from either worktree.
    const view = await service.refresh(await service.projectForCwd(main), { force: true })
    assert.equal(view.title, 'Host fixture')
    assert.equal(view.project.repoName, 'repo')
    assert.equal(view.project.baseCommit, firstCommit)
    assert.deepEqual(view.errors, [])

    // The linked worktree resolves to the same project record.
    const projectId = await service.projectForCwd(linked)
    assert.equal(projectId, view.project.projectId)
    assert.equal(table.size, 1, 'one project record for both worktrees')

    const status = await service.status({ sessionId: 'sess-main', cwd: main })
    assert.deepEqual(status.claimable, ['P1.1'])

    const claimed = await service.claim({ sessionId: 'sess-main', cwd: main, planId: 'P1.1' })
    assert.equal(claimed.plan.claim.branch, 'main')
    assert.equal(claimed.plan.claim.worktree, await fs.realpath(main))

    // A second session in the linked worktree sees the claim and is blocked.
    const fromLinked = await service.status({ sessionId: 'sess-wt', cwd: linked })
    assert.equal(fromLinked.view.project.projectId, projectId)
    assert.equal(fromLinked.view.phases[0].plans[0].status, 'in_progress')
    assert.deepEqual(fromLinked.claimable, [])
    await assert.rejects(
      () => service.claim({ sessionId: 'sess-wt', cwd: linked, planId: 'P1.1' }),
      (error) => error.code === 'already-claimed',
    )

    // Finish P1.1 through the real review flow, then the linked worktree takes P1.2.
    await service.submit({ sessionId: 'sess-main', cwd: main, planId: 'P1.1', text: 'green on PR 12' })
    await service.approve({ projectId, planId: 'P1.1' })
    const next = await service.claim({ sessionId: 'sess-wt', cwd: linked, planId: 'P1.2' })
    assert.equal(next.plan.status, 'in_progress')
    assert.equal(next.plan.claim.branch, 'feature')
    assert.equal(next.plan.claim.worktree, await fs.realpath(linked))

    // One board: the tools from either worktree render the same claims.
    const tools = createTools({ service, config, cwdOf: (exec) => (exec.session === 'sess-main' ? main : linked) })
    const statusTool = tools.find((tool) => tool.name === 'roadmap_status')
    const exec = { agent: { session: { header: { id: 'sess-main' } } }, session: 'sess-main' }
    const text = await statusTool.execute({}, exec)
    assert.match(text, /P1\.1 CI setup {2}\[done\]/)
    assert.match(text, /P1\.2 Database schema {2}\[in_progress\] · sess-wt @ feature/)
    assert.match(text, /P1 Foundation — 50% \(1\/2\) done/)

    // A commit on `main` reaches the board from the other worktree after the
    // throttle window, without touching the linked checkout.
    await fs.writeFile(path.join(main, 'ROADMAP.md'), `${ROADMAP}\n### P1.3: Extra\n`)
    git(main, 'add', '--', 'ROADMAP.md')
    git(main, 'commit', '-q', '-m', 'add P1.3')
    const secondCommit = git(main, 'rev-parse', 'HEAD')
    const grown = await service.status({ sessionId: 'sess-wt', cwd: linked })
    assert.equal(grown.view.project.baseCommit, secondCommit)
    assert.deepEqual(grown.view.phases[0].plans.map((plan) => plan.id), ['P1.1', 'P1.2', 'P1.3'])
    assert.deepEqual(grown.view.phases[0].progress, { done: 1, total: 3 })
    // Uncommitted edits on the feature branch are not shown (SPEC §3).
    await fs.writeFile(path.join(linked, 'ROADMAP.md'), '# Roadmap: draft\n')
    const unchanged = await service.status({ sessionId: 'sess-wt', cwd: linked })
    assert.equal(unchanged.view.title, 'Host fixture')
  } finally {
    service.close()
  }
})

test('a project whose base branch has no roadmap shows roadmap-missing', async () => {
  const table = memoryTable()
  const config = resolveConfig({ gitTimeoutMs: 10_000 })
  const missing = path.join(root, 'no-roadmap')
  mkdirSync(missing, { recursive: true })
  git(missing, 'init', '-q', '-b', 'main')
  git(missing, 'config', 'user.name', 'Roadmap Test')
  git(missing, 'config', 'user.email', 'roadmap@test.local')
  await fs.writeFile(path.join(missing, 'README.md'), '# nothing here\n')
  git(missing, 'add', '--', 'README.md')
  git(missing, 'commit', '-q', '-m', 'readme')

  const service = createRoadmapService({ table, config })
  try {
    const view = await service.refresh(await service.projectForCwd(missing), { force: true })
    assert.deepEqual(view.errors.map((error) => error.code), ['roadmap-missing'])
    assert.deepEqual(view.phases, [])
    // Same on a branch that does not exist at all.
    const other = await service.setProjectSettings(view.project.projectId, { baseBranch: 'nope' })
    assert.equal(other.project.baseBranch, 'nope')
    assert.deepEqual(other.errors.map((error) => error.code), ['roadmap-missing'])
    assert.equal(other.project.baseCommit, null)
    const status = await service.status({ sessionId: 's', cwd: missing })
    assert.deepEqual(status.claimable, [])
  } finally {
    service.close()
  }
})
