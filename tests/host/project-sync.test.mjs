/**
 * End-to-end host tests for `.roadmap/` project bundle sync (`src/features/project-sync`),
 * first-sight clone auto-hydration, post-merge auto-sync, divergence resolution,
 * and one-way legacy `ROADMAP.md` migration (spec 2026-12-08 §3–§7).
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { installHost, resolveConfig } from '../../index.mjs'
import { BASE_PATH } from '../../src/api.mjs'
import { pilotConfirmationToken } from '../../src/features/pilot/model.mjs'
import { serializeBundle } from '../../src/core/roadmap-bundle.mjs'
import * as gitModule from '../../src/core/git.mjs'
import { feedbackTable, memoryBlobTable, memoryTable } from '../../src/core/store.mjs'
import { createRoadmapService } from '../../src/service.mjs'

/** Minimal 1x1 PNG for QA image evidence testing. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
  }).trim()
}

async function makeTempRoot(t, prefix = 'rb-project-sync-') {
  const raw = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  const real = await fs.realpath(raw)
  t.after(() => fs.rm(real, { recursive: true, force: true, maxRetries: 3 }))
  return real
}

async function initEmptyGitRepo(dir, { initialFile = 'README.md', content = '# Demo\n' } = {}) {
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Roadmap Sync Test')
  git(dir, 'config', 'user.email', 'sync@test.local')
  git(dir, 'config', 'commit.gpgsign', 'false')
  if (initialFile !== null) {
    await fs.writeFile(path.join(dir, initialFile), content, 'utf8')
    git(dir, 'add', '--', initialFile)
    git(dir, 'commit', '-q', '-m', 'chore: initial commit')
  }
  return dir
}

/**
 * Boot a completely isolated DSH host instance with empty memory storage,
 * registered HTTP API server, and registered agent tools.
 */
async function bootMachineHost(t) {
  const tools = new Map()
  const effects = []
  const liveSessions = new Map()
  let route

  const registerSession = (id, cwd, parentSession) => {
    const header = parentSession
      ? { id, origin: 'subagent', parentSession }
      : { id }
    liveSessions.set(id, { header, cwd })
  }

  const services = {
    workingDirectory: { get: session => session?.cwd },
    sessions: { get: id => liveSessions.get(id) },
    tools: {
      register: (tool) => {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    webServer: {
      register: (entry) => {
        route = entry
        return () => { route = undefined }
      },
    },
    connection: {
      requestRejection: req => (req.headers.authorization === 'Bearer test-token' ? undefined : 401),
    },
  }
  const ctx = {
    get: name => services[name],
    on() {},
    effect: fn => effects.push(fn()),
    logger: { info() {}, warn() {} },
  }

  const host = installHost(ctx, resolveConfig({ gitTimeoutMs: 20_000, verifyTimeoutMs: 20_000, pollIntervalMs: 1000 }))
  await host.ready
  assert.ok(route?.handler, 'expected installHost to register webServer route')

  const server = http.createServer(route.handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`

  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    route?.handler?.close?.()
    server.closeAllConnections?.()
    if (server.listening) await new Promise(resolve => server.close(resolve))
    for (const dispose of [...effects].reverse()) await dispose?.()
  }
  t.after(close)

  const request = async (method, apiPath, body) => {
    const headers = { authorization: 'Bearer test-token' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    const res = await fetch(`${origin}${BASE_PATH}${apiPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }

  const callTool = async (name, args, { sessionId = 'agent-1', cwd, parentSession } = {}) => {
    const tool = tools.get(name)
    assert.ok(tool, `expected tool ${name} to be registered`)
    registerSession(sessionId, cwd, parentSession)
    const session = liveSessions.get(sessionId)
    return tool.execute(args, { agent: { session } })
  }

  const openStream = async (projectId) => {
    const controller = new AbortController()
    const res = await fetch(`${origin}${BASE_PATH}/stream?projectId=${encodeURIComponent(projectId)}`, {
      headers: { authorization: 'Bearer test-token', accept: 'text/event-stream' },
      signal: controller.signal,
    })
    assert.equal(res.status, 200)
    const frames = []
    const decoder = new TextDecoder()
    let buf = ''
    void (async () => {
      try {
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk, { stream: true })
          let idx
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, idx)
            buf = buf.slice(idx + 2)
            if (block.startsWith('data: ')) frames.push(JSON.parse(block.slice(6)))
          }
        }
      } catch {
        // stream aborted on cleanup
      }
    })()
    return { frames, close: () => controller.abort() }
  }

  return { host, tools, request, callTool, openStream, registerSession, close }
}

async function waitUntil(predicate, label, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail(`Timed out waiting for ${label}`)
}

/** Minimal valid bundle document/record pair for direct-sync host tests. */
const bundleDoc = (title = 'Hydrated Board') => ({
  projectId: 'seed',
  version: 1,
  title,
  preamble: 'Synced from `.roadmap/`.',
  milestones: [{
    id: 'M1',
    title: 'Core',
    description: '',
    dropped: null,
    tasks: [{ id: 'M1.1', title: 'One', description: '', doneWhen: 'Done', depends: [], feedbackId: null }],
  }],
  importedFrom: null,
  updatedAt: 1,
})
const bundleRecord = (overrides = {}) => ({
  projectId: 'seed',
  commonDir: '/seed/.git',
  repoName: 'seed',
  baseBranch: 'main',
  roadmapPath: 'ROADMAP.md',
  verifyCommand: 'true',
  pilotConfig: { superpowers: false, maxGoalRounds: 200 },
  roadmapSource: 'db',
  events: [],
  updatedAt: 1,
  ...overrides,
})
const FEEDBACK_ROW = {
  id: 'fb-1', projectId: 'seed', milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'Follow up',
  category: 'addition', actor: 'board', createdAt: 2, version: 1, status: 'pending',
  resolution: null, conversion: null, retiredTaskIds: [], sessions: [],
}
const REPORT_ID = '550e8400-e29b-41d4-a716-446655440000'
const TEXT_EVIDENCE_ID = '660e8400-e29b-41d4-a716-446655440001'
const QA_TEXT = 'PASS 12/12 checks'
const qaFixture = () => ({
  qaReports: [{
    id: REPORT_ID, projectId: 'seed', taskId: 'M1.1', commit: 'a'.repeat(40), build: null, branch: null,
    summary: 'All green', author: 'sess-qa', at: 3,
    results: [{
      criterion: 'Done', result: 'pass', note: null,
      evidence: [{ id: TEXT_EVIDENCE_ID, title: 'log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: QA_TEXT.length }],
    }],
  }],
  qaEvidence: [{
    id: TEXT_EVIDENCE_ID, projectId: 'seed', taskId: 'M1.1', reportId: REPORT_ID, title: 'log',
    kind: 'text', mediaType: 'text/plain; charset=utf-8', length: QA_TEXT.length, blob: `sha256-${'0'.repeat(64)}`, at: 3,
  }],
})

async function bundleFiles({ doc = bundleDoc(), record = bundleRecord(), feedbackRows = [], qaReports = [], qaEvidence = [] } = {}) {
  const { files } = await serializeBundle({
    doc, record, feedbackRows, qaReports, qaEvidence,
    getBlobContent: async () => QA_TEXT,
  })
  return files
}

async function writeBundleFiles(dir, files) {
  for (const [relPath, contents] of files) {
    const target = path.join(dir, '.roadmap', relPath)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, contents, 'utf8')
  }
}

async function commitBundle(dir, message = 'chore: add .roadmap bundle') {
  git(dir, 'add', '.roadmap')
  git(dir, 'commit', '-q', '-m', message)
}

test('Scenario 1: Machine A -> merge auto-sync -> push -> git clone -> Machine B auto-hydration & continuity', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-1-')
  const machineADir = await initEmptyGitRepo(path.join(root, 'machine-a'))
  const machineA = await bootMachineHost(t)

  // 1. Machine A opens empty repo -> blank 'db' mode, uninitialized sync status
  const idA = await machineA.host.service.projectForCwd(machineADir)
  const initSync = await machineA.request('GET', `/projects/${idA}/sync`)
  assert.equal(initSync.status, 200)
  assert.equal(initSync.json.status, 'uninitialized')
  assert.equal(initSync.json.gitHash, null)
  assert.equal(initSync.json.hasLegacyMarkdown, false)

  const syncToolText0 = await machineA.callTool('roadmap_sync_status', {}, { sessionId: 's-probe', cwd: machineADir })
  assert.match(syncToolText0, /uninitialized/)

  // Populate DB roadmap M1 with M1.1, M1.2 (depends M1.1), M1.3 (depends M1.1) including free Markdown
  let res = await machineA.request('PUT', `/projects/${idA}/roadmap/meta`, {
    baseVersion: 0,
    title: 'Cross-Machine Sync Board',
    preamble: '### Overview\nShared across machines via `.roadmap/`.',
  })
  assert.equal(res.status, 200)

  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones`, {
    baseVersion: res.json.roadmap.version,
    title: 'Foundation',
    description: 'Core platform tasks.\n## Subheading allowed in JSON',
  })
  assert.equal(res.status, 201)

  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'CI pipeline',
    description: 'Configure CI.\n- Done when: markdown markers inside description are preserved',
    doneWhen: 'Pipeline green on PR\nAll checks pass',
    depends: [],
  })
  assert.equal(res.status, 201)

  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'Review workflow',
    description: 'Human review flow.',
    doneWhen: 'Feedback round-trips',
    depends: ['M1.1'],
  })
  assert.equal(res.status, 201)

  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'Cross-machine handoff',
    description: 'Active task picked up on Machine B.',
    doneWhen: 'Claimable immediately after clone',
    depends: ['M1.1'],
  })
  assert.equal(res.status, 201)

  res = await machineA.request('PUT', `/projects/${idA}/settings`, { verifyCommand: 'true' })
  assert.equal(res.status, 200)

  // Push initial `.roadmap/` so post-merge auto-sync is armed
  const firstPush = await machineA.request('POST', `/projects/${idA}/sync/push`, { commitToBase: true })
  assert.equal(firstPush.status, 200)
  assert.equal(firstPush.json.status, 'synced')
  assert.match(firstPush.json.commit, /^[0-9a-f]{40}$/)
  assert.equal((await machineA.request('GET', `/projects/${idA}/sync`)).json.status, 'synced')

  // 2. Claim M1.1 in a worktree, commit work, file QA report (1 inline text + 1 PNG image), submit, and Approve & Merge
  const wt1 = path.join(root, 'wt-m1-1')
  git(machineADir, 'worktree', 'add', '-q', '-b', 'task/m1-1', wt1, 'main')
  await fs.writeFile(path.join(wt1, 'ci.yml'), 'name: ci\n', 'utf8')
  git(wt1, 'add', 'ci.yml')
  git(wt1, 'commit', '-q', '-m', 'feat: add ci workflow')
  const testedCommit = git(wt1, 'rev-parse', 'HEAD')

  const claim1Out = await machineA.callTool('roadmap_claim', { task_id: 'M1.1' }, { sessionId: 'sess-m1-1', cwd: wt1 })
  assert.match(claim1Out, /Claimed M1\.1/)

  const pngPath = path.join(wt1, 'capture.png')
  await fs.writeFile(pngPath, PNG_1X1)
  const qaOut = await machineA.callTool('roadmap_report_qa', {
    commit: testedCommit,
    build: '0.1.0-test',
    summary: 'Verified CI workflow and UI screenshot.',
    results: [
      {
        criterion: 'Pipeline green on PR',
        result: 'pass',
        evidence: [{ title: 'CI test output', text: 'PASS 18/18 checks green' }],
      },
      {
        criterion: 'All checks pass',
        result: 'pass',
        evidence: [{ title: 'Dashboard PNG', path: pngPath }],
      },
    ],
  }, { sessionId: 'sess-m1-1', cwd: wt1 })
  assert.match(qaOut, /pass/i)
  await fs.unlink(pngPath)

  await machineA.callTool('roadmap_submit', {
    task_id: 'M1.1',
    summary: 'Added CI workflow and verified all checks.',
  }, { sessionId: 'sess-m1-1', cwd: wt1 })

  const viewBeforeApprove = (await machineA.request('GET', `/view?projectId=${idA}`)).json
  const m11Before = viewBeforeApprove.milestones[0].tasks.find(item => item.id === 'M1.1')
  assert.equal(m11Before.status, 'review')
  assert.ok(m11Before.integrationToken)

  const approveRes = await machineA.request('POST', '/tasks/M1.1/approve', {
    projectId: idA,
    confirmation: m11Before.integrationToken,
  })
  assert.equal(approveRes.status, 202)
  await machineA.host.integrator.settled(idA)

  // Verify post-merge auto-sync committed `.roadmap/` onto main right after the merge commit!
  const recentSubjects = git(machineADir, 'log', '-2', '--format=%s').split('\n')
  assert.match(recentSubjects[0], /^chore\(roadmap\): sync board state after M1\.1/)
  assert.equal(recentSubjects[1], 'Merge M1.1 CI pipeline')
  const mergeCommitSha = git(machineADir, 'rev-parse', 'HEAD~1')

  const autoSyncedTasksJson = JSON.parse(git(machineADir, 'show', 'main:.roadmap/state/tasks.json'))
  const syncedM11Entry = autoSyncedTasksJson.tasks.find(item => item.taskId === 'M1.1')
  assert.ok(syncedM11Entry)
  assert.equal(syncedM11Entry.status, 'done')
  assert.equal(syncedM11Entry.integration?.outcome, 'merged')
  assert.equal(syncedM11Entry.integration?.commit, mergeCommitSha)
  assert.equal((await machineA.request('GET', `/projects/${idA}/sync`)).json.status, 'synced')

  // 3. Machine A leaves M1.2 in `review` (with human feedback history) and M1.3 in `in_progress`, plus Milestone Feedback
  const wt2 = path.join(root, 'wt-m1-2')
  git(machineADir, 'worktree', 'add', '-q', '-b', 'task/m1-2', wt2, 'main')
  await fs.writeFile(path.join(wt2, 'review.txt'), 'draft 1\n', 'utf8')
  git(wt2, 'add', 'review.txt')
  git(wt2, 'commit', '-q', '-m', 'feat: review flow')

  await machineA.callTool('roadmap_claim', { task_id: 'M1.2' }, { sessionId: 'sess-m1-2', cwd: wt2 })
  await machineA.callTool('roadmap_submit', { task_id: 'M1.2', summary: 'First draft of review flow.' }, { sessionId: 'sess-m1-2', cwd: wt2 })
  // Human sends feedback (sess-m1-2 has no live turn delivery -> undeliverable releases to todo while retaining feedback)
  const fbTaskRes = await machineA.request('POST', '/tasks/M1.2/feedback', {
    projectId: idA,
    text: 'Please tighten validation error copy.',
  })
  assert.equal(fbTaskRes.status, 200)
  // Agent re-claims and re-submits M1.2 -> now in `review` with feedback history!
  await machineA.callTool('roadmap_claim', { task_id: 'M1.2' }, { sessionId: 'sess-m1-2b', cwd: wt2 })
  await machineA.callTool('roadmap_submit', {
    task_id: 'M1.2',
    summary: 'Tightened validation error copy per feedback.',
  }, { sessionId: 'sess-m1-2b', cwd: wt2 })

  const wt3 = path.join(root, 'wt-m1-3')
  git(machineADir, 'worktree', 'add', '-q', '-b', 'task/m1-3', wt3, 'main')
  await fs.writeFile(path.join(wt3, 'handoff.txt'), 'wip\n', 'utf8')
  git(wt3, 'add', 'handoff.txt')
  git(wt3, 'commit', '-q', '-m', 'wip: start handoff')
  await machineA.callTool('roadmap_claim', { task_id: 'M1.3' }, { sessionId: 'sess-m1-3', cwd: wt3 })
  await machineA.callTool('roadmap_note', { task_id: 'M1.3', text: 'Halfway done on Machine A.' }, { sessionId: 'sess-m1-3', cwd: wt3 })

  // Add Milestone Feedback item on M1
  const mFbRes = await machineA.request('POST', `/projects/${idA}/milestones/M1/feedback`, {
    sourceTaskId: 'M1.1',
    category: 'addition',
    text: 'Add a nightly smoke workflow later.',
  })
  assert.equal(mFbRes.status, 201)

  assert.equal((await machineA.request('GET', `/projects/${idA}/sync`)).json.status, 'ahead')
  const pushA = await machineA.request('POST', `/projects/${idA}/sync/push`, {})
  assert.equal(pushA.status, 200)
  assert.equal(pushA.json.status, 'synced')

  // 4. Machine B runs `git clone` into a separate directory with brand-new empty DSH storage
  const machineBDir = path.join(root, 'machine-b')
  git(root, 'clone', '-q', machineADir, machineBDir)
  git(machineBDir, 'config', 'user.name', 'Machine B Developer')
  git(machineBDir, 'config', 'user.email', 'dev-b@test.local')
  git(machineBDir, 'config', 'commit.gpgsign', 'false')

  const machineB = await bootMachineHost(t)
  const idB = await machineB.host.service.projectForCwd(machineBDir)

  const viewB = (await machineB.request('GET', `/view?projectId=${idB}`)).json
  assert.equal(viewB.project.roadmapSource, 'db')
  assert.equal(viewB.project.verifyCommand, 'true')
  assert.equal(viewB.title, 'Cross-Machine Sync Board')
  assert.equal(typeof viewB.project.bundleSyncedAt, 'number')

  const [m11B, m12B, m13B] = viewB.milestones[0].tasks
  // M1.1: done, mergeable false, merge commit preserved, no dead synced:* chat sessions
  assert.equal(m11B.status, 'done')
  assert.equal(m11B.mergeable, false)
  assert.equal(m11B.integration?.outcome, 'merged')
  assert.equal(m11B.integration?.commit, mergeCommitSha)
  assert.deepEqual(m11B.chatSessionIds, [])

  // M1.2: review, branch & summary preserved, no dead synced:* chat sessions
  assert.equal(m12B.status, 'review')
  assert.equal(m12B.target?.branch, 'task/m1-2')
  assert.equal(m12B.lastSummary, 'Tightened validation error copy per feedback.')
  assert.deepEqual(m12B.chatSessionIds, [])

  // M1.3: sanitized from Machine A's in_progress to claimable todo!
  assert.equal(m13B.status, 'todo')
  assert.equal(m13B.claim, null)
  assert.equal(m13B.target?.branch, 'task/m1-3')
  assert.deepEqual(m13B.chatSessionIds, [])

  // Sync status on Machine B right after hydration MUST be 'synced' (not false 'ahead' from sanitization)
  const syncB0 = await machineB.request('GET', `/projects/${idB}/sync`)
  assert.equal(syncB0.status, 200)
  assert.equal(syncB0.json.status, 'synced')

  // Pushing from a sanitized clone must be a no-op: it must not erase Machine A's live claim.
  const headBBeforePush = git(machineBDir, 'rev-parse', 'HEAD')
  const tasksBeforePush = git(machineBDir, 'show', 'main:.roadmap/state/tasks.json')
  const sanitizedPush = await machineB.request('POST', `/projects/${idB}/sync/push`, {})
  assert.equal(sanitizedPush.status, 200)
  assert.equal(sanitizedPush.json.noop, true)
  assert.equal(sanitizedPush.json.commit, null)
  assert.equal(sanitizedPush.json.filesWritten, 0)
  assert.equal(git(machineBDir, 'rev-parse', 'HEAD'), headBBeforePush)
  assert.equal(git(machineBDir, 'show', 'main:.roadmap/state/tasks.json'), tasksBeforePush)

  // Milestone feedback item hydrated on Machine B
  const fbListB = await machineB.request('GET', `/projects/${idB}/milestones/M1/feedback`)
  assert.equal(fbListB.status, 200)
  assert.equal(fbListB.json.feedback.length, 1)
  assert.equal(fbListB.json.feedback[0].text, 'Add a nightly smoke workflow later.')

  // QA report hydrated on Machine B: inline text readable (200), binary PNG returns 404 qa-evidence-not-synced
  const qaListB = await machineB.request('GET', `/projects/${idB}/qa-reports?taskId=M1.1`)
  assert.equal(qaListB.status, 200)
  assert.equal(qaListB.json.reports.length, 1)
  assert.equal(qaListB.json.reports[0].verdict, 'pass')
  const textEvRef = qaListB.json.reports[0].results[0].evidence[0]
  const imgEvRef = qaListB.json.reports[0].results[1].evidence[0]

  const textEvRes = await machineB.request('GET', `/projects/${idB}/qa-evidence/${textEvRef.id}`)
  assert.equal(textEvRes.status, 200)
  assert.equal(textEvRes.json.content, 'PASS 18/18 checks green')

  const imgEvRes = await machineB.request('GET', `/projects/${idB}/qa-evidence/${imgEvRef.id}`)
  assert.equal(imgEvRes.status, 404)
  assert.equal(imgEvRes.json.code, 'qa-evidence-not-synced')

  // Agent on Machine B immediately claims M1.3!
  const claimBOut = await machineB.callTool('roadmap_claim', { task_id: 'M1.3' }, {
    sessionId: 'machine-b-agent',
    cwd: machineBDir,
  })
  assert.match(claimBOut, /Claimed M1\.3/)
  const viewBAfterClaim = (await machineB.request('GET', `/view?projectId=${idB}`)).json
  const m13AfterClaim = viewBAfterClaim.milestones[0].tasks.find(item => item.id === 'M1.3')
  assert.equal(m13AfterClaim.status, 'in_progress')
  assert.equal(m13AfterClaim.claim?.sessionId, 'machine-b-agent')
  assert.deepEqual(m13AfterClaim.chatSessionIds, ['machine-b-agent'])
})

test('Scenario 2: synced / ahead / behind / diverged lifecycle, SSE broadcast, force override, and bundle-invalid guard', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-2-')
  const machineADir = await initEmptyGitRepo(path.join(root, 'machine-a'))
  const machineA = await bootMachineHost(t)
  const idA = await machineA.host.service.projectForCwd(machineADir)

  // Seed M1 + M1.1 on Machine A and push `.roadmap/`
  let res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones`, {
    baseVersion: 0,
    title: 'Sync Lifecycle',
  })
  assert.equal(res.status, 201)
  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'Initial task',
    doneWhen: 'Done',
  })
  assert.equal(res.status, 201)
  assert.equal((await machineA.request('POST', `/projects/${idA}/sync/push`, {})).status, 200)

  // Clone to Machine B & open SSE stream
  const machineBDir = path.join(root, 'machine-b')
  git(root, 'clone', '-q', machineADir, machineBDir)
  git(machineBDir, 'config', 'user.name', 'Machine B')
  git(machineBDir, 'config', 'user.email', 'b@test.local')
  git(machineBDir, 'config', 'commit.gpgsign', 'false')

  const machineB = await bootMachineHost(t)
  const idB = await machineB.host.service.projectForCwd(machineBDir)
  const sseB = await machineB.openStream(idB)
  t.after(() => sseB.close())
  await waitUntil(() => sseB.frames.length >= 1, 'initial SSE frame on Machine B')

  // Machine A edits roadmap + pushes -> Machine B `git pull`s -> Machine B is `behind`
  const docA = (await machineA.request('GET', `/projects/${idA}/roadmap`)).json
  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones/M1/tasks`, {
    baseVersion: docA.version,
    title: 'Added on Machine A',
    doneWhen: 'Synced to B',
  })
  assert.equal(res.status, 201)
  assert.equal((await machineA.request('GET', `/projects/${idA}/sync`)).json.status, 'ahead')
  assert.equal((await machineA.request('POST', `/projects/${idA}/sync/push`, {})).status, 200)

  git(machineBDir, 'pull', '-q', '--ff-only')
  const behindSync = await machineB.request('GET', `/projects/${idB}/sync`)
  assert.equal(behindSync.status, 200)
  assert.equal(behindSync.json.status, 'behind')

  const toolBehind = await machineB.callTool('roadmap_sync_status', {}, { sessionId: 'b-tool', cwd: machineBDir })
  assert.match(toolBehind, /behind/)

  // Pushing while behind without force fails with 409 sync-diverged
  const pushWhileBehind = await machineB.request('POST', `/projects/${idB}/sync/push`, {})
  assert.equal(pushWhileBehind.status, 409)
  assert.equal(pushWhileBehind.json.code, 'sync-diverged')

  // Pulling updates Machine B's BoardView and broadcasts over SSE!
  const framesBeforePull = sseB.frames.length
  const pullRes = await machineB.request('POST', `/projects/${idB}/sync/pull`, {})
  assert.equal(pullRes.status, 200)
  assert.equal(pullRes.json.sync.status, 'synced')
  assert.deepEqual(pullRes.json.milestones[0].tasks.map(item => item.id), ['M1.1', 'M1.2'])
  await waitUntil(() => sseB.frames.length > framesBeforePull, 'SSE frame after pull')
  assert.deepEqual(sseB.frames.at(-1).milestones[0].tasks.map(item => item.id), ['M1.1', 'M1.2'])

  // Concurrent local edit on Machine B + new pushed commit on Machine A -> `diverged`
  const docB = (await machineB.request('GET', `/projects/${idB}/roadmap`)).json
  const editB = await machineB.request('POST', `/projects/${idB}/roadmap/milestones`, {
    baseVersion: docB.version,
    title: 'Local M2 on Machine B',
  })
  assert.equal(editB.status, 201)
  assert.equal((await machineB.request('GET', `/projects/${idB}/sync`)).json.status, 'ahead')

  // Pulling while `ahead` without force fails with 409 sync-diverged
  const pullWhileAhead = await machineB.request('POST', `/projects/${idB}/sync/pull`, {})
  assert.equal(pullWhileAhead.status, 409)
  assert.equal(pullWhileAhead.json.code, 'sync-diverged')

  const docA2 = (await machineA.request('GET', `/projects/${idA}/roadmap`)).json
  const editA2 = await machineA.request('POST', `/projects/${idA}/roadmap/milestones`, {
    baseVersion: docA2.version,
    title: 'Remote M2 on Machine A',
  })
  assert.equal(editA2.status, 201)
  assert.equal((await machineA.request('POST', `/projects/${idA}/sync/push`, {})).status, 200)
  git(machineBDir, 'pull', '-q', '--ff-only')

  const divergedSync = await machineB.request('GET', `/projects/${idB}/sync`)
  assert.equal(divergedSync.json.status, 'diverged')

  const nonForcedPush = await machineB.request('POST', `/projects/${idB}/sync/push`, {})
  assert.equal(nonForcedPush.status, 409)
  assert.equal(nonForcedPush.json.code, 'sync-diverged')

  const nonForcedPull = await machineB.request('POST', `/projects/${idB}/sync/pull`, {})
  assert.equal(nonForcedPull.status, 409)
  assert.equal(nonForcedPull.json.code, 'sync-diverged')

  // Forced pull resolves divergence cleanly in favor of `.roadmap/`
  const forcedPull = await machineB.request('POST', `/projects/${idB}/sync/pull`, { force: true })
  assert.equal(forcedPull.status, 200)
  assert.equal(forcedPull.json.sync.status, 'synced')
  assert.equal(forcedPull.json.milestones[1].title, 'Remote M2 on Machine A')
  assert.equal((await machineB.request('GET', `/projects/${idB}/sync`)).json.status, 'synced')

  // Malformed `.roadmap/manifest.json` on pull fails all-or-nothing with 422 bundle-invalid
  await fs.writeFile(path.join(machineBDir, '.roadmap/manifest.json'), '{ broken json\n', 'utf8')
  git(machineBDir, 'add', '.roadmap/manifest.json')
  git(machineBDir, 'commit', '-q', '-m', 'corrupt manifest')
  const invalidPull = await machineB.request('POST', `/projects/${idB}/sync/pull`, { force: true })
  assert.equal(invalidPull.status, 422)
  assert.equal(invalidPull.json.code, 'bundle-invalid')
  // Local DB roadmap remains intact!
  const intactView = (await machineB.request('GET', `/view?projectId=${idB}`)).json
  assert.equal(intactView.milestones[1].title, 'Remote M2 on Machine A')
})

test('Scenario 3: Legacy ROADMAP.md migration switches to db, deletes ROADMAP.md, commits .roadmap/, and preserves history', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-3-')
  const legacyRoadmap = [
    '# Roadmap: Legacy Service',
    '',
    'Legacy preamble.',
    '',
    '## M1: Core',
    'Goal: ship core.',
    '',
    '### M1.1: Bootstrap',
    'Set up repo.',
    '- Done when: repo builds',
    '- Depends: —',
    '',
    '### M1.2: Release',
    '- Done when: tag pushed',
    '- Depends: M1.1',
    '',
  ].join('\n')

  const repoDir = await initEmptyGitRepo(path.join(root, 'legacy-repo'), {
    initialFile: 'ROADMAP.md',
    content: legacyRoadmap,
  })

  const machine = await bootMachineHost(t)
  const projectId = await machine.host.service.projectForCwd(repoDir)

  const beforeView = (await machine.request('GET', `/view?projectId=${projectId}`)).json
  assert.equal(beforeView.project.roadmapSource, 'git')

  // Record existing ledger history on M1.1 (mark-done) before migration
  const doneRes = await machine.request('POST', '/tasks/M1.1/mark-done', { projectId })
  assert.equal(doneRes.status, 200)

  const syncBefore = await machine.request('GET', `/projects/${projectId}/sync`)
  assert.equal(syncBefore.status, 200)
  assert.equal(syncBefore.json.status, 'uninitialized')
  assert.equal(syncBefore.json.hasLegacyMarkdown, true)

  // Migrate in one call with removeLegacyMarkdown: true
  const migrateRes = await machine.request('POST', `/projects/${projectId}/sync/migrate`, {
    commitToBase: true,
    removeLegacyMarkdown: true,
  })
  assert.equal(migrateRes.status, 200)
  assert.equal(migrateRes.json.status, 'synced')
  assert.equal(migrateRes.json.removedLegacyMarkdown, true)
  assert.match(migrateRes.json.commit, /^[0-9a-f]{40}$/)
  assert.equal(migrateRes.json.view.project.roadmapSource, 'db')
  assert.equal(migrateRes.json.view.milestones[0].tasks[0].status, 'done')
  assert.equal(migrateRes.json.view.milestones[0].tasks[1].status, 'todo')

  // ROADMAP.md is deleted from both main HEAD and working tree, while `.roadmap/**` is committed
  assert.equal(fsSync.existsSync(path.join(repoDir, 'ROADMAP.md')), false)
  assert.equal(fsSync.existsSync(path.join(repoDir, '.roadmap/manifest.json')), true)
  const treeFiles = git(repoDir, 'ls-tree', '-r', '--name-only', 'main').split('\n').sort()
  assert.equal(treeFiles.includes('ROADMAP.md'), false)
  assert.ok(treeFiles.includes('.roadmap/manifest.json'))
  assert.ok(treeFiles.includes('.roadmap/milestones/M1.json'))
  assert.ok(treeFiles.includes('.roadmap/state/tasks.json'))

  const syncAfter = await machine.request('GET', `/projects/${projectId}/sync`)
  assert.equal(syncAfter.status, 200)
  assert.equal(syncAfter.json.status, 'synced')
  assert.equal(syncAfter.json.hasLegacyMarkdown, false)
})

test('Scenario 4: bundle-missing 404, commitToBase:false worktree export, and Milestone Pilot post-merge auto-sync', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-4-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'pilot-repo'))
  const machine = await bootMachineHost(t)
  const projectId = await machine.host.service.projectForCwd(repoDir)

  // Pull before `.roadmap/` exists returns 404 bundle-missing
  const missingPull = await machine.request('POST', `/projects/${projectId}/sync/pull`, {})
  assert.equal(missingPull.status, 404)
  assert.equal(missingPull.json.code, 'bundle-missing')

  // Seed M1 + M1.1
  let res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones`, {
    baseVersion: 0,
    title: 'Pilot Milestone',
  })
  assert.equal(res.status, 201)
  res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'Piloted task',
    doneWhen: 'Merged cleanly',
  })
  assert.equal(res.status, 201)

  // `commitToBase: false` writes working-tree `.roadmap/` without creating a git commit
  const headBeforeWt = git(repoDir, 'rev-parse', 'HEAD')
  const wtExport = await machine.request('POST', `/projects/${projectId}/sync/push`, { commitToBase: false })
  assert.equal(wtExport.status, 200)
  assert.equal(wtExport.json.commit, null)
  assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headBeforeWt)
  assert.equal(fsSync.existsSync(path.join(repoDir, '.roadmap/manifest.json')), true)

  // Clean untracked `.roadmap/` and commit `.roadmap/` to base so pilot merge auto-sync can commit cleanly
  await fs.rm(path.join(repoDir, '.roadmap'), { recursive: true, force: true })
  const basePush = await machine.request('POST', `/projects/${projectId}/sync/push`, { commitToBase: true })
  assert.equal(basePush.status, 200)

  // Set up awaiting_review pilot row and trigger pilotMerger
  const pilotWt = path.join(root, 'pilot-wt')
  git(repoDir, 'worktree', 'add', '-q', '-b', 'pilot/m1', pilotWt, 'main')
  await fs.writeFile(path.join(pilotWt, 'pilot.txt'), 'shipped\n', 'utf8')
  git(pilotWt, 'add', 'pilot.txt')
  git(pilotWt, 'commit', '-q', '-m', 'feat: pilot deliverable')
  const pilotTip = git(pilotWt, 'rev-parse', 'HEAD')

  const row = await machine.host.service.pilotCreateRow({
    projectId,
    milestoneId: 'M1',
    milestoneTitle: 'Pilot Milestone',
    taskIds: ['M1.1'],
    sessionId: 'pilot-sess',
    goalId: 'goal-1',
    branch: 'pilot/m1',
    worktree: pilotWt,
  })
  // Drive the real pilot lifecycle through its public service methods.
  machine.registerSession('pilot-sess', pilotWt)
  await machine.host.service.pilotSubmitSpec({ sessionId: 'pilot-sess', cwd: pilotWt, spec: '# Spec\nOK' })
  const planned = await machine.host.service.pilotSubmitPlan({ sessionId: 'pilot-sess', cwd: pilotWt, plan: '# Plan\n1. M1.1' })
  await machine.host.service.pilotDecide({ pilotId: row.id, gate: 'plan', decision: 'approve', revision: planned.pilot.revisions.at(-1).number })
  await machine.host.service.pilotTaskDone({ sessionId: 'pilot-sess', cwd: pilotWt, taskId: 'M1.1', note: 'Done', commit: pilotTip })
  await machine.host.service.pilotFinishImplementation({ sessionId: 'pilot-sess', cwd: pilotWt, summary: 'Implemented' })
  await machine.host.service.pilotRecordReview({ sessionId: 'pilot-sess', cwd: pilotWt, commit: pilotTip, verdict: 'clean', summary: 'Clean' })
  await machine.host.service.pilotStartBlindQa({ sessionId: 'pilot-sess', cwd: pilotWt, commit: pilotTip })
  await machine.callTool('roadmap_report_qa', {
    task_id: 'M1.1',
    commit: pilotTip,
    results: [{ criterion: 'Merged cleanly', result: 'pass', evidence: [{ title: 'ok', text: 'pass' }] }],
  }, { sessionId: 'pilot-qa', cwd: pilotWt, parentSession: 'pilot-sess' })
  await machine.host.service.pilotRecordQa({ sessionId: 'pilot-sess', cwd: pilotWt, commit: pilotTip, verdict: 'approve', summary: 'Approved' })

  const latestPilot = await machine.host.service.pilotGetById(row.id)
  assert.equal(latestPilot.phase, 'awaiting_review')
  const projInfo = machine.host.service.pilotProject(projectId)
  const token = pilotConfirmationToken(projInfo, latestPilot)

  await machine.host.pilotMerger.begin({ pilotId: row.id, confirmation: token })
  await machine.host.pilotMerger.settledAll()

  const subjects = git(repoDir, 'log', '-2', '--format=%s').split('\n')
  assert.match(subjects[0], /^chore\(roadmap\): sync board state after M1 Pilot Milestone/)
  assert.equal(subjects[1], 'Merge M1 Pilot Milestone')
  assert.equal((await machine.request('GET', `/projects/${projectId}/sync`)).json.status, 'synced')
})

test('Scenario 5: first sight refuses a malformed .roadmap/ bundle instead of starting an empty board', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-5-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'broken-repo'))
  await fs.mkdir(path.join(repoDir, '.roadmap'), { recursive: true })
  await fs.writeFile(path.join(repoDir, '.roadmap/manifest.json'), '{ broken json\n', 'utf8')
  git(repoDir, 'add', '.roadmap/manifest.json')
  git(repoDir, 'commit', '-q', '-m', 'chore: add broken bundle')

  const machine = await bootMachineHost(t)
  const invalid = error => error.code === 'bundle-invalid' && error.status === 422
  await assert.rejects(machine.host.service.projectForCwd(repoDir), invalid)
  assert.deepEqual(machine.host.service.listProjects(), [])
  await assert.rejects(machine.host.service.projectForCwd(repoDir), invalid)
})

test('Scenario 6: a base-busy migrate leaves git mode and the previous document untouched, then retries', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-6-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'busy-repo'))
  await fs.writeFile(path.join(repoDir, 'ROADMAP.md'), '# Roadmap: Busy\n\n## M1: Core\n\n### M1.1: One\n- Done when: Done\n', 'utf8')
  git(repoDir, 'add', 'ROADMAP.md')
  git(repoDir, 'commit', '-q', '-m', 'docs: add roadmap')

  const machine = await bootMachineHost(t)
  const projectId = await machine.host.service.projectForCwd(repoDir)
  assert.equal((await machine.request('GET', `/view?projectId=${projectId}`)).json.project.roadmapSource, 'git')

  // A dirty tracked file makes commitTreeToBase refuse the migration commit.
  await fs.writeFile(path.join(repoDir, 'README.md'), '# dirty\n', 'utf8')
  const busy = await machine.request('POST', `/projects/${projectId}/sync/migrate`, {
    commitToBase: true,
    removeLegacyMarkdown: true,
  })
  assert.equal(busy.status, 409)
  assert.equal(busy.json.code, 'base-busy')
  assert.equal((await machine.request('GET', `/view?projectId=${projectId}`)).json.project.roadmapSource, 'git')
  assert.equal(await machine.host.service.readRoadmapDoc(projectId), null)
  assert.equal(fsSync.existsSync(path.join(repoDir, 'ROADMAP.md')), true)
  assert.equal(fsSync.existsSync(path.join(repoDir, '.roadmap/manifest.json')), false)

  git(repoDir, 'checkout', '--', 'README.md')
  const retried = await machine.request('POST', `/projects/${projectId}/sync/migrate`, {
    commitToBase: true,
    removeLegacyMarkdown: true,
  })
  assert.equal(retried.status, 200)
  assert.equal(retried.json.view.project.roadmapSource, 'db')
  assert.equal(retried.json.view.milestones[0].tasks[0].title, 'One')
})

test('Scenario 7: a hydration write failure does not persist a blank record and retries on the next call', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-7-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'retry-repo'))
  await writeBundleFiles(repoDir, await bundleFiles({ feedbackRows: [FEEDBACK_ROW] }))
  await commitBundle(repoDir)

  const table = memoryTable()
  const feedback = feedbackTable(memoryTable())
  const put = feedback.put
  let failWrites = true
  feedback.put = async row => {
    if (failWrites) {
      failWrites = false
      throw new Error('feedback storage offline')
    }
    return put(row)
  }
  const projectId = (await gitModule.resolveProject(repoDir, {})).projectId
  const service = createRoadmapService({ table, feedbackTable: feedback, config: resolveConfig({}) })

  await assert.rejects(service.projectForCwd(repoDir), /feedback storage offline/)
  assert.equal(table.get(projectId), undefined)
  // The roadmap document was already written when feedback failed; the missing
  // record is what makes the interrupted hydration retryable.
  assert.notEqual(await service.readRoadmapDoc(projectId), null)

  assert.equal(await service.projectForCwd(repoDir), projectId)
  assert.equal(table.get(projectId)?.roadmapSource, 'db')
  assert.equal((await feedback.list(projectId)).length, 1)
  assert.equal((await service.readView(projectId)).title, 'Hydrated Board')
})

test('Scenario 8: pull prunes feedback and QA rows that left the incoming bundle', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-8-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'prune-repo'))
  await writeBundleFiles(repoDir, await bundleFiles({
    feedbackRows: [FEEDBACK_ROW],
    ...qaFixture(),
  }))
  await commitBundle(repoDir)

  const feedback = feedbackTable(memoryTable())
  const qaReports = memoryTable()
  const qaEvidence = memoryTable()
  const service = createRoadmapService({
    table: memoryTable(),
    feedbackTable: feedback,
    qaReports,
    qaEvidence,
    qaBlobs: memoryBlobTable(),
    config: resolveConfig({}),
  })
  const projectId = await service.projectForCwd(repoDir)
  assert.equal((await feedback.list(projectId)).length, 1)
  assert.equal(qaReports.size, 1)
  assert.equal(qaEvidence.size, 1)

  await writeBundleFiles(repoDir, await bundleFiles({ feedbackRows: [], qaReports: [], qaEvidence: [] }))
  git(repoDir, 'add', '-A')
  git(repoDir, 'commit', '-q', '-m', 'chore: drop synced feedback and QA')
  const pulled = await service.projectSyncPull(projectId)
  assert.equal(pulled.sync.status, 'synced')
  assert.deepEqual(await feedback.list(projectId), [])
  assert.equal(qaReports.size, 0)
  assert.equal(qaEvidence.size, 0)
})

test('Scenario 9: first sight hydrates .roadmap/ from the worktree on an unborn base branch', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-9-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'unborn-repo'), { initialFile: null })
  await writeBundleFiles(repoDir, await bundleFiles({ doc: bundleDoc('Unborn Board') }))

  const service = createRoadmapService({ table: memoryTable(), config: resolveConfig({}) })
  const projectId = await service.projectForCwd(repoDir)
  const view = await service.readView(projectId)
  assert.equal(view.project.roadmapSource, 'db')
  assert.equal(view.title, 'Unborn Board')
  assert.equal((await service.projectSyncStatus(projectId)).status, 'synced')
})

test('Scenario 9b: first sight adopts a checked-out default branch named by the manifest', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-9b-')
  const originDir = path.join(root, 'trunk-origin')
  await fs.mkdir(originDir, { recursive: true })
  git(originDir, 'init', '-q', '-b', 'trunk')
  git(originDir, 'config', 'user.name', 'Roadmap Sync Test')
  git(originDir, 'config', 'user.email', 'sync@test.local')
  git(originDir, 'config', 'commit.gpgsign', 'false')
  await fs.writeFile(path.join(originDir, 'README.md'), '# Trunk\n', 'utf8')
  git(originDir, 'add', 'README.md')
  git(originDir, 'commit', '-q', '-m', 'chore: initial commit')
  // The manifest names `trunk`; the host configuration still defaults to `main`.
  await writeBundleFiles(originDir, await bundleFiles({
    doc: bundleDoc('Trunk Board'),
    record: bundleRecord({ baseBranch: 'trunk' }),
  }))
  await commitBundle(originDir)

  const cloneDir = path.join(root, 'trunk-clone')
  git(root, 'clone', '-q', originDir, cloneDir)
  const machine = await bootMachineHost(t)
  const projectId = await machine.host.service.projectForCwd(cloneDir)

  const view = await machine.request('GET', `/view?projectId=${projectId}`)
  assert.equal(view.status, 200)
  assert.equal(view.json.project.roadmapSource, 'db')
  assert.equal(view.json.project.baseBranch, 'trunk', 'hydration adopts the branch the manifest names')
  assert.equal(view.json.title, 'Trunk Board')
  const sync = await machine.request('GET', `/projects/${projectId}/sync`)
  assert.equal(sync.status, 200)
  assert.equal(sync.json.status, 'synced', 'the next status read must not fall back to uninitialized')
})

test('Scenario 10: a files-only push keeps the last sync point, so the board stays ahead and pull is refused', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-10-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'files-only-repo'))
  const machine = await bootMachineHost(t)
  const projectId = await machine.host.service.projectForCwd(repoDir)

  let res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones`, {
    baseVersion: 0,
    title: 'Files Only',
  })
  assert.equal(res.status, 201)
  res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'First task',
    doneWhen: 'Synced',
  })
  assert.equal(res.status, 201)
  const committed = await machine.request('POST', `/projects/${projectId}/sync/push`, { commitToBase: true })
  assert.equal(committed.status, 200)
  assert.match(committed.json.commit, /^[0-9a-f]{40}$/)

  // A board edit followed by a files-only export must stay "ahead": git did not move.
  res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones/M1/tasks`, {
    baseVersion: (await machine.request('GET', `/projects/${projectId}/roadmap`)).json.version,
    title: 'Exported edit',
    doneWhen: 'Not thrown away',
  })
  assert.equal(res.status, 201)
  assert.equal((await machine.request('GET', `/projects/${projectId}/sync`)).json.status, 'ahead')

  const exported = await machine.request('POST', `/projects/${projectId}/sync/push`, { commitToBase: false })
  assert.equal(exported.status, 200)
  assert.equal(exported.json.status, 'ahead', 'the answer reports the real post-write status')
  assert.equal(exported.json.commit, null)
  assert.equal(exported.json.filesWritten > 0, true)
  assert.match(await fs.readFile(path.join(repoDir, '.roadmap/milestones/M1.json'), 'utf8'), /Exported edit/)

  const after = await machine.request('GET', `/projects/${projectId}/sync`)
  assert.equal(after.status, 200)
  assert.equal(after.json.status, 'ahead', 'a files-only export does not advance the recorded sync point')

  const pulled = await machine.request('POST', `/projects/${projectId}/sync/pull`, {})
  assert.equal(pulled.status, 409)
  assert.equal(pulled.json.code, 'sync-diverged')
  assert.equal(pulled.json.status, 'ahead')
})

test('Scenario 11: an oversized unowned .roadmap/README.md is ignored by status and survives a push', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-11-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'owned-paths-repo'))
  const machine = await bootMachineHost(t)
  const projectId = await machine.host.service.projectForCwd(repoDir)

  let res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones`, {
    baseVersion: 0,
    title: 'Owned Paths',
  })
  assert.equal(res.status, 201)
  res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'First task',
  })
  assert.equal(res.status, 201)
  assert.equal((await machine.request('POST', `/projects/${projectId}/sync/push`, {})).status, 200)

  // A repository file the bundle does not own must neither break the status,
  // count toward the byte budget, nor be pruned (even when it exceeds the cap).
  const note = `${'h'.repeat(1024 * 1024 + 1)}\n`
  await fs.writeFile(path.join(repoDir, '.roadmap/README.md'), note, 'utf8')
  git(repoDir, 'add', '.roadmap/README.md')
  git(repoDir, 'commit', '-q', '-m', 'docs: explain the roadmap bundle')
  assert.equal((await machine.request('GET', `/projects/${projectId}/sync`)).json.status, 'synced')

  res = await machine.request('POST', `/projects/${projectId}/roadmap/milestones/M1/tasks`, {
    baseVersion: (await machine.request('GET', `/projects/${projectId}/roadmap`)).json.version,
    title: 'Second task',
  })
  assert.equal(res.status, 201)
  const pushed = await machine.request('POST', `/projects/${projectId}/sync/push`, {})
  assert.equal(pushed.status, 200)
  assert.equal(git(repoDir, 'cat-file', '-s', 'main:.roadmap/README.md'), String(Buffer.byteLength(note)))
  assert.equal((await fs.stat(path.join(repoDir, '.roadmap/README.md'))).size, Buffer.byteLength(note))
  assert.equal((await machine.request('GET', `/projects/${projectId}/sync`)).json.status, 'synced')
})

test('Scenario 12: a bundle over the per-file budget refuses the push before committing, then recovers after pruning', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-12-')
  const repoDir = await initEmptyGitRepo(path.join(root, 'budget-repo'))
  const feedback = feedbackTable(memoryTable())
  const service = createRoadmapService({ table: memoryTable(), feedbackTable: feedback, config: resolveConfig({}) })
  const projectId = await service.projectForCwd(repoDir)

  // Enough feedback rows to serialize state/feedback.json past the 1 MiB per-file cap.
  for (let i = 0; i < 1300; i += 1) {
    await feedback.put({
      id: `fb-${String(i).padStart(4, '0')}`, projectId, milestoneId: 'M1', sourceTaskId: null,
      text: 'x'.repeat(1024), category: null, actor: 'board', createdAt: i, version: 1, status: 'pending',
      resolution: null, conversion: null, retiredTaskIds: [], sessions: [],
    })
  }

  const headBefore = git(repoDir, 'rev-parse', 'HEAD')
  const rejected = await service.projectSyncPush(projectId).catch(error => error)
  assert.equal(rejected.code, 'bundle-invalid')
  assert.equal(rejected.status, 422)
  assert.match(rejected.message, /state\/feedback\.json/)
  assert.match(rejected.message, /1048576/)
  assert.match(rejected.message, /feedback or QA reports/)
  assert.equal(rejected.details.errors[0].file, 'state/feedback.json')
  assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headBefore, 'the refused push creates no commit')
  assert.throws(() => git(repoDir, 'cat-file', '-e', 'main:.roadmap'), 'no partial .roadmap tree was committed')

  // Pruning the oversized state makes the same board pushable and readable again.
  const rows = await feedback.list(projectId)
  for (const row of rows.slice(5)) await feedback.delete(projectId, row.id)
  const pushed = await service.projectSyncPush(projectId)
  assert.match(pushed.commit, /^[0-9a-f]{40}$/)
  assert.equal((await service.projectSyncStatus(projectId)).status, 'synced')
  const pulled = await service.projectSyncPull(projectId)
  assert.equal(pulled.sync.status, 'synced')
})

test('Scenario 13: approving a synced branch without merging answers 409 not-integrable until the local ref exists', async (t) => {
  const root = await makeTempRoot(t, 'rb-sync-e2e-13-')
  const machineADir = await initEmptyGitRepo(path.join(root, 'machine-a'))
  const machineA = await bootMachineHost(t)
  const idA = await machineA.host.service.projectForCwd(machineADir)

  let res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones`, { baseVersion: 0, title: 'Synced Guard' })
  assert.equal(res.status, 201)
  res = await machineA.request('POST', `/projects/${idA}/roadmap/milestones/M1/tasks`, {
    baseVersion: res.json.roadmap.version,
    title: 'Remote review',
    doneWhen: 'Guarded',
  })
  assert.equal(res.status, 201)
  assert.equal((await machineA.request('POST', `/projects/${idA}/sync/push`, {})).status, 200)

  const wt = path.join(root, 'wt-remote-review')
  git(machineADir, 'worktree', 'add', '-q', '-b', 'task/m1-1', wt, 'main')
  await fs.writeFile(path.join(wt, 'remote.txt'), 'reviewed elsewhere\n', 'utf8')
  git(wt, 'add', 'remote.txt')
  git(wt, 'commit', '-q', '-m', 'feat: remote review')
  await machineA.callTool('roadmap_claim', { task_id: 'M1.1' }, { sessionId: 'sess-a', cwd: wt })
  await machineA.callTool('roadmap_submit', { task_id: 'M1.1', summary: 'Ready for a remote approval.' }, { sessionId: 'sess-a', cwd: wt })
  assert.equal((await machineA.request('POST', `/projects/${idA}/sync/push`, {})).status, 200)

  // Machine B clones: the task branch exists only as `origin/task/m1-1`.
  const machineBDir = path.join(root, 'machine-b')
  git(root, 'clone', '-q', machineADir, machineBDir)
  git(machineBDir, 'config', 'user.name', 'Machine B')
  git(machineBDir, 'config', 'user.email', 'b@test.local')
  git(machineBDir, 'config', 'commit.gpgsign', 'false')
  const machineB = await bootMachineHost(t)
  const idB = await machineB.host.service.projectForCwd(machineBDir)
  const taskId = 'M1.1'

  let viewB = (await machineB.request('GET', `/view?projectId=${idB}`)).json
  let taskB = viewB.milestones[0].tasks.find(task => task.id === taskId)
  assert.equal(taskB.status, 'review')
  assert.equal(taskB.target?.synced, true)
  assert.equal(taskB.target?.branch, 'task/m1-1')

  const refused = await machineB.request('POST', `/tasks/${taskId}/approve`, { projectId: idB, merge: false })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.code, 'not-integrable')
  assert.match(refused.json.message, /task\/m1-1/)
  viewB = (await machineB.request('GET', `/view?projectId=${idB}`)).json
  taskB = viewB.milestones[0].tasks.find(task => task.id === taskId)
  assert.equal(taskB.status, 'review', 'the refused approval persisted nothing')

  // Fetching the recorded branch creates the local ref the server guard checks.
  git(machineBDir, 'fetch', '-q', 'origin', 'task/m1-1:task/m1-1')
  const approved = await machineB.request('POST', `/tasks/${taskId}/approve`, { projectId: idB, merge: false })
  assert.equal(approved.status, 200)
  taskB = approved.json.milestones[0].tasks.find(task => task.id === taskId)
  assert.equal(taskB.status, 'done')
})
