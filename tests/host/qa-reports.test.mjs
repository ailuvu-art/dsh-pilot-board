/**
 * M5.1 — QA reports per criterion and tested commit, two builds:
 * report A on commit A (Pass with a text log, Fail with a PNG capture, Not
 * checked with a reason), then report B on commit B from the QA sub-agent.
 * Over the real Host HTTP API, B is the latest and A is superseded by B, and
 * every evidence item still opens with its own report and commit — also from
 * a fresh process on durable storage.
 *
 * Durable case: NODE_PATH=<DSH profile>/node_modules ROADMAP_REVISIONS_DSH=1 node --test tests/host/qa-reports.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { installHost, resolveConfig } from '../../index.mjs'
import { BASE_PATH } from '../../src/api.mjs'

const require = createRequire(import.meta.url)
const durable = process.env.ROADMAP_REVISIONS_DSH === '1'

const ROADMAP = `# Roadmap: QA

## M1: Build

### M1.1: Login
- Done when: login works; errors are shown
- Depends: —

### M1.2: Logout
- Done when: logout works
- Depends: —
`

/** A real 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const LOG_A = 'npm test\n# pass 12\n# fail 0\n'

async function boot(cwd, storageRoot) {
  const tools = new Map()
  const effects = []
  let route
  let backend, facility
  if (storageRoot !== undefined) {
    const { DomainFacility } = require('@deepseek-ai/dsh-storage-domain')
    const { JsonStorageBackend } = require('@deepseek-ai/dsh-storage-json')
    backend = new JsonStorageBackend(storageRoot)
    facility = new DomainFacility({ storage: { backend: { get: () => backend } }, emit() {} }, { backend: 'json' })
  }
  // The QA sub-agent's live session names the task agent as its parent.
  const headers = new Map([['qa-sub', { id: 'qa-sub', origin: 'subagent', parentSession: 'qa-child' }], ['qa-child', { id: 'qa-child', origin: 'subagent', parentSession: 'owner' }]])
  const services = {
    storageDomain: facility,
    workingDirectory: { get: session => session.cwd },
    sessions: { get: id => headers.has(id) ? { header: headers.get(id) } : undefined },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    webServer: { register: value => { route = value; return () => { route = undefined } } },
    connection: { requestRejection: req => req.headers.authorization === 'test-token' ? undefined : 401 },
  }
  const ctx = { get: name => services[name], on() {}, effect: fn => effects.push(fn()) }
  const host = installHost(ctx, resolveConfig())
  let server
  const close = async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      for (const dispose of effects.reverse()) await dispose()
    } finally {
      await facility?.closeAll()
      await backend?.close()
    }
  }
  try {
    await host.ready
    server = http.createServer(route.handler).listen(0, '127.0.0.1')
    await once(server, 'listening')
  } catch (error) {
    await close()
    throw error
  }
  return {
    close,
    call(name, args, session = 'owner') {
      const tool = tools.get(name)
      assert.ok(tool, `missing registered tool ${name}`)
      const header = headers.get(session) ?? { id: session }
      return tool.execute(args, { agent: { session: { header, cwd } } })
    },
    async request(path, { method = 'GET', authorized = true } = {}) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${BASE_PATH}${path}`, {
        method, headers: authorized ? { authorization: 'test-token' } : {},
      })
      const text = await response.text()
      return { status: response.status, allow: response.headers.get('allow'), json: text ? JSON.parse(text) : null }
    },
  }
}

async function repo(t) {
  const root = await mkdtemp(join(tmpdir(), 'roadmap-qa-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'repo')
  await mkdir(cwd)
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' })
  git('init', '-qb', 'main')
  await writeFile(join(cwd, 'ROADMAP.md'), ROADMAP)
  git('add', 'ROADMAP.md')
  const commit = (message) => {
    git('-c', 'user.email=test@example.test', '-c', 'user.name=Test', 'commit', '-qm', message)
    return git('rev-parse', 'HEAD').trim()
  }
  commit('Fixture')
  return { cwd, storageRoot: join(root, 'storage'), git, commit }
}

/** What a reviewer sees per report: identity, standing and results with evidence titles. */
const shown = list => list.reports.map(report => ({
  id: report.id, taskId: report.taskId, commit: report.commit, build: report.build, verdict: report.verdict,
  latest: report.latest, supersededBy: report.supersededBy?.id ?? null,
  results: report.results.map(row => ({ criterion: row.criterion, result: row.result, evidence: row.evidence.map(item => [item.title, item.kind, item.mediaType]) })),
}))

async function scenario(t, useDurableStorage) {
  const fixture = await repo(t)
  const { cwd, storageRoot } = fixture
  const host = await boot(cwd, useDurableStorage ? storageRoot : undefined)
  const ids = {}
  let projectId, expected, evidenceA
  try {
    assert.match(await host.call('roadmap_claim', { task_id: 'M1.1' }), /^Claimed M1\.1/)

    // Build A: the first attempt, with a failing criterion.
    await writeFile(join(cwd, 'login.txt'), 'v1\n')
    await writeFile(join(cwd, '.gitignore'), 'evidence/\n')
    fixture.git('add', 'login.txt', '.gitignore')
    ids.commitA = fixture.commit('Login A')
    await mkdir(join(cwd, 'evidence'))
    await writeFile(join(cwd, 'evidence', 'error-state.png'), PNG)
    const reportA = await host.call('roadmap_report_qa', {
      commit: ids.commitA.slice(0, 7),
      build: 'build A',
      summary: 'First pass.',
      results: [
        { criterion: 'login works', result: 'pass', evidence: [{ title: 'npm test log', text: LOG_A }] },
        { criterion: 'errors are shown', result: 'fail', note: 'No message on a wrong password.', evidence: [{ title: 'Error state capture', path: 'evidence/error-state.png' }] },
        { criterion: 'works offline', result: 'not-checked', evidence: [{ title: 'Why not checked', text: 'No offline fixture yet.' }] },
      ],
    })
    const matchA = /^Filed QA report ([0-9a-f-]{36}) on M1\.1 for commit ([0-9a-f]{40}) \(build build A\) by owner\./.exec(reportA)
    assert.ok(matchA, reportA)
    assert.equal(matchA[2], ids.commitA, 'the short sha is stored as the full commit')
    assert.match(reportA, /Verdict: fail\. Results: Pass 1, Fail 1, Not checked 1 across 3 criteria, with 3 evidence items stored\./)
    assert.match(reportA, /first report on this task/)
    assert.ok(!reportA.includes('# pass 12'), 'the tool result never echoes evidence')
    ids.reportA = matchA[1]
    const projectMatch = /\/projects\/([0-9a-f]+)\/qa-reports\?taskId=M1\.1$/m.exec(reportA)
    assert.ok(projectMatch, reportA)
    projectId = projectMatch[1]
    const list = async (query = '?taskId=M1.1') => {
      const response = await host.request(`/projects/${projectId}/qa-reports${query}`)
      assert.equal(response.status, 200, JSON.stringify(response.json))
      return response.json
    }
    const afterA = await list()
    assert.equal(afterA.reports.length, 1)
    assert.ok(afterA.reports[0].latest)
    evidenceA = afterA.reports[0].results.map(row => row.evidence[0].id)

    // Build B: the fix, reported by the QA sub-agent two levels below the claim holder.
    await writeFile(join(cwd, 'login.txt'), 'v2\n')
    fixture.git('add', 'login.txt')
    ids.commitB = fixture.commit('Login B')
    const reportB = await host.call('roadmap_report_qa', {
      commit: ids.commitB,
      results: [
        { criterion: 'login works', result: 'pass', evidence: [{ title: 'npm test log', text: 'npm test\n# pass 13\n' }] },
        { criterion: 'errors are shown', result: 'pass', evidence: [{ title: 'Error state capture', path: join(cwd, 'evidence', 'error-state.png') }] },
      ],
    }, 'qa-sub')
    const matchB = /^Filed QA report ([0-9a-f-]{36}) on M1\.1 for commit ([0-9a-f]{40}) by qa-sub\./.exec(reportB)
    assert.ok(matchB, reportB)
    assert.equal(matchB[2], ids.commitB)
    assert.match(reportB, new RegExp(`supersedes report ${ids.reportA} on commit ${ids.commitA}`))
    ids.reportB = matchB[1]

    // B is the latest; A is superseded by B and reads exactly as before.
    const afterB = await list()
    expected = [
      {
        id: ids.reportB, taskId: 'M1.1', commit: ids.commitB, build: null, verdict: 'pass', latest: true, supersededBy: null,
        results: [
          { criterion: 'login works', result: 'pass', evidence: [['npm test log', 'text', 'text/plain']] },
          { criterion: 'errors are shown', result: 'pass', evidence: [['Error state capture', 'image', 'image/png']] },
        ],
      },
      {
        id: ids.reportA, taskId: 'M1.1', commit: ids.commitA, build: 'build A', verdict: 'fail', latest: false, supersededBy: ids.reportB,
        results: [
          { criterion: 'login works', result: 'pass', evidence: [['npm test log', 'text', 'text/plain']] },
          { criterion: 'errors are shown', result: 'fail', evidence: [['Error state capture', 'image', 'image/png']] },
          { criterion: 'works offline', result: 'not-checked', evidence: [['Why not checked', 'text', 'text/plain']] },
        ],
      },
    ]
    assert.deepEqual(shown(afterB), expected)
    const { latest: _l, supersededBy: _s, ...stableA } = afterB.reports[1]
    const { latest: _l0, supersededBy: _s0, ...firstA } = afterA.reports[0]
    assert.deepEqual(stableA, firstA, 'report A is unchanged by report B')
    assert.deepEqual(afterB.reports[1].supersededBy, { id: ids.reportB, commit: ids.commitB, build: null, at: afterB.reports[0].at })
    assert.ok(afterB.reports.every(report => report.results.every(row => row.evidence.every(item => !('content' in item)))), 'the list carries no evidence content')
    assert.equal(afterB.reports[1].branch, 'main', 'the claim branch')
    assert.equal(afterB.branchHead, null, 'task claimed on baseBranch reports null branchHead')
    assert.equal(afterB.reports[0].author, 'qa-sub')

    // Evidence of A still opens, names A's commit and says it is not current.
    const opened = await host.request(`/projects/${projectId}/qa-evidence/${evidenceA[1]}`)
    assert.equal(opened.status, 200)
    assert.equal(opened.json.content, PNG.toString('base64'))
    assert.deepEqual([opened.json.kind, opened.json.mediaType, opened.json.length], ['image', 'image/png', PNG.length])
    assert.deepEqual(opened.json.report, {
      id: ids.reportA, taskId: 'M1.1', commit: ids.commitA, build: 'build A', at: afterB.reports[1].at, latest: false,
      supersededBy: { id: ids.reportB, commit: ids.commitB, build: null, at: afterB.reports[0].at },
    })
    assert.equal((await host.request(`/projects/${projectId}/qa-evidence/${evidenceA[0]}`)).json.content, LOG_A)
    const evidenceB = afterB.reports[0].results[0].evidence[0].id
    const openedB = await host.request(`/projects/${projectId}/qa-evidence/${evidenceB}`)
    assert.deepEqual([openedB.json.report.id, openedB.json.report.latest, openedB.json.report.supersededBy], [ids.reportB, true, null])
    const single = await host.request(`/projects/${projectId}/qa-reports/${ids.reportA}`)
    assert.deepEqual([single.status, single.json.id, single.json.latest], [200, ids.reportA, false])

    // Rejections leave nothing behind.
    const reject = async (args, code, session = 'owner') => {
      const text = await host.call('roadmap_report_qa', args, session)
      assert.match(text, new RegExp(`^Error ${code}:`), `${JSON.stringify(args)} → ${text}`)
    }
    const ok = [{ criterion: 'login works', result: 'pass', evidence: [{ title: 'log', text: 'ok' }] }]
    await writeFile(join(cwd, 'evidence', 'binary.bin'), Buffer.from([0x00, 0xff, 0xfe, 0x00]))
    await writeFile(join(cwd, 'evidence', 'huge.txt'), 'x'.repeat(200_001))
    await reject({ commit: '0000000000000000000000000000000000000000', results: ok }, 'unknown-commit')
    await reject({ commit: 'HEAD', results: ok }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'pass', evidence: [] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'passed', evidence: [{ title: 'log', text: 'ok' }] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: ' ', result: 'pass', evidence: [{ title: 'log', text: 'ok' }] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'pass', evidence: [{ title: 'log', text: 'ok', path: 'evidence/huge.txt' }] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'pass', evidence: [{ title: 'bin', path: 'evidence/binary.bin' }] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'pass', evidence: [{ title: 'big', path: 'evidence/huge.txt' }] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'pass', evidence: [{ title: 'gone', path: 'evidence/missing.png' }] }] }, 'invalid-qa-report')
    await reject({ commit: ids.commitB, results: ok }, 'not-claim-holder', 'stranger')
    await reject({ commit: ids.commitB, results: [{ criterion: 'x', result: 'pass', evidence: [{ title: 'outside', path: '/etc/hosts' }] }] }, 'invalid-qa-report')
    // Another task's session reports on its own task, never on M1.1.
    assert.match(await host.call('roadmap_claim', { task_id: 'M1.2' }, 'other'), /^Claimed M1\.2/)
    // An SVG is never an image: it is kept and shown as plain text.
    await writeFile(join(cwd, 'evidence', 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    assert.match(await host.call('roadmap_report_qa', {
      commit: ids.commitB, results: [{ criterion: 'logout works', result: 'pass', evidence: [{ title: 'Diagram', path: 'evidence/diagram.svg' }] }],
    }, 'other'), /^Filed QA report [0-9a-f-]{36} on M1\.2 /)
    const svgRow = (await list('?taskId=M1.2')).reports[0].results[0].evidence[0]
    assert.deepEqual([svgRow.kind, svgRow.mediaType], ['text', 'text/plain'])
    assert.deepEqual(shown(await list()), expected, 'M1.1 is unchanged by rejections and by M1.2')
    const allReports = await list('')
    assert.equal('branchHead' in allReports, false, 'project-wide GET /qa-reports omits branchHead')
    assert.deepEqual(allReports.reports.map(report => report.taskId), ['M1.1', 'M1.1', 'M1.2'])
    assert.deepEqual(allReports.reports.at(-1).results[0].evidence[0].kind, 'text')

    // HTTP rejections.
    assert.equal((await host.request(`/projects/${projectId}/qa-reports`, { authorized: false })).status, 401)
    assert.deepEqual(Object.values(await host.request(`/projects/${projectId}/qa-evidence/nope`).then(r => ({ s: r.status, c: r.json.code }))), [400, 'invalid-evidence-id'])
    const unknown = await host.request(`/projects/${projectId}/qa-evidence/00000000-0000-4000-8000-000000000000`)
    assert.deepEqual([unknown.status, unknown.json.code], [404, 'unknown-evidence'])
    assert.equal((await host.request(`/projects/ffffffffffffffff/qa-evidence/${evidenceA[0]}`)).json.code, 'unknown-project')
    assert.equal((await host.request('/projects/ffffffffffffffff/qa-reports')).status, 404)
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await host.request(`/projects/${projectId}/qa-reports`, { method })
      assert.deepEqual([response.status, response.allow], [405, 'GET'])
    }
  } finally {
    await host.close()
  }

  if (useDurableStorage) {
    const output = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--read', storageRoot, projectId, evidenceA[1]],
      { encoding: 'utf8', timeout: 15_000 })
    const reopened = JSON.parse(output)
    assert.notEqual(reopened.pid, process.pid)
    assert.deepEqual(shown(reopened.list), expected)
    assert.equal(reopened.evidence.content, PNG.toString('base64'))
    assert.deepEqual([reopened.evidence.report.id, reopened.evidence.report.commit, reopened.evidence.report.latest], [ids.reportA, ids.commitA, false])
  }
}

if (process.argv[2] === '--read') {
  const [, , , storageRoot, projectId, evidenceId] = process.argv
  const host = await boot(undefined, storageRoot)
  try {
    const list = (await host.request(`/projects/${projectId}/qa-reports?taskId=M1.1`)).json
    const evidence = (await host.request(`/projects/${projectId}/qa-evidence/${evidenceId}`)).json
    console.log(JSON.stringify({ pid: process.pid, list, evidence }))
  } finally {
    await host.close()
  }
} else {
  test('reporting on build B supersedes, never overwrites, build A; evidence opens with its own commit', t => scenario(t, false))
  test('task-scoped GET /qa-reports returns 40-char branchHead while project-wide GET omits it', async (t) => {
    const fixture = await repo(t)
    const { cwd } = fixture
    fixture.git('checkout', '-qb', 'task/m1-1')
    const host = await boot(cwd)
    try {
      assert.match(await host.call('roadmap_claim', { task_id: 'M1.1' }), /^Claimed M1\.1/)
      await writeFile(join(cwd, 'login.txt'), 'v1\n')
      fixture.git('add', 'login.txt')
      const commitA = fixture.commit('Task branch commit A')
      const reportText = await host.call('roadmap_report_qa', {
        commit: commitA,
        results: [{ criterion: 'login works', result: 'pass', evidence: [{ title: 'log', text: 'ok' }] }],
      })
      const projectMatch = /\/projects\/([0-9a-f]+)\/qa-reports\?taskId=M1\.1$/m.exec(reportText)
      assert.ok(projectMatch, reportText)
      const projectId = projectMatch[1]

      // Advance the task branch past the reported commit to prove branchHead tracks current HEAD.
      await writeFile(join(cwd, 'login.txt'), 'v2\n')
      fixture.git('add', 'login.txt')
      const headSha = fixture.commit('Task branch commit B')
      assert.match(headSha, /^[0-9a-f]{40}$/)

      const scoped = await host.request(`/projects/${projectId}/qa-reports?taskId=M1.1`)
      assert.equal(scoped.status, 200)
      assert.equal(scoped.json.reports.length, 1)
      assert.equal(scoped.json.reports[0].commit, commitA)
      assert.equal(scoped.json.branchHead, headSha)

      const wide = await host.request(`/projects/${projectId}/qa-reports`)
      assert.equal(wide.status, 200)
      assert.equal('branchHead' in wide.json, false)

      // Once the task branch ref is deleted, branchHead degrades cleanly to null.
      fixture.git('checkout', '-q', 'main')
      fixture.git('branch', '-D', 'task/m1-1')
      const afterDelete = await host.request(`/projects/${projectId}/qa-reports?taskId=M1.1`)
      assert.equal(afterDelete.status, 200)
      assert.equal(afterDelete.json.branchHead, null)
    } finally {
      await host.close()
    }
  })
  test('two-build QA reports read back unchanged in a fresh process on the durable DSH domain', {
    skip: !durable && 'Set ROADMAP_REVISIONS_DSH=1 with DSH storage peers available to Node',
  }, t => scenario(t, true))
}
