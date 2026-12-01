/** M5.1 — QA report rules that need no Host: image sniffing, verdicts, lineage, storage absence. */
/** A project write slot like kernel.serialize. */
function chain() {
  let tail = Promise.resolve()
  return (_projectId, fn) => {
    const run = tail.then(fn, fn)
    tail = run.then(() => {}, () => {})
    return run
  }
}
import assert from 'node:assert/strict'
import test from 'node:test'

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createQaReports, resolveCommit } from '../../src/features/qa-reports/service.mjs'
import { sniffImage, verdictOf } from '../../src/features/qa-reports/model.mjs'
import { memoryBlobTable, memoryTable } from '../../src/core/store.mjs'
import { createRouter } from '../../src/core/http.mjs'
import { routes as qaRoutes } from '../../src/features/qa-reports/routes.mjs'

const SHA_A = 'a'.repeat(40)

test('sniffImage accepts PNG, JPEG, GIF and WebP by their first bytes and never SVG or HTML', () => {
  assert.equal(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png')
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(sniffImage(Buffer.from('GIF89a...')), 'image/gif')
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp')
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null)
  assert.equal(sniffImage(Buffer.from('<!doctype html><script></script>')), null)
  assert.equal(sniffImage(Buffer.from([0x89, 0x50])), null)
})

test('verdictOf: any fail fails, else any not-checked is incomplete, else pass', () => {
  assert.equal(verdictOf([{ result: 'pass' }, { result: 'fail' }, { result: 'not-checked' }]), 'fail')
  assert.equal(verdictOf([{ result: 'pass' }, { result: 'not-checked' }]), 'incomplete')
  assert.equal(verdictOf([{ result: 'pass' }]), 'pass')
})

/** A service double: one project, M1.1 claimed in progress by `owner`. */
function fixture({ storage = true, status = 'in_progress', resolve = async () => SHA_A } = {}) {
  const republished = []
  const reports = storage ? memoryTable() : undefined
  const evidence = storage ? memoryTable() : undefined
  const blobs = storage ? memoryBlobTable() : undefined
  const clock = 1000
  const qa = createQaReports({
    reports, evidence, blobs, config: { gitTimeoutMs: 1000 }, now: () => clock,
    git: { resolveCommit: async (_dir, commit) => resolve(commit) },
    port: {
      serialize: chain(),
      projectForCwd: async () => 'p1',
      projectGitDir: (id) => { if (id !== 'p1') throw Object.assign(new Error('unknown project'), { code: 'unknown-project' }); return '/repo/.git' },
      republish: id => republished.push(id),
      readView: async () => ({ milestones: [{ tasks: [{ id: 'M1.1', status, claim: { sessionId: 'owner', branch: 'task/m1-1' } }] }] }),
    },
  })
  return { qa, republished, reports, evidence, blobs }
}

const input = (extra = {}) => ({
  commit: 'aaaaaaa',
  results: [{ criterion: 'works', result: 'pass', evidence: [{ title: 'log', text: 'ok' }] }],
  ...extra,
})

test('a sub-agent reports on the task its parent holds; a stranger cannot', async () => {
  const { qa, republished } = fixture()
  const report = await qa.report({ sessionId: 'qa', cwd: '/repo', parent: 'owner' }, input())
  assert.deepEqual([report.taskId, report.commit, report.author, report.branch, report.latest, report.superseded], ['M1.1', SHA_A, 'qa', 'task/m1-1', true, null])
  assert.deepEqual(republished, ['p1'])
  await assert.rejects(qa.report({ sessionId: 'stranger', cwd: '/repo' }, input()), { code: 'not-claim-holder' })
})

test('reports in the same millisecond still keep submission order', async () => {
  const { qa } = fixture()
  const first = await qa.report({ sessionId: 'owner', cwd: '/repo' }, input())
  const second = await qa.report({ sessionId: 'owner', cwd: '/repo' }, input())
  assert.ok(second.at > first.at)
  assert.deepEqual(second.superseded?.id, first.id)
  const { reports } = qa.list({ projectId: 'p1' })
  assert.deepEqual(reports.map(row => [row.id, row.latest, row.supersededBy?.id ?? null]), [[second.id, true, null], [first.id, false, second.id]])
})

test('a task in review or blocked takes no report; an unknown commit is refused', async () => {
  for (const status of ['review', 'blocked']) {
    await assert.rejects(fixture({ status }).qa.report({ sessionId: 'owner', cwd: '/repo' }, input()), { code: 'not-claim-holder' })
  }
  const { qa, reports, evidence } = fixture({ resolve: async () => null })
  await assert.rejects(qa.report({ sessionId: 'owner', cwd: '/repo' }, input()), { code: 'unknown-commit' })
  assert.equal([...reports.entries()].length + [...evidence.entries()].length, 0)
})

test('input checks name the field and write nothing', async () => {
  const { qa, reports, evidence } = fixture()
  const caller = { sessionId: 'owner', cwd: '/repo' }
  const ev = [{ title: 'log', text: 'ok' }]
  for (const bad of [
    { commit: 'main' },
    { build: 'two\nlines' },
    { summary: 'x'.repeat(4001) },
    { results: Array.from({ length: 51 }, () => ({ criterion: 'c', result: 'pass', evidence: ev })) },
    { results: [{ criterion: 'c', result: 'pass', evidence: Array.from({ length: 11 }, () => ev[0]) }] },
    { results: [{ criterion: 'c', result: 'pass', note: 7, evidence: ev }] },
    { results: [{ criterion: 'c', result: 'pass', evidence: [{ title: '', text: 'ok' }] }] },
    { results: [{ criterion: 'c', result: 'pass', evidence: [{ title: 't' }] }] },
    { results: [{ criterion: 'c', result: 'pass', evidence: [{ title: 't', text: '   ' }] }] },
    { results: [{ criterion: 'c', result: 'pass', evidence: ['log'] }] },
  ]) {
    await assert.rejects(qa.report(caller, input(bad)), { code: 'invalid-qa-report' }, JSON.stringify(bad).slice(0, 80))
  }
  assert.equal([...reports.entries()].length + [...evidence.entries()].length, 0)
})

test('without storage a report is unavailable (503) and reads too', async () => {
  const { qa } = fixture({ storage: false })
  await assert.rejects(qa.report({ sessionId: 'owner', cwd: '/repo' }, input()), { code: 'unavailable', status: 503 })
  assert.deepEqual(qa.list({ projectId: 'p1' }), { reports: [] })
  await assert.rejects(qa.evidence({ projectId: 'p1', evidenceId: '00000000-0000-4000-8000-000000000000' }), { code: 'unavailable' })
  assert.throws(() => qa.list({ projectId: 'nope' }), { code: 'unknown-project' })
})

test('identical evidence content is stored once and read back for every item', async () => {
  const { qa, blobs, evidence } = fixture()
  const same = { title: 'log', text: 'same output' }
  const report = await qa.report({ sessionId: 'owner', cwd: '/repo' }, input({
    results: [
      { criterion: 'a', result: 'pass', evidence: [same] },
      { criterion: 'b', result: 'pass', evidence: [same] },
    ],
  }))
  assert.equal([...blobs.kv.entries()].length, 1, 'one blob for two items')
  assert.equal([...evidence.entries()].length, 2)
  for (const row of report.results) {
    const read = await qa.evidence({ projectId: 'p1', evidenceId: row.evidence[0].id })
    assert.deepEqual([read.content, read.report.id], ['same output', report.id])
    assert.equal('content' in [...evidence.entries()][0][1], false, 'metadata rows carry no content')
  }
})

test('a claim released while evidence was read files nothing', async () => {
  let status = 'in_progress'
  const reports = memoryTable()
  const qa = createQaReports({
    reports, evidence: memoryTable(), blobs: memoryBlobTable(), config: { gitTimeoutMs: 1000 },
    git: { resolveCommit: async () => SHA_A },
    port: {
      serialize: chain(),
      projectForCwd: async () => 'p1', projectGitDir: () => '/repo/.git', republish() {},
      readView: async () => {
        const view = { milestones: [{ tasks: [{ id: 'M1.1', status, claim: { sessionId: 'owner', branch: null } }] }] }
        status = 'todo' // released before the second (in-order) check
        return view
      },
    },
  })
  await assert.rejects(qa.report({ sessionId: 'owner', cwd: '/repo' }, input()), { code: 'not-claim-holder' })
  assert.equal([...reports.entries()].length, 0)
})

test('resolveCommit finds commits by object name only: a branch or tag named like the sha never wins', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-resolve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  writeFileSync(join(dir, 'a'), '1')
  git('add', 'a')
  git('commit', '-qm', 'A')
  const a = git('rev-parse', 'HEAD')
  writeFileSync(join(dir, 'a'), '2')
  git('commit', '-qam', 'B')
  git('branch', a.slice(0, 7)) // points at B, named like A's short sha
  git('tag', 'deadbee')
  const gitDir = join(dir, '.git')
  assert.equal(await resolveCommit(gitDir, a.slice(0, 7)), a)
  assert.equal(await resolveCommit(gitDir, a), a)
  assert.equal(await resolveCommit(gitDir, 'deadbee'), null, 'a tag name is not a commit sha')
  assert.equal(await resolveCommit(gitDir, '0000000'), null)
  const tree = git('rev-parse', 'HEAD^{tree}')
  assert.equal(await resolveCommit(gitDir, tree), null, 'a tree is not a commit')
  const headB = git('rev-parse', 'HEAD')
  assert.equal(await resolveCommit(gitDir, `refs/heads/${a.slice(0, 7)}`), headB, 'refs/heads/<branch> resolves to its 40-char commit sha')
  assert.equal(await resolveCommit(gitDir, 'refs/heads/missing-branch'), null)
  assert.equal(await resolveCommit(gitDir, 'refs/heads/main^0'), null, 'revision expressions under refs/heads/ are rejected')
})

test('taskBranchHead resolves a task branch head or null when absent or on base', async () => {
  const sha = 'b'.repeat(40)
  const qa = createQaReports({
    reports: memoryTable(), evidence: memoryTable(), blobs: memoryBlobTable(),
    git: {
      resolveCommit: async (_dir, rev) => (rev === 'refs/heads/task/m1-1' ? sha : null),
    },
    port: {
      projectForCwd: async () => 'p1',
      projectGitDir: id => { if (id !== 'p1') throw Object.assign(new Error('nope'), { code: 'unknown-project' }); return '/git' },
      readView: async () => ({
        project: { projectId: 'p1', baseBranch: 'main' },
        milestones: [{
          id: 'M1', tasks: [
            { id: 'M1.1', status: 'review', target: { branch: 'task/m1-1', worktree: '/wt' } },
            { id: 'M1.2', status: 'review', target: { branch: 'main', worktree: null } },
            { id: 'M1.3', status: 'todo', target: null },
          ],
        }],
      }),
      republish: () => {},
      serialize: (_id, fn) => fn(),
    },
  })
  assert.equal(await qa.taskBranchHead({ projectId: 'p1', taskId: 'M1.1' }), sha)
  assert.equal(await qa.taskBranchHead({ projectId: 'p1', taskId: 'M1.2' }), null)
  assert.equal(await qa.taskBranchHead({ projectId: 'p1', taskId: 'M1.3' }), null)
  assert.equal(await qa.taskBranchHead({ projectId: 'p1', taskId: 'M9.9' }), null)
  await assert.rejects(qa.taskBranchHead({ projectId: 'nope', taskId: 'M1.1' }), { code: 'unknown-project' })
})

test('close waits for a report being filed and refuses new ones', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const reports = memoryTable()
  const qa = createQaReports({
    reports, evidence: memoryTable(), blobs: memoryBlobTable(), config: { gitTimeoutMs: 1000 },
    git: { resolveCommit: async () => { await gate; return SHA_A } },
    port: {
      serialize: chain(), projectForCwd: async () => 'p1', projectGitDir: () => '/repo/.git', republish() {},
      readView: async () => ({ milestones: [{ tasks: [{ id: 'M1.1', status: 'in_progress', claim: { sessionId: 'owner', branch: null } }] }] }),
    },
  })
  const filing = qa.report({ sessionId: 'owner', cwd: '/repo' }, input())
  await new Promise(resolve => setImmediate(resolve))
  let closedDone = false
  const closing = qa.close().then(() => { closedDone = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closedDone, false, 'close waits for the report in flight')
  release()
  await assert.rejects(filing, { code: 'unavailable' }, 'a report that reaches its write after close is refused, nothing half-written')
  await closing
  assert.equal([...reports.entries()].length, 0)
  await assert.rejects(qa.report({ sessionId: 'owner', cwd: '/repo' }, input()), { code: 'unavailable' })
})

test('resolveCommit accepts branch names with @ and rejects only @{ and a bare @', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qa-resolve-at-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.test', '-c', 'user.name=T', ...args], { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  writeFileSync(join(dir, 'a'), '1')
  git('add', 'a')
  git('commit', '-qm', 'A')
  git('branch', 'feat@x')
  const head = git('rev-parse', 'HEAD')
  const gitDir = join(dir, '.git')
  assert.equal(await resolveCommit(gitDir, 'refs/heads/feat@x'), head, 'a valid branch name with @ resolves')
  assert.equal(await resolveCommit(gitDir, 'refs/heads/a@{1}'), null, '@{ is a reflog expression')
  assert.equal(await resolveCommit(gitDir, 'refs/heads/@'), null, 'a bare @ is not a branch name')
})

test('taskBranchHead degrades to null and warns when git fails unexpectedly', async () => {
  const warnings = []
  const qa = createQaReports({
    reports: memoryTable(), evidence: memoryTable(), blobs: memoryBlobTable(),
    logger: { warn: message => warnings.push(message) },
    git: { resolveCommit: async () => { throw Object.assign(new Error('git timed out'), { killed: true, signal: 'SIGTERM' }) } },
    port: {
      projectForCwd: async () => 'p1',
      projectGitDir: () => '/git',
      readView: async () => ({
        project: { projectId: 'p1', baseBranch: 'main' },
        milestones: [{ id: 'M1', tasks: [{ id: 'M1.1', status: 'review', target: { branch: 'task/m1-1', worktree: '/wt' } }] }],
      }),
      republish: () => {},
      serialize: (_id, fn) => fn(),
    },
  })
  assert.equal(await qa.taskBranchHead({ projectId: 'p1', taskId: 'M1.1' }), null)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /git timed out/)
})

test('task-scoped GET /qa-reports keeps the reports with branchHead null when the branch lookup throws', async () => {
  const router = createRouter()
  const reports = [{ reportId: 'r1' }]
  qaRoutes(router, {
    service: {
      listQaReports: ({ projectId }) => { if (projectId !== 'p1') throw Object.assign(new Error('unknown'), { code: 'unknown-project' }); return { reports } },
      taskBranchHead: async () => { throw new Error('git: unexpected exit 129') },
    },
  })
  const call = async (path) => {
    const found = router.match('GET', path.split('?')[0])
    let sent = null
    await found.route.handler({ params: found.params, url: new URL(`http://x${path}`), send: (status, body) => { sent = { status, body } } })
    return sent
  }
  assert.deepEqual(await call('/projects/p1/qa-reports?taskId=M1.1'), { status: 200, body: { reports, branchHead: null } })
  await assert.rejects(call('/projects/nope/qa-reports?taskId=M1.1'), { code: 'unknown-project' })
})
