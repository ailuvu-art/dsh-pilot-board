/**
 * Pure model of the forge-sync feature (M17.2; src/features/forge-sync/model.mjs):
 * change-request row keys, snapshot and action folding, PR/MR text, the CLI argv
 * and URL extraction from noisy CLI output.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { DEFAULT_REMOTE, remoteNameOf, syncModeOf } from '../../src/core/sync-settings.mjs'
import { changeRequestRowSchema } from '../../src/domain.mjs'

import {
  SUBJECTS, URL_PATHS, applyAction, applySnapshot, changeRequestText, createArgs, crKey, emptyRow, firstUrl, mergeMethodOf, publicRow, refOf,
} from '../../src/features/forge-sync/model.mjs'

const base = { projectId: 'p1', subject: 'task', subjectId: 'M1.2', label: 'M1.2', branch: 'task/m1-2', baseBranch: 'main', sessionId: 's1', now: 100 }

const repository = { forge: 'github', host: 'github.com', owner: 'acme', name: 'widgets' }

/** A sample `ChangeRequestSnapshot` with the fields a provider returns. */
const snapshot = {
  ref: { repository, number: 42 },
  url: 'https://github.com/acme/widgets/pull/42',
  title: 'M1.2: Thing',
  state: 'open',
  draft: false,
  author: 'bot',
  headBranch: 'task/m1-2',
  headSha: 'a'.repeat(40),
  baseBranch: 'main',
  additions: 1,
  deletions: 0,
  mergeability: 'mergeable',
  mergeReady: true,
  mergeMethods: ['squash', 'merge'],
  branchUpdates: [],
  reviewDecision: 'approved',
  reviewers: [],
  checks: [],
  checksRollup: 'success',
  updatedAt: '2026-12-11T00:00:00Z',
  closedAt: null,
}

test('subjects are task and pilot', () => {
  assert.deepEqual(SUBJECTS, ['task', 'pilot'])
})

test('sync mode and remote name read the project record with safe defaults', () => {
  assert.equal(syncModeOf(undefined), 'local')
  assert.equal(syncModeOf({ syncMode: 'weird' }), 'local')
  assert.equal(syncModeOf({ syncMode: 'origin' }), 'origin')
  assert.equal(DEFAULT_REMOTE, 'origin')
  assert.equal(remoteNameOf({}), 'origin')
  assert.equal(remoteNameOf({ remoteName: '  ' }), 'origin')
  assert.equal(remoteNameOf({ remoteName: ' upstream ' }), 'upstream')
})

test('crKey is stable per tuple, distinct across tuples, and storage-safe', () => {
  const key = crKey('p1', 'task', 'M1.2')
  assert.equal(key, crKey('p1', 'task', 'M1.2'))
  assert.match(key, /^cr_[A-Za-z0-9_-]+$/)
  const others = [crKey('p2', 'task', 'M1.2'), crKey('p1', 'pilot', 'M1.2'), crKey('p1', 'task', 'M1.3'), crKey('p1t', 'ask', 'M1.2')]
  assert.equal(new Set([key, ...others]).size, 5)
  assert.deepEqual(JSON.parse(Buffer.from(key.slice(3), 'base64url').toString('utf8')), ['p1', 'task', 'M1.2'])
})

test('emptyRow starts with no change request', () => {
  const row = emptyRow(base)
  assert.deepEqual(row, {
    projectId: 'p1', subject: 'task', subjectId: 'M1.2', label: 'M1.2',
    url: null, forge: null, host: null, owner: null, name: null, number: null,
    branch: 'task/m1-2', baseBranch: 'main', headSha: null,
    state: 'none', draft: false, checksRollup: 'none', reviewDecision: 'none', mergeReady: false,
    sessionId: 's1', lastAction: null, stateError: null,
    refreshedAt: 0, createdAt: 100, updatedAt: 100,
  })
  assert.equal(emptyRow({ ...base, sessionId: undefined }).sessionId, null)
})

test('applySnapshot maps a ChangeRequestSnapshot onto the row', () => {
  const row = applySnapshot({ ...emptyRow(base), stateError: 'old failure' }, snapshot, 200)
  assert.equal(row.url, snapshot.url)
  assert.equal(row.number, 42)
  assert.equal(row.forge, 'github')
  assert.equal(row.host, 'github.com')
  assert.equal(row.owner, 'acme')
  assert.equal(row.name, 'widgets')
  assert.equal(row.state, 'open')
  assert.equal(row.draft, false)
  assert.equal(row.headSha, 'a'.repeat(40))
  assert.equal(row.checksRollup, 'success')
  assert.equal(row.reviewDecision, 'approved')
  assert.equal(row.mergeReady, true)
  assert.equal(row.refreshedAt, 200)
  assert.equal(row.stateError, null)
  assert.equal(row.createdAt, 100, 'creation time is kept')
  assert.equal(row.branch, 'task/m1-2', 'local fields are kept')
  assert.equal('mergeMethods' in row, false, 'only the listed fields are copied')
})

test('applyAction records the action and bounds its reason to 500 chars', () => {
  const ok = applyAction(emptyRow(base), { kind: 'open', outcome: 'ok' }, 300)
  assert.deepEqual(ok.lastAction, { kind: 'open', outcome: 'ok', reason: null, step: null, at: 300 })
  assert.equal(ok.updatedAt, 300)
  const failed = applyAction(emptyRow(base), { kind: 'merge', outcome: 'failed', reason: 'x'.repeat(900), step: 'merge' }, 400)
  assert.equal(failed.lastAction.reason.length, 500)
  assert.equal(failed.lastAction.step, 'merge')
  assert.equal(failed.lastAction.kind, 'merge')
})

test('publicRow is retryable only after a failed action', () => {
  const row = emptyRow(base)
  assert.equal(publicRow(row).retryable, false)
  assert.equal(publicRow(applyAction(row, { kind: 'open', outcome: 'ok' }, 1)).retryable, false)
  const failed = publicRow(applyAction(row, { kind: 'open', outcome: 'failed', reason: 'nope' }, 1))
  assert.equal(failed.retryable, true)
  assert.equal(failed.projectId, 'p1', 'the row fields are kept')
})

test('refOf is null before a number and the provider ref after', () => {
  assert.equal(refOf(emptyRow(base)), null)
  assert.deepEqual(refOf(applySnapshot(emptyRow(base), snapshot, 1)), { repository, number: 42 })
})

test('mergeMethodOf prefers merge, else the first accepted method, else merge', () => {
  assert.equal(mergeMethodOf({ mergeMethods: ['squash', 'merge'] }), 'merge')
  assert.equal(mergeMethodOf({ mergeMethods: ['rebase', 'squash'] }), 'rebase')
  assert.equal(mergeMethodOf({ mergeMethods: [] }), 'merge')
  assert.equal(mergeMethodOf({}), 'merge')
  assert.equal(mergeMethodOf(undefined), 'merge')
})

test('changeRequestText for a task lists description and done-when', () => {
  const { title, body } = changeRequestText({ subject: 'task', label: 'M1.2', title: 'Add widgets', description: 'Build the widget list.', doneWhen: 'Widgets render.' })
  assert.equal(title, 'M1.2: Add widgets')
  assert.match(body, /Build the widget list\./)
  assert.match(body, /Widgets render\./)
  assert.equal(body.trim().split('\n').at(-1), 'Opened from the DSH roadmap board for task M1.2.')
})

test('changeRequestText for a pilot lists the milestone task ids', () => {
  const { title, body } = changeRequestText({ subject: 'pilot', label: 'M3', title: 'Sync', description: 'Milestone goal.', taskIds: ['M3.1', 'M3.2'] })
  assert.equal(title, 'M3: Sync')
  assert.match(body, /Milestone goal\./)
  assert.match(body, /M3\.1/)
  assert.match(body, /M3\.2/)
  assert.equal(body.trim().split('\n').at(-1), 'Opened from the DSH roadmap board for pilot M3.')
})

test('changeRequestText bounds title to 200 and body to 60 000 chars', () => {
  const { title, body } = changeRequestText({ subject: 'task', label: 'M1.1', title: 't'.repeat(500), description: 'd'.repeat(100_000), doneWhen: 'w' })
  assert.equal(title.length, 200)
  assert.ok(body.length <= 60_000)
  assert.equal(body.trim().split('\n').at(-1), 'Opened from the DSH roadmap board for task M1.1.', 'the footer survives truncation')
})

test('createArgs builds gh argv for github', () => {
  assert.deepEqual(createArgs({ forge: 'github', repository, branch: 'task/m1-2', baseBranch: 'main', title: 'T', body: 'B', bodyFile: '/tmp/body.md' }), {
    command: 'gh',
    args: ['pr', 'create', '--repo', 'github.com/acme/widgets', '--head', 'task/m1-2', '--base', 'main', '--title', 'T', '--body-file', '/tmp/body.md'],
  })
})

test('createArgs builds glab argv for gitlab with the body inline', () => {
  const gitlab = { forge: 'gitlab', host: 'gitlab.example.com', owner: 'group/sub', name: 'proj' }
  assert.deepEqual(createArgs({ forge: 'gitlab', repository: gitlab, branch: 'b', baseBranch: 'main', title: 'T', body: 'B', bodyFile: '/tmp/body.md' }), {
    command: 'glab',
    args: ['mr', 'create', '--repo', 'gitlab.example.com/group/sub/proj', '--source-branch', 'b', '--target-branch', 'main', '--title', 'T', '--description', 'B', '--yes'],
  })
})

test('createArgs throws for an unknown forge', () => {
  assert.throws(() => createArgs({ forge: 'bitbucket', repository, branch: 'b', baseBranch: 'main', title: 'T', body: 'B', bodyFile: '/tmp/x' }), /bitbucket/)
})

test('firstUrl picks the PR/MR URL out of noisy CLI output', () => {
  const gh = 'Warning: 2 uncommitted changes\nhttps://github.com/acme/widgets/compare/main...b\nCreating pull request for b into main\nhttps://github.com/acme/widgets/pull/42\n'
  assert.equal(firstUrl(gh, URL_PATHS.github), 'https://github.com/acme/widgets/pull/42')
  assert.equal(firstUrl(gh, 'github'), 'https://github.com/acme/widgets/pull/42', 'a forge name selects its path pattern')
  const glab = 'Creating merge request for b into main in group/proj\n\n!7 Title (b)\n https://gitlab.example.com/group/proj/-/merge_requests/7\n'
  assert.equal(firstUrl(glab, URL_PATHS.gitlab), 'https://gitlab.example.com/group/proj/-/merge_requests/7')
})

test('firstUrl keeps the caller RegExp flags without touching its lastIndex', () => {
  const text = 'https://github.com/acme/widgets/pull/42'
  const global = /\/pull\/\d+/g
  assert.equal(firstUrl(text, global), text)
  assert.equal(firstUrl(text, global), text, 'a second call with the same global RegExp still matches')
  assert.equal(global.lastIndex, 0, 'the caller global RegExp is not moved')

  const sticky = /\/pull\/\d+/y
  assert.equal(firstUrl(text, sticky), null, 'sticky matches only at the start of the path')
  assert.equal(firstUrl('see https://example.test/pull/7 now', sticky), 'https://example.test/pull/7', 'sticky matches a path starting with /pull/')
  assert.equal(firstUrl('https://example.test/pull/7', sticky), 'https://example.test/pull/7', 'repeat sticky call still matches')
  sticky.lastIndex = 3
  firstUrl('https://example.test/pull/7', sticky)
  firstUrl(text, sticky)
  assert.equal(sticky.lastIndex, 3, 'the caller sticky lastIndex is unchanged')
})

test('firstUrl returns null when no matching URL is present', () => {
  assert.equal(firstUrl('error: a pull request already exists', 'github'), null)
  assert.equal(firstUrl('see https://github.com/acme/widgets/pull/42', URL_PATHS.gitlab), null)
  assert.equal(firstUrl('see https://github.com/acme/widgets/pull/42', 'bitbucket'), null)
  assert.equal(firstUrl('', 'github'), null)
  assert.equal(firstUrl(undefined, 'github'), null)
})

/** zod is an optional peer: resolve it locally, else from a DSH checkout (as domain-schema.test.mjs does). */
function resolveZod() {
  const tried = []
  try {
    const zod = createRequire(import.meta.url)('zod')
    return { z: zod.z ?? zod }
  } catch { tried.push('local') }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const roots = [process.env.DSH_CHECKOUT, path.resolve(here, '../../../deepseek-harness'), path.resolve(here, '../../../../deepseek-harness')].filter(Boolean)
  for (const root of roots) {
    for (const anchor of [path.join(root, 'packages/storage/storage-domain/package.json'), path.join(root, 'package.json')]) {
      if (!existsSync(anchor)) continue
      try {
        const zod = createRequire(anchor)('zod')
        return { z: zod.z ?? zod }
      } catch { tried.push(anchor) }
    }
  }
  return { z: null, tried }
}

const { z, tried } = resolveZod()
const skipZod = z ? false : `zod not resolvable (tried ${tried.join(', ')}); set DSH_CHECKOUT`

test('changeRequestRowSchema parses an emptyRow, a refreshed row, and a failed action', { skip: skipZod }, () => {
  const schema = changeRequestRowSchema(z)
  const row = emptyRow(base)
  assert.deepEqual(schema.parse(row), row)
  const full = applyAction(applySnapshot(row, snapshot, 200), { kind: 'merge', outcome: 'failed', reason: 'blocked', step: 'merge' }, 300)
  assert.deepEqual(schema.parse(full), full, 'no stored field is stripped')
  assert.throws(() => schema.parse({ ...row, state: 'draft' }))
  assert.throws(() => schema.parse({ ...row, subject: 'milestone' }))
  assert.throws(() => schema.parse({ ...row, refreshedAt: null }), 'refreshedAt is always an int')
})

test('merge consent tokens change when the sync mode or remote changes', async () => {
  const { integrationToken } = await import('../../src/core/view.mjs')
  const { pilotConfirmationToken } = await import('../../src/features/pilot/model.mjs')
  const record = { projectId: 'p', commonDir: '/repo/.git', baseBranch: 'main', verifyCommand: '', roadmapPath: 'ROADMAP.md' }
  const task = { id: 'M1.1', status: 'review', title: 'CI', target: { branch: 'task/m1-1', worktree: '/wt' } }
  const local = integrationToken(record, task, undefined)
  // An absent setting reads local/origin: the token is unchanged for existing projects.
  assert.equal(integrationToken({ ...record, syncMode: 'local', remoteName: 'origin' }, task, undefined), local)
  assert.notEqual(integrationToken({ ...record, syncMode: 'origin' }, task, undefined), local)
  const origin = integrationToken({ ...record, syncMode: 'origin' }, task, undefined)
  assert.notEqual(integrationToken({ ...record, syncMode: 'origin', remoteName: 'upstream' }, task, undefined), origin)

  const pilot = { id: 'x', phase: 'awaiting_review', branch: 'pilot/m1', worktree: '/wt', reviews: [], decisions: [], qaRuns: [], lastMerge: null }
  const pilotLocal = pilotConfirmationToken(record, pilot)
  assert.notEqual(pilotConfirmationToken({ ...record, syncMode: 'origin' }, pilot), pilotLocal)
  assert.notEqual(pilotConfirmationToken({ ...record, syncMode: 'origin', remoteName: 'upstream' }, pilot),
    pilotConfirmationToken({ ...record, syncMode: 'origin' }, pilot))
})
