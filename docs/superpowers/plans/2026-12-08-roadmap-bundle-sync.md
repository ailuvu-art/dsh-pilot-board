# `.roadmap/` Project Bundle & Cross-Machine Board Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `ROADMAP.md` as the repository storage format with a structured, Git-friendly `.roadmap/` JSON directory (`manifest.json`, `milestones/<M-id>.json`, `state/tasks.json`, `state/feedback.json`, `state/qa-reports.json`) that synchronizes board structure and portable board state between DSH storage domains and the Git repository so any machine cloning or pulling the repo continues seamlessly.

**Architecture:** Keep DSH storage domains (`roadmapSource: 'db'`, `kernel.serialize`, SSE broadcast) as the fast live runtime so the `main` working tree stays clean during concurrent worktree operations. Add a pure bundle codec (`src/core/roadmap-bundle.mjs`), multi-file Git plumbing (`src/core/git-tree.mjs`), and a new `src/features/project-sync/` feature providing `GET /sync`, `POST /sync/push`, `POST /sync/pull`, `POST /sync/migrate`, automatic first-sight clone hydration, and post-merge auto-sync.

**Tech Stack:** Plain Node.js ESM (Node >= 22 / 26 LTS), `node:test` + `node:assert/strict`, Git CLI plumbing (`execFile('git', ...)`), Zod storage-domain schemas (`src/domain.mjs`), React `createElement` (`h(...)`) client fragments built via `npm run build`.

## Global Constraints

- Strict layer rules (`ARCHITECTURE.md` & `tests/unit/architecture.test.mjs`): `src/core/**` imports only `src/core/**`; `src/features/project-sync/**` imports only `src/core/**` and its own folder; composition happens only in `index.mjs`, `src/service.mjs`, `src/domain.mjs`, and `src/features/index.mjs`.
- File size ratchet (`tests/unit/architecture.test.mjs`): every new or modified file must stay `<= 600` lines; `src/core/git.mjs` is capped at `687` lines (do NOT add lines to `src/core/git.mjs` — put tree plumbing in `src/core/git-tree.mjs`); `src/core/service.mjs` is capped at `1213` lines (extract `probeCaller` to `src/core/first-sight.mjs` and lower `LEGACY_CAPS['src/core/service.mjs']`); `client/635-kanban-board.js` is at `599` lines (do NOT add lines to it) and `client/100-copy.js` is at `564` lines (put new UI copy keys in `client/104-copy-project-sync.js`).
- UI copy is English-only inside `COPY` (`client/104-copy-project-sync.js`); run `npm run build` after any `client/*.js` change so `client.js` is never stale.
- Legacy `ROADMAP.md` is never written or exported by the new flow; `importRoadmapMarkdown` is kept strictly for one-way migration of older repositories.
- Work in a dedicated task worktree (`../dsh-roadmap-board-worktrees/<id>`), never directly on `main`.

---

### Task 1: Pure `.roadmap/` Bundle Codec, Free-Markdown `RoadmapDoc`, and View/Domain Schema Support

**Files:**
- Create: `src/core/roadmap-bundle.mjs`
- Modify: `src/core/roadmap-doc.mjs:140-175`, `src/core/roadmap-markdown.mjs:270-310`, `src/features/roadmap-store/service.mjs:23-55`
- Modify: `src/core/view.mjs:94-100`, `src/core/view.mjs:165-185`
- Modify: `src/domain.mjs:89-96`, `src/features/qa-reports/schema.mjs:37-50`, `src/features/qa-reports/errors.mjs`, `src/features/qa-reports/service.mjs:445-456`
- Test: `tests/unit/roadmap-bundle.test.mjs`

**Interfaces:**
- Produces from `src/core/roadmap-bundle.mjs`:
  - `BUNDLE_SCHEMA_VERSION = 1`
  - `SYNCED_SESSION_PREFIX = 'synced:'`
  - `canonicalJson(value) → string` (2-space indented, deterministic object key order, trailing `\n`)
  - `serializeBundle({ doc, record, feedbackRows = [], qaReports = [], qaEvidence = [], getBlobContent }) → Promise<{ files: Map<string, string>, bundleHash: string, manifest: object }>`
  - `parseBundle(filesMap, { projectId, now }) → { doc, settings, events, feedbackRows, qaReports, qaEvidence, qaBlobs, bundleHash }` (throws `RoadmapError('bundle-invalid', message, 422, { errors })` on any schema, missing/extra milestone file, duplicate ID, or dependency-cycle failure)
- Produces from `src/core/roadmap-doc.mjs`:
  - `validateDoc(doc, { taskStates = new Map(), markdownCompat = false })` (skips `forgedLine` / `forgedDoneWhenLine` when `markdownCompat` is `false`, while `verifyDoc` in `src/core/roadmap-markdown.mjs` passes `markdownCompat: true`)

- [ ] **Step 1: Write the failing unit tests in `tests/unit/roadmap-bundle.test.mjs`**

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { canonicalJson, parseBundle, serializeBundle } from '../../src/core/roadmap-bundle.mjs'
import { fold } from '../../src/core/ledger.mjs'
import { validateDoc } from '../../src/core/roadmap-doc.mjs'
import { deriveView, decorateView } from '../../src/core/view.mjs'

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')

test('validateDoc allows arbitrary Markdown headings and bullets when markdownCompat is false', () => {
  const doc = {
    projectId: 'p1',
    version: 1,
    title: 'My Project',
    preamble: 'Intro\n## Free subheading in JSON mode',
    milestones: [{
      id: 'M1',
      title: 'Foundation',
      description: '# Heading inside description\n- Done when: not forged in JSON',
      dropped: null,
      tasks: [{
        id: 'M1.1',
        title: 'Setup',
        description: '### Subheading\n- Depends: free bullet',
        doneWhen: 'Line 1\n- Done when: nested line allowed',
        depends: [],
        feedbackId: null,
      }],
    }],
    importedFrom: null,
    updatedAt: 1000,
  }
  assert.deepEqual(validateDoc(doc, { markdownCompat: false }).errors, [])
  assert.ok(validateDoc(doc, { markdownCompat: true }).errors.length > 0)
})

test('serializeBundle and parseBundle round-trip structure, settings, tasks, feedback, and QA reports deterministically', async () => {
  const blobText = 'PASS 12/12 checks'
  const blobHash = sha256(blobText)
  const doc = {
    projectId: 'proj_a',
    version: 3,
    title: 'Demo Repo',
    preamble: 'Overview\n### Architecture notes',
    milestones: [{
      id: 'M1',
      title: 'Core',
      description: 'Core milestone',
      dropped: null,
      tasks: [
        { id: 'M1.1', title: 'Done merged task', description: 'Desc 1', doneWhen: 'Tests pass', depends: [], feedbackId: null },
        { id: 'M1.2', title: 'Review task', description: 'Desc 2', doneWhen: 'Reviewed', depends: ['M1.1'], feedbackId: null },
        { id: 'M1.3', title: 'Active on Machine A', description: 'Desc 3', doneWhen: 'Finished', depends: ['M1.1'], feedbackId: 'fb_1' },
      ],
    }],
    importedFrom: null,
    updatedAt: 5000,
  }
  const record = {
    projectId: 'proj_a',
    commonDir: '/Users/alice/repo/.git',
    repoName: 'repo',
    baseBranch: 'main',
    roadmapPath: 'ROADMAP.md',
    verifyCommand: 'npm test',
    pilotConfig: { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 15 },
    roadmapSource: 'db',
    updatedAt: 6000,
    events: [
      { seq: 1, taskId: 'M1.1', kind: 'claim', actor: 'agent', sessionId: 'sess-a1', worktree: '/Users/alice/wt/m1-1', branch: 'task/m1-1', at: 1000 },
      { seq: 2, taskId: 'M1.1', kind: 'submit', actor: 'agent', sessionId: 'sess-a1', text: 'Implemented M1.1', at: 2000 },
      { seq: 3, taskId: 'M1.1', kind: 'integrate', actor: 'human', outcome: 'merged', commit: 'a'.repeat(40), text: 'Merged M1.1', at: 3000 },
      { seq: 4, taskId: 'M1.1', kind: 'approve', actor: 'human', at: 3100 },
      { seq: 5, taskId: 'M1.2', kind: 'claim', actor: 'agent', sessionId: 'sess-a2', worktree: '/Users/alice/wt/m1-2', branch: 'task/m1-2', at: 4000 },
      { seq: 6, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 'sess-a2', text: 'Ready for review', at: 4100 },
      { seq: 7, taskId: 'M1.2', kind: 'feedback', actor: 'human', text: 'Add edge-case test', at: 4200 },
      { seq: 8, taskId: 'M1.2', kind: 'submit', actor: 'agent', sessionId: 'sess-a2', text: 'Added edge-case test', at: 4300 },
      { seq: 9, taskId: 'M1.3', kind: 'claim', actor: 'agent', sessionId: 'sess-a3', worktree: '/Users/alice/wt/m1-3', branch: 'task/m1-3', at: 4500 },
      { seq: 10, taskId: 'M1.3', kind: 'block', actor: 'agent', sessionId: 'sess-a3', text: 'Need API key', needsHumanInput: true, at: 4600 },
    ],
  }
  const feedbackRows = [{
    id: 'fb_1', projectId: 'proj_a', milestoneId: 'M1', sourceTaskId: 'M1.1', text: 'Follow up',
    category: 'ux', actor: 'board', createdAt: 3500, version: 2, status: 'linked',
    resolution: { actor: 'board', at: 3600, targetTaskId: 'M1.3' }, conversion: null,
    retiredTaskIds: [], sessions: [{ sessionId: 'local-only', at: 3550 }],
  }]
  const reportId = '550e8400-e29b-41d4-a716-446655440000'
  const textEvId = '660e8400-e29b-41d4-a716-446655440001'
  const imgEvId = '660e8400-e29b-41d4-a716-446655440002'
  const qaReports = [{
    id: reportId, projectId: 'proj_a', taskId: 'M1.1', commit: 'a'.repeat(40), build: '0.2.0', branch: 'task/m1-1',
    summary: 'All green', author: 'sess-qa', at: 2500,
    results: [{
      criterion: 'Tests pass', result: 'pass', note: null,
      evidence: [
        { id: textEvId, title: 'test log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: blobText.length },
        { id: imgEvId, title: 'screen.png', kind: 'image', mediaType: 'image/png', length: 20480 },
      ],
    }],
  }]
  const qaEvidence = [
    { id: textEvId, projectId: 'proj_a', taskId: 'M1.1', reportId, title: 'test log', kind: 'text', mediaType: 'text/plain; charset=utf-8', length: blobText.length, blob: `sha256-${blobHash}`, at: 2500 },
    { id: imgEvId, projectId: 'proj_a', taskId: 'M1.1', reportId, title: 'screen.png', kind: 'image', mediaType: 'image/png', length: 20480, blob: `sha256-${'b'.repeat(64)}`, at: 2500 },
  ]

  const first = await serializeBundle({
    doc, record, feedbackRows, qaReports, qaEvidence,
    getBlobContent: async key => (key === `sha256-${blobHash}` ? blobText : 'PNG_BINARY_BASE64'),
  })
  const second = await serializeBundle({
    doc, record, feedbackRows, qaReports, qaEvidence,
    getBlobContent: async key => (key === `sha256-${blobHash}` ? blobText : 'PNG_BINARY_BASE64'),
  })
  assert.equal(first.bundleHash, second.bundleHash)
  for (const [relPath, content] of first.files) {
    assert.equal(content, second.files.get(relPath))
    assert.equal(content.includes('/Users/alice'), false, `${relPath} must not leak local paths`)
    assert.equal(content.includes('local-only'), false, `${relPath} must not leak feedback sessions`)
  }

  // Hydrate onto Machine B (different projectId)
  const hydrated = parseBundle(first.files, { projectId: 'proj_b', now: 9000 })
  assert.equal(hydrated.bundleHash, first.bundleHash)
  assert.equal(hydrated.doc.projectId, 'proj_b')
  assert.equal(hydrated.settings.verifyCommand, 'npm test')
  assert.deepEqual(hydrated.settings.pilotConfig, { superpowers: true, maxGoalRounds: 15 })
  assert.equal(hydrated.qaBlobs.length, 1)
  assert.equal(hydrated.qaEvidence.find(e => e.id === imgEvId).syncedWithoutBlob, true)

  const recordB = {
    projectId: 'proj_b', commonDir: '/Users/bob/repo/.git', repoName: 'repo',
    baseBranch: hydrated.settings.baseBranch, roadmapPath: 'ROADMAP.md',
    verifyCommand: hydrated.settings.verifyCommand, roadmapSource: 'db',
    events: hydrated.events, updatedAt: 9000,
  }
  const statesB = fold(recordB.events)
  assert.equal(statesB.get('M1.1').status, 'done')
  assert.equal(statesB.get('M1.1').lastSummary, 'Implemented M1.1')
  assert.equal(statesB.get('M1.2').status, 'review')
  assert.equal(statesB.get('M1.2').lastFeedback, 'Add edge-case test')
  // Machine A's blocked/in_progress task is sanitized to unclaimed todo on Machine B
  assert.equal(statesB.get('M1.3').status, 'todo')
  assert.equal(statesB.get('M1.3').claim, null)

  const viewB = decorateView(deriveView({ title: hydrated.doc.title, milestones: hydrated.doc.milestones, errors: [] }, recordB, { states: statesB, roadmapVersion: 1 }), { states: statesB, record: recordB, unmerged: [] })
  const t1 = viewB.milestones[0].tasks[0]
  const t2 = viewB.milestones[0].tasks[1]
  assert.equal(t1.integration?.commit, 'a'.repeat(40))
  assert.deepEqual(t1.chatSessionIds, [])
  assert.equal(t2.target?.branch, 'task/m1-2')
  assert.deepEqual(t2.chatSessionIds, [])
})

test('parseBundle rejects missing milestone files and dependency cycles with 422 bundle-invalid', () => {
  const files = new Map([
    ['manifest.json', canonicalJson({ schemaVersion: 1, title: 'Bad', preamble: '', milestoneOrder: ['M1'], settings: { baseBranch: 'main', verifyCommand: '' }, updatedAt: 0 })],
  ])
  assert.throws(() => parseBundle(files, { projectId: 'p1', now: 1 }), err => err.code === 'bundle-invalid' && err.status === 422)
})
```

- [ ] **Step 2: Run the unit test to verify it fails**

Run: `node --test tests/unit/roadmap-bundle.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `src/core/roadmap-bundle.mjs`.

- [ ] **Step 3: Implement `src/core/roadmap-bundle.mjs` and update `roadmap-doc.mjs`, `roadmap-markdown.mjs`, `roadmap-store/service.mjs`, `view.mjs`, `domain.mjs`, and `qa-reports`**

1. In `src/core/roadmap-doc.mjs`:
   - Add `{ markdownCompat = false }` option to `validateDoc(doc, { taskStates = new Map(), markdownCompat = false } = {})`, passing `markdownCompat` to `checkTitle`, `checkText`, and `checkDoneWhen` so `forgedLine` and `forgedDoneWhenLine` run only when `markdownCompat === true`.
2. In `src/core/roadmap-markdown.mjs`:
   - In `verifyDoc(doc, { taskStates = new Map() } = {})`, call `validateDoc(doc, { taskStates, markdownCompat: true })` so Markdown import/export keeps its full round-trip guard.
3. In `src/features/roadmap-store/service.mjs`:
   - Update `assertValid(doc, taskStates)` to call `validateDoc(doc, { taskStates, markdownCompat: false })` and enforce `Buffer.byteLength(JSON.stringify(doc), 'utf8') <= DOC_BYTES_MAX` (`invalid-roadmap-edit`), freeing DB roadmaps from Markdown heading/bullet restrictions.
4. In `src/core/view.mjs`:
   - Update `chatLinksOf`: filter out synthetic session IDs starting with `'synced:'` (`const real = id => isPlainString(id) && !id.startsWith('synced:')`).
   - Add `bundleSyncedAt: record.bundleSync?.at ?? null` to `project` in `deriveView`.
5. In `src/domain.mjs` (`projectRecordSchema`):
   - Add `bundleSync: z.object({ bundleHash: z.string(), treeSha: z.string().nullable(), baseCommit: z.string().nullable(), at: z.number().int() }).optional()`.
6. In `src/features/qa-reports/schema.mjs`, `errors.mjs`, and `service.mjs`:
   - Add `syncedWithoutBlob: z.literal(true).optional()` to `qaEvidenceSchema(z)`.
   - Add `'qa-evidence-not-synced': 404` in `src/features/qa-reports/errors.mjs`.
   - In `src/features/qa-reports/service.mjs` `evidence()`, before throwing `503 unavailable` when `blobs.get(row.blob)` is missing, check `if (row.syncedWithoutBlob === true) throw fail('qa-evidence-not-synced', \`Evidence "\${row.title}" was not synced across machines.\`)`.
7. Create `src/core/roadmap-bundle.mjs` implementing `canonicalJson`, `bundleHashOf`, `serializeBundle`, `parseBundle`, and `synthesizeHydratedEvents` per Spec §2 and §3.1 (inline text evidence cap `4096` UTF-8 bytes; missing blob uses `sha256` placeholder from metadata or keeps `row.blob` stored in `qa-reports.json` so `qaEvidenceSchema` validates `^sha256-[0-9a-f]{64}$`). Include `blob` field in each serialized QA evidence entry (`blob: evRow?.blob ?? 'sha256-' + '0'.repeat(64)`) so exact content hashes survive across machines!

- [ ] **Step 4: Run unit and domain schema tests to verify they pass**

Run: `node --test tests/unit/roadmap-bundle.test.mjs tests/unit/roadmap-doc.test.mjs tests/unit/roadmap-markdown.test.mjs tests/unit/domain-schema.test.mjs`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/core/roadmap-bundle.mjs src/core/roadmap-doc.mjs src/core/roadmap-markdown.mjs src/core/view.mjs src/domain.mjs src/features/roadmap-store/service.mjs src/features/qa-reports/schema.mjs src/features/qa-reports/errors.mjs src/features/qa-reports/service.mjs tests/unit/roadmap-bundle.test.mjs
git commit -m "feat(core): add .roadmap/ bundle codec and free-Markdown DB doc validation"
```

---

### Task 2: Multi-File `.roadmap/` Git Plumbing (`src/core/git-tree.mjs`)

**Files:**
- Create: `src/core/git-tree.mjs`
- Test: `tests/host/git-tree-commit.test.mjs`

**Interfaces:**
- Produces from `src/core/git-tree.mjs`:
  - `readBaseTree(commonDirOrCwd, baseBranch, prefix = '.roadmap', opts?) → Promise<{ commit: string, treeSha: string, files: Map<string, string> } | null>` (returns `null` when `baseBranch` has no commits or `<prefix>` does not exist in `<baseBranch>`)
  - `readWorktreeTree(root, prefix = '.roadmap') → Promise<Map<string, string> | null>` (reads `<root>/.roadmap/**` from disk when `manifest.json` exists, else `null`)
  - `writeWorktreeTree(root, filesMap, prefix = '.roadmap') → Promise<{ filesWritten: number }>` (atomically writes every `[relPath, text]` under `<root>/<prefix>/` and deletes stale `milestones/*.json` / `state/*.json` not in `filesMap`)
  - `commitTreeToBase(root, { commonDir, baseBranch, prefix = '.roadmap', files, removePaths = [], expected, message }, opts?) → Promise<{ ok: true, commit: string, treeSha: string, noop: boolean, warnings: string[] } | { ok: false, code: 'busy' | 'moved', reason: string }>`

- [ ] **Step 1: Write the failing host Git plumbing tests in `tests/host/git-tree-commit.test.mjs`**

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { baseHead, resolveProject } from '../../src/core/git.mjs'
import { commitTreeToBase, readBaseTree, readWorktreeTree, writeWorktreeTree } from '../../src/core/git-tree.mjs'

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-git-tree-'))
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'README.md'), '# hello\n')
  fs.writeFileSync(path.join(dir, 'ROADMAP.md'), '# Roadmap: Legacy\n')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir })
  return dir
}

test('commitTreeToBase writes .roadmap/ files, prunes removed milestones, short-circuits no-op, and optionally removes ROADMAP.md', async () => {
  const root = makeRepo()
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  assert.equal(await readBaseTree(project.commonDir, 'main'), null)

  const files1 = new Map([
    ['manifest.json', '{"schemaVersion":1}\n'],
    ['milestones/M1.json', '{"id":"M1"}\n'],
    ['milestones/M2.json', '{"id":"M2"}\n'],
  ])
  const res1 = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files1,
    removePaths: ['ROADMAP.md'], expected: head0, message: 'chore(roadmap): init bundle',
  })
  assert.equal(res1.ok, true)
  assert.equal(res1.noop, false)
  assert.equal(fs.existsSync(path.join(root, 'ROADMAP.md')), false)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/milestones/M2.json')), true)

  // Identical second commit is a no-op (no empty commit created)
  const resNoop = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files1,
    expected: res1.commit, message: 'chore(roadmap): noop',
  })
  assert.equal(resNoop.ok, true)
  assert.equal(resNoop.noop, true)
  assert.equal(resNoop.commit, res1.commit)

  // Removing M2.json from files map deletes .roadmap/milestones/M2.json from git tree and checkout
  const files2 = new Map([
    ['manifest.json', '{"schemaVersion":1,"v":2}\n'],
    ['milestones/M1.json', '{"id":"M1"}\n'],
  ])
  const res2 = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main', files: files2,
    expected: res1.commit, message: 'chore(roadmap): drop M2 file',
  })
  assert.equal(res2.ok, true)
  assert.equal(fs.existsSync(path.join(root, '.roadmap/milestones/M2.json')), false)

  const readBack = await readBaseTree(project.commonDir, 'main')
  assert.equal(readBack.commit, res2.commit)
  assert.deepEqual([...readBack.files.keys()].sort(), ['manifest.json', 'milestones/M1.json'])
  assert.equal(readBack.files.get('manifest.json'), '{"schemaVersion":1,"v":2}\n')
})

test('commitTreeToBase refuses dirty working tree with code busy and writeWorktreeTree/readWorktreeTree round-trip on disk', async () => {
  const root = makeRepo()
  const project = await resolveProject(root)
  const head0 = await baseHead(root, 'main')
  fs.writeFileSync(path.join(root, 'README.md'), 'dirty\n')

  const refused = await commitTreeToBase(root, {
    commonDir: project.commonDir, baseBranch: 'main',
    files: new Map([['manifest.json', '{}\n']]), expected: head0, message: 'blocked',
  })
  assert.equal(refused.ok, false)
  assert.equal(refused.code, 'busy')

  await writeWorktreeTree(root, new Map([['manifest.json', '{"disk":true}\n'], ['state/tasks.json', '{"tasks":[]}\n']]))
  const disk = await readWorktreeTree(root)
  assert.equal(disk.get('manifest.json'), '{"disk":true}\n')
})
```

- [ ] **Step 2: Run the host test to verify it fails**

Run: `node --test tests/host/git-tree-commit.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `src/core/git-tree.mjs`.

- [ ] **Step 3: Implement `src/core/git-tree.mjs`**

Create `src/core/git-tree.mjs` importing only `node:*`, `./atomic-write.mjs`, and `{ baseHead, branchHead, checkoutMatches, worktreeStatus } from './git.mjs'` (keeping `src/core/git.mjs` untouched at `687` lines):
- Validate relative paths inside `files` (`relPath` must match `/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/`, no `..`, no leading `/`).
- `readBaseTree(commonDirOrCwd, baseBranch, prefix = '.roadmap', opts = {})`:
  - Call `baseHead(commonDirOrCwd, baseBranch, opts)`; return `null` if `null`.
  - Resolve subtree SHA via `git rev-parse --verify --quiet <commit>:<prefix>^{tree}`; return `null` on non-zero.
  - Run `git ls-tree -r -z <treeSha>` to list relative paths and blob SHAs, read each blob via `git cat-file blob <blobSha>`, and return `{ commit, treeSha, files }`.
- `commitTreeToBase`:
  - Follow `src/core/git-commit.mjs` readiness checks (`worktreeStatus`, `branchHead === expected` — supporting `expected === null` on an unborn branch when `status.branch === baseBranch && status.dirty.length === 0`).
  - Use a temporary `GIT_INDEX_FILE` directory; if `expected !== null`, `read-tree <expected>`, run `git rm -r --cached --ignore-unmatch -- <prefix> ...removePaths`; hash and `update-index --add --cacheinfo 100644,<sha>,<prefix>/<relPath>` for every entry in `files`; `write-tree`.
  - Compare new root tree SHA against `rev-parse <expected>^{tree}`: if equal, return `{ ok: true, commit: expected, treeSha: subTreeSha, noop: true, warnings: [] }`.
  - Otherwise `commit-tree`, `update-ref`, and `read-tree -m -u` (or `checkout -f <baseBranch>` / `read-tree --reset -u <commitSha>` when `expected === null`).
- `writeWorktreeTree` & `readWorktreeTree`: check symlink safety (no symlinks along `<root>/<prefix>`), write files via `atomicWriteFile`, unlink stale `.json` files under `<root>/<prefix>`, and read back when `<root>/<prefix>/manifest.json` exists.

- [ ] **Step 4: Run `git-tree-commit.test.mjs` and `architecture.test.mjs`**

Run: `node --test tests/host/git-tree-commit.test.mjs tests/unit/architecture.test.mjs`
Expected: PASS (0 failures, `src/core/git.mjs` still `<= 687` lines).

- [ ] **Step 5: Commit Task 2**

```bash
git add src/core/git-tree.mjs tests/host/git-tree-commit.test.mjs
git commit -m "feat(core): add multi-file .roadmap/ git tree read and plumbing commit"
```

---

### Task 3: `project-sync` Feature, First-Sight Clone Auto-Hydration, and Post-Merge Auto-Sync

**Files:**
- Modify: `src/core/store.mjs:146-159`, `src/core/store.mjs:258-270`
- Modify: `src/core/first-sight.mjs`, `src/core/service.mjs`, `tests/unit/architecture.test.mjs:169-172`
- Create: `src/features/project-sync/errors.mjs`
- Create: `src/features/project-sync/model.mjs`
- Create: `src/features/project-sync/service.mjs`
- Create: `src/features/project-sync/routes.mjs`
- Create: `src/features/project-sync/tools.mjs`
- Create: `src/features/project-sync/index.mjs`
- Modify: `src/features/index.mjs`
- Modify: `src/features/integration/service.mjs:22-25`, `src/features/integration/service.mjs:110-120`
- Modify: `src/features/pilot/merge.mjs`
- Modify: `index.mjs`
- Test: `tests/host/project-sync.test.mjs`

**Interfaces:**
- Produces on `RoadmapService`:
  - `projectSyncStatus(projectId) → Promise<{ status: 'uninitialized'|'synced'|'ahead'|'behind'|'diverged', localHash: string, gitHash: string|null, baseCommit: string|null, syncedAt: number|null, hasLegacyMarkdown: boolean }>`
  - `projectSyncPush(projectId, { commitToBase?: boolean, force?: boolean, message?: string }) → Promise<{ status: 'synced', commit: string|null, treeSha: string|null, noop: boolean, filesWritten: number, warnings: string[], view: BoardView }>`
  - `projectSyncPull(projectId, { force?: boolean }) → Promise<BoardView & { sync: object }>`
  - `projectSyncMigrate(projectId, { commitToBase?: boolean, removeLegacyMarkdown?: boolean }) → Promise<{ status: 'synced', commit: string|null, removedLegacyMarkdown: boolean, view: BoardView }>`
  - `projectSyncAutoAfterMerge(projectId, label) → Promise<void>` (best-effort auto-sync called after Task Integration or Milestone Pilot merge when `.roadmap/` is initialized)
- HTTP Routes:
  - `GET /projects/:projectId/sync`
  - `POST /projects/:projectId/sync/push`
  - `POST /projects/:projectId/sync/pull`
  - `POST /projects/:projectId/sync/migrate`
- Agent Tool:
  - `roadmap_sync_status` (read-only)

- [ ] **Step 1: Write the failing end-to-end cross-machine host tests in `tests/host/project-sync.test.mjs`**

Cover all 4 core scenarios on real temporary Git repositories via `installHost` / `createRoadmapService`:
1. **Machine A → `git clone` → Machine B continuity:**
   - Machine A initializes DB roadmap (`M1` with `M1.1`, `M1.2` depending on `M1.1`, `M1.3` depending on `M1.1`), sets `verifyCommand: 'true'`, claims/submits/files QA report (1 text evidence + 1 PNG image evidence) on `M1.1`, runs Approve & Merge on `M1.1` after first pushing `.roadmap/` (`projectSyncPush`), and verifies **post-merge auto-sync** automatically created a `.roadmap/` commit recording `M1.1` as `done` with its merge commit SHA!
   - Machine A leaves `M1.2` in `review` (with human feedback history) and `M1.3` in `in_progress`, adds a Milestone Feedback item, and calls `POST /projects/:id/sync/push`.
   - Machine B runs `git clone <machineARepo> <machineBDir>` and boots a completely separate `installHost` with empty memory/domain storage.
   - Calling `projectForCwd(machineBDir)` auto-hydrates `.roadmap/`: `M1.1` is `done` (`mergeable: false`, `integration.commit` preserved, QA report verdict `pass` present, inline text evidence readable, image evidence returns `404 qa-evidence-not-synced`), `M1.2` is `review` with `branch` preserved, `M1.3` is sanitized to claimable `todo` with zero dead `chatSessionIds`, `verifyCommand === 'true'`, feedback item present, and an agent on Machine B immediately claims `M1.3`!
2. **`synced` / `ahead` / `behind` / `diverged` lifecycle:**
   - Machine A edits roadmap + pushes → Machine B runs `git pull` → `GET /projects/:idB/sync` reports `behind` → `POST /projects/:idB/sync/pull` updates Machine B's `BoardView` and SSE stream to `synced`.
   - Concurrent local edit on Machine B + new commit on Machine A reports `diverged`; `push` and `pull` without `force: true` fail with `409 sync-diverged`, and `pull` with `force: true` succeeds.
3. **Legacy `ROADMAP.md` migration (`POST /projects/:id/sync/migrate`):**
   - Repo starting in `'git'` mode with `ROADMAP.md` + existing `done` ledger event migrates in one call (`removeLegacyMarkdown: true`), switching to `'db'`, deleting `ROADMAP.md` on `main`, committing `.roadmap/**`, and preserving the `done` task state!

- [ ] **Step 2: Run the host test to verify it fails**

Run: `node --test tests/host/project-sync.test.mjs`
Expected: FAIL (`project-sync` feature does not exist yet).

- [ ] **Step 3: Implement storage delete helper, `first-sight` extraction + hook, `src/features/project-sync/*`, and `index.mjs` wiring**

1. `src/core/store.mjs`:
   - Add `delete: async (projectId, id) => { await kv.delete(feedbackKey(projectId, id)) }` to `feedbackTable` and `delete: (projectId, id) => domain.call(handle => rows(handle).delete(projectId, id))` to `lazyFeedbackTable`.
2. `src/core/first-sight.mjs` & `src/core/service.mjs`:
   - Move `probeCaller(git, cwd, { gitOptions, logger })` from `src/core/service.mjs` into `src/core/first-sight.mjs` so `src/core/service.mjs` shrinks by ~15 lines; lower `LEGACY_CAPS['src/core/service.mjs']` in `tests/unit/architecture.test.mjs` to the new exact line count.
   - Accept `projectSyncPorts = {}` in `createRoadmapService` options (`src/core/service.mjs`). Inside `projectForCwd`'s first-sight `serialize` block, after creating the initial `ProjectRecord`, if `typeof projectSyncPorts.hydrateFirstSight === 'function'`, await `projectSyncPorts.hydrateFirstSight(record)` (which returns either the hydrated `ProjectRecord` after writing `roadmaps`/`feedback`/`qa` tables, or `null` when no `.roadmap/manifest.json` exists, falling back to saving `record` as before).
3. `src/features/project-sync/`:
   - `errors.mjs`: `export const errors = { 'sync-diverged': 409, 'bundle-invalid': 422, 'bundle-missing': 404 }; export const fail = defineErrors(errors)`.
   - `model.mjs`: pure `classifySyncStatus({ localHash, gitHash, lastSyncedHash })` implementing Spec §3.3 table.
   - `service.mjs`: `extendService(kernel, deps)` reading `deps.feedbackTable`, `deps.qaReports`, `deps.qaEvidence`, `deps.qaBlobs`, and populating `deps.projectSyncPorts.hydrateFirstSight`. All mutations (`projectSyncPush`, `projectSyncPull`, `projectSyncMigrate`) run inside `kernel.serialize(projectId, ...)`, check `kernel.assertNotIntegrating(projectId)`, use `serializeBundle` / `parseBundle` (`src/core/roadmap-bundle.mjs`) and `readBaseTree` / `readWorktreeTree` / `commitTreeToBase` / `writeWorktreeTree` (`src/core/git-tree.mjs`), update `record.bundleSync`, and publish the refreshed `BoardView`.
   - `routes.mjs`: register `GET /projects/:projectId/sync`, `POST /projects/:projectId/sync/push`, `POST /projects/:projectId/sync/pull`, `POST /projects/:projectId/sync/migrate`.
   - `tools.mjs`: register `roadmap_sync_status` tool via `kit.run`.
   - `index.mjs`: export `id = 'project-sync'`, `routes`, `tools`, `extendService`, `errors`.
   - Register `projectSync` in sorted order in `src/features/index.mjs` (between `pilot` and `qaReports`).
4. Post-merge auto-sync hook:
   - Add optional `onMerged?: (projectId: string, label: string) => Promise<void>` option to `createIntegrator` (`src/features/integration/service.mjs`, called right after `approveMerged` / successful `merge`) and `createPilotMerger` (`src/features/pilot/merge.mjs`, called right after `completeTasks`).
   - Wire `projectSyncPorts`, `feedbackTable: store.feedback`, and `onMerged: (projectId, label) => service.projectSyncAutoAfterMerge(projectId, label)` in `index.mjs` (and pass `projectSyncPorts` in `src/service.mjs` like `pilotPorts`).

- [ ] **Step 4: Run host, unit, and architecture tests**

Run: `node --test tests/host/project-sync.test.mjs tests/unit/architecture.test.mjs && npm test`
Expected: PASS (all unit and host tests green, architecture checks green).

- [ ] **Step 5: Commit Task 3**

```bash
git add src/core/store.mjs src/core/first-sight.mjs src/core/service.mjs src/service.mjs src/features/project-sync src/features/index.mjs src/features/integration/service.mjs src/features/pilot/merge.mjs index.mjs tests/unit/architecture.test.mjs tests/host/project-sync.test.mjs
git commit -m "feat(project-sync): add .roadmap/ push, pull, migrate, clone auto-hydrate, and merge auto-sync"
```

---

### Task 4: Client `.roadmap/` Sync UI & Removal of `ROADMAP.md` File Export Controls

**Files:**
- Create: `client/104-copy-project-sync.js`
- Create: `client/675-project-sync.js`
- Modify: `client/670-roadmap-store.js:225-270`, `client/670-roadmap-store.js:315-348`
- Modify: `tests/unit/roadmap-store-client.test.mjs` (update expectations for removed `ROADMAP.md` write/rollback buttons)
- Create: `tests/unit/project-sync-client.test.mjs`

**Interfaces:**
- Consumes HTTP routes from Task 3:
  - `GET /projects/:projectId/sync`
  - `POST /projects/:projectId/sync/push`
  - `POST /projects/:projectId/sync/pull`
  - `POST /projects/:projectId/sync/migrate`
- Produces UI components in `client/675-project-sync.js`:
  - `useProjectSync(projectId, view)` hook (re-fetches `/sync` when `projectId`, `view?.updatedAt`, `view?.project?.roadmapVersion`, or `view?.project?.bundleSyncedAt` changes)
  - `ProjectSyncSection({ store, projectId, view, syncState, reloadSync, t })` rendered inside `RoadmapStorePanel` (replaces the old `Switch back to Git` / `Write ROADMAP.md` card with `.roadmap/` sync badge, **Sync to Project** commit/write actions, **Pull from Project**, **Diverged** resolution confirmation, and **Migrate `ROADMAP.md` → `.roadmap/`** with optional *"Delete legacy `ROADMAP.md`"* checkbox)
  - Toolbar indicator dot/badge on `RoadmapStoreTool` button when `syncState?.status` is `ahead`, `behind`, or `diverged`.

- [ ] **Step 1: Write the failing client unit tests in `tests/unit/project-sync-client.test.mjs`**

Test rendering and interaction against the client bundle factory:
1. Renders `Synced`, `Ahead` (**Sync to Project** calls `POST /projects/:id/sync/push` with `{ commitToBase: true }`), and `Behind` (**Pull from Project** calls `POST /projects/:id/sync/pull` and applies the returned `BoardView`).
2. Renders `Diverged` conflict resolution controls requiring explicit choice (**Overwrite `.roadmap/` from Board** vs **Overwrite Board from `.roadmap/`**, sending `force: true`).
3. On a legacy `'git'`-mode project, renders **Migrate to `.roadmap/`** (with `removeLegacyMarkdown` checkbox) calling `POST /projects/:id/sync/migrate`, and confirms `Write ROADMAP.md` / `Switch back to Git` buttons are absent.

- [ ] **Step 2: Run the client test to verify it fails**

Run: `node --test tests/unit/project-sync-client.test.mjs`
Expected: FAIL (new sync UI and copy keys not present yet).

- [ ] **Step 3: Add `client/104-copy-project-sync.js`, `client/675-project-sync.js`, update `client/670-roadmap-store.js`, and run `npm run build`**

1. Create `client/104-copy-project-sync.js` with `projectSync.*` copy keys and `error.sync-diverged`, `error.bundle-invalid`, `error.bundle-missing`, `error.qa-evidence-not-synced` entries (plain object properties matching `client/105-copy-pilot.js` style).
2. Create `client/675-project-sync.js` (< 250 lines) implementing `useProjectSync` and `ProjectSyncSection`.
3. Update `client/670-roadmap-store.js`: replace `writeFile`, `copyMarkdown`, and `rollback` (`to-git`) in `RoadmapStorePanel` with `h(ProjectSyncSection, { store, projectId, view, t })`, and add `data-sync-status` badge indicator on `RoadmapStoreTool`'s toolbar button without touching `client/635-kanban-board.js`.
4. Update any assertions in `tests/unit/roadmap-store-client.test.mjs` that previously clicked `to-git` / `write` to match the `.roadmap/` sync section.
5. Run `npm run build` to regenerate `client.js`.

- [ ] **Step 4: Run client tests, architecture check, and `npm run check`**

Run: `npm run build && npm run check && node --test tests/unit/project-sync-client.test.mjs tests/unit/roadmap-store-client.test.mjs tests/unit/architecture.test.mjs`
Expected: PASS (0 stale artifacts, all client and architecture assertions green).

- [ ] **Step 5: Commit Task 4**

```bash
git add client/104-copy-project-sync.js client/675-project-sync.js client/670-roadmap-store.js client.js tests/unit/project-sync-client.test.mjs tests/unit/roadmap-store-client.test.mjs
git commit -m "feat(client): add .roadmap/ project sync controls and remove ROADMAP.md file export UI"
```

---

### Task 5: Feature Documentation (`docs/features/project-sync.md`) & Full Verification Gate

**Files:**
- Create: `docs/features/project-sync.md`
- Modify: `docs/features/README.md`, `SPEC.md`, `CONTRACTS.md` (1 link line each per `ARCHITECTURE.md`)

**Interfaces:**
- Documents the exact `.roadmap/` file schemas, sync status rules, HTTP endpoints, `roadmap_sync_status` tool, clone auto-hydration behavior, and legacy `ROADMAP.md` migration contract.

- [ ] **Step 1: Write `docs/features/project-sync.md` and add single-line links in `docs/features/README.md`, `SPEC.md`, and `CONTRACTS.md`**

 Summarize the as-built `.roadmap/` format, sanitization table, API endpoints, error codes, and migration flow in `docs/features/project-sync.md`, and add one link line in `docs/features/README.md`, `SPEC.md`, and `CONTRACTS.md`.

- [ ] **Step 2: Run the full build, check, and test suite**

Run: `npm run build && npm run check && npm test`
Expected: PASS (100% unit + host + architecture tests green, 0 stale build artifacts).

- [ ] **Step 3: Commit Task 5**

```bash
git add docs/features/project-sync.md docs/features/README.md SPEC.md CONTRACTS.md
git commit -m "docs(project-sync): document .roadmap/ bundle format and cross-machine sync contract"
```
