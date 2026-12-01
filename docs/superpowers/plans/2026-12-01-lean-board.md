# Lean Roadmap Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove superseded `questions` (M2), `revisions`/`artifacts` (M3/M4), legacy `RoadmapBoard` UI, and all `en`/`vi` localization plumbing; unify Kanban with toolbar Settings & Milestone Feedback; surface lazy task-scoped QA evidence (`M5.1`) inside `M8.2` (`Approve & Merge`); and cut idle SSE network polling to zero.

**Architecture:** Delete `src/features/questions/` and `src/features/revisions/` while retaining passive Zod table/field schemas in `src/domain.mjs` so existing on-disk profiles open without migration. Replace `locale/**` and `@deepseek-ai/dsh-client-locale` with an inline English `COPY` dictionary + `t(key, params)` in `client/100-copy.js` and pure `client/*.js` → `client.js` concatenation in `scripts/build.mjs`. Extend `qa-reports` with `taskBranchHead({ projectId, taskId })` on `GET /projects/:projectId/qa-reports?taskId=T`, mount QA loading lazily only when a task drawer or `Approve & Merge` confirmation opens, and move `SettingsForm` (`verifyCommand`) and per-milestone `FeedbackInbox` triggers directly onto `KanbanBoard`'s toolbar.

**Tech Stack:** Node.js ESM (`node:test`, `node:assert/strict`), Cordis host/client plugin APIs, React (`React.createElement` without JSX), Zod (`@deepseek-ai/dsh-storage-domain`).

## Global Constraints

- Follow `AGENTS.md` and `ARCHITECTURE.md`: `src/core/**` never imports `src/features/**`; a feature imports only `src/core/**` and its own folder; `src/features/index.mjs` lists every folder in `src/features/` sorted alphabetically.
- Do **not** delete on-disk records or bump storage domain versions (`DOMAIN_SPEC.version` stays `1`). Passive schemas for legacy `questions`, `revisions`, `decisions`, `artifacts`, and `revision_feedback` stay in `src/domain.mjs`.
- English-only board: `locale/` directory is removed completely, `package.json` drops `./locale/*.json` and `@deepseek-ai/dsh-client-locale` and exports `"./package.json": "./package.json"`, and `face.inject` becomes `['slots', 'sidebarRightTabs', 'layout']`.
- Never edit generated `client.js` directly; edit `client/*.js` and run `npm run build`.
- Every source file stays under `600` lines (legacy caps in `tests/unit/architecture.test.mjs` may only go down, never up).
- Colours use `--dsw-alias-*` theme tokens only; SVG `Glyph` icons only (no emoji glyphs in shipped UI).
- Pushing SSE `BoardView` activity updates onto a mounted `KanbanBoard` must trigger **0** background HTTP requests and **0** `setInterval` network polls.

---

### Task 1: Prune `questions` and `revisions` features from Host while keeping passive storage schemas

**Files:**
- Delete: `src/features/questions/index.mjs`, `src/features/questions/model.mjs`, `src/features/questions/routes.mjs`, `src/features/questions/service.mjs`, `src/features/questions/tools.mjs`
- Delete: `src/features/revisions/index.mjs`, `src/features/revisions/routes.mjs`, `src/features/revisions/service.mjs`, `src/features/revisions/tools.mjs`
- Delete: `tests/unit/questions.test.mjs`, `tests/host/questions.test.mjs`, `tests/host/revisions.test.mjs`, `tests/host/decisions.test.mjs`, `tests/host/revision-review.test.mjs`, `tests/host/revision-artifacts.test.mjs`
- Modify: `src/domain.mjs`, `src/features/index.mjs`, `src/tools.mjs`, `src/core/lifecycle.mjs`, `src/core/store.mjs`, `src/core/service.mjs`, `index.mjs`
- Modify: `src/features/master/read.mjs`, `src/features/master/service.mjs`, `src/features/master/tools.mjs`
- Test: `tests/unit/domain-schema.test.mjs`, `tests/unit/master-read.test.mjs`, `tests/host/master-tools.test.mjs`, `tests/unit/tools.test.mjs`, `tests/host/api.test.mjs`

**Interfaces:**
- Consumes: Existing `RoadmapService` kernel (`src/core/service.mjs`) and `roadmapDomainSpec` (`src/domain.mjs`).
- Produces:
  - `FEATURES` (`src/features/index.mjs`): `[activity, agents, integration, master, milestoneFeedback, qaReports, start]`
  - `statusText(view)` (`src/features/master/read.mjs`): `(view: BoardView) => string` (single parameter; lists `needsHumanInput` tasks under `Waiting for you:`)
  - Passive exported schemas in `src/domain.mjs`: `legacyRevisionSchemas(z)` (used by `roadmapDomainSpec()` and `tests/unit/domain-schema.test.mjs`)

- [ ] **Step 1: Write failing tests for removed tools/routes, lean Master `statusText`, and passive storage schema retention**

Add to `tests/unit/domain-schema.test.mjs`:

```js
import { ledgerEventSchema, projectRecordSchema, agentMappingSchema, agentDelegationSchema, legacyRevisionSchemas } from '../../src/domain.mjs'

test('passive schemas keep legacy questions and revision/artifact tables readable on disk', { skip }, () => {
  const withQuestions = {
    ...record([claim]),
    questions: [{
      id: 'q1', taskId: 'M1.1', sessionId: 's1', text: 'Old question?', at: 1,
      reply: { text: 'Answered', messageId: 'm1', status: 'delivered', reason: null },
      acknowledgment: { text: 'ack', at: 2 },
    }],
  }
  const parsed = projectRecordSchema(z).parse(withQuestions)
  assert.equal(parsed.questions?.length, 1)

  const legacy = legacyRevisionSchemas(z)
  const revId = '11111111-1111-4111-8111-111111111111'
  const artId = '22222222-2222-4222-8222-222222222222'
  const fbId = '33333333-3333-4333-8333-333333333333'
  assert.equal(legacy.revision.parse({ id: revId, projectId: 'p', taskId: 'M1.1', type: 'spec', author: 's1', content: '# Spec', number: 1, at: 1 }).id, revId)
  assert.equal(legacy.decision.parse({ revisionId: revId, projectId: 'p', taskId: 'M1.1', entries: [{ version: 1, decision: 'approve', reason: null, actor: 'human', at: 2 }] }).revisionId, revId)
  assert.equal(legacy.artifact.parse({ id: artId, projectId: 'p', taskId: 'M1.1', revisionId: revId, kind: 'html', title: 'Mock', content: '<p>ok</p>', author: 's1', at: 3 }).id, artId)
  assert.equal(legacy.revisionFeedback.parse({ id: fbId, projectId: 'p', taskId: 'M1.1', revisionId: revId, artifactId: artId, text: 'Looks good', actor: 'human', at: 4 }).id, fbId)
})
```

Update `tests/unit/master-read.test.mjs` (replace the `questions` test at lines 77–96 with `needsHumanInput` clipping):

```js
test('board status lists blocked tasks needing input under Waiting for you, one line each, clipped', () => {
  const long = 'x'.repeat(500)
  const view = {
    milestones: [{
      id: 'M1', title: 'Board', dropped: null, progress: { done: 0, total: 2 },
      tasks: [
        { id: 'M1.1', title: 'Ask', status: 'blocked', claim: { sessionId: 'w1' }, needsHumanInput: true, blockerReason: `Which\nAPI? ${long}` },
        { id: 'M1.2', title: 'Tech', status: 'blocked', claim: { sessionId: 'w2' }, needsHumanInput: false, blockerReason: 'CI down' },
      ],
    }],
  }
  const text = statusText(view)
  assert.match(text, /\nWaiting for you:\n {2}M1\.1 blocked, needs your input: Which API\? x{188}…/)
  assert.doesNotMatch(text, /Waiting for you:[\s\S]*M1\.2/)
  assert.doesNotMatch(text, /x{200}/)
})
```

Add assertions in `tests/unit/tools.test.mjs` and `tests/host/api.test.mjs` verifying removed tools (`roadmap_ask`, `roadmap_acknowledge`, `roadmap_submit_revision`, `roadmap_attach_artifact`) are absent from `createTools(...)` and removed routes (`/questions`, `/projects/:id/revisions`, `/projects/:id/artifacts/:aid`) return `404`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `node --test tests/unit/domain-schema.test.mjs tests/unit/master-read.test.mjs tests/unit/tools.test.mjs`
Expected: FAIL (`legacyRevisionSchemas` not exported; removed tools still present).

- [ ] **Step 3: Delete `questions` & `revisions` feature folders, obsolete tests, and clean composition roots**

Delete the files listed under **Delete** above (`git rm`), then update:

1. `src/domain.mjs`: replace `import { REPLY_STATES } from './features/questions/model.mjs'` with `const LEGACY_REPLY_STATES = /** @type {const} */ (['pending', 'delivered', 'failed', 'unverified'])`; extract and export `legacyRevisionSchemas(z)` returning `{ revision, decision, artifact, revisionFeedback }`, and wire it inside `roadmapDomainSpec()` so `tables` stays byte-identical on disk.
2. `src/features/index.mjs`: remove `questions` and `revisions` imports and array entries.
3. `src/tools.mjs`: remove line 14 (`export { renderArtifact, renderRevision } from './features/revisions/tools.mjs'`).
4. `src/core/lifecycle.mjs`: delete `createQuestionDelivery` (lines 50–99).
5. `src/core/store.mjs`: delete `withQuestion` (lines 393–403) and remove `revisions`, `decisions`, `artifacts`, `revisionFeedback` handles from `fromDomain(...)`'s return object (the domain still opens all tables declared in `src/domain.mjs`).
6. `index.mjs`: remove `revisions`, `decisions`, `artifacts`, `revisionFeedback`, `questionDelivery`, and `masterPorts.questionsOf` from `installHost` and `openTable`.
7. `src/features/master/read.mjs`, `service.mjs`, `tools.mjs`, and `tests/host/master-tools.test.mjs`: drop `waiting` and the `questions` parameter; `statusText(view)` lists `view.milestones.flatMap(m => m.tasks).filter(t => t.needsHumanInput)` under `Waiting for you:`, and update `master_board_status` tool description to `'Master only. Milestones with progress, tasks with status and claimant, tasks waiting for human input, blocked tasks and dropped milestones, from the live board.'`.
8. Clean unused `Revision*` / `Artifact*` / `Question*` typedefs from `src/core/service.mjs`.

- [ ] **Step 4: Run architecture, unit, and host tests**

Run: `npm run check && npm test`
Expected: PASS (0 failures).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "prune questions and revisions features while keeping passive storage schemas"
```

---

### Task 2: Add `taskBranchHead` to `qa-reports` for commit-freshness check in `M8.2`

**Files:**
- Modify: `src/features/qa-reports/service.mjs`, `src/features/qa-reports/routes.mjs`
- Test: `tests/unit/qa-reports.test.mjs`, `tests/host/qa-reports.test.mjs`

**Interfaces:**
- Consumes: `git.resolveCommit(gitDir, rev, options)` (`src/core/git.mjs`), `port.readView(projectId)` and `port.projectGitDir(projectId)` (`src/features/qa-reports/service.mjs`).
- Produces:
  - `service.taskBranchHead({ projectId, taskId }) => Promise<string | null>`: resolves `refs/heads/${task.target.branch}` to a 40-char hex SHA when `task.target.branch` exists and differs from `view.project.baseBranch`, else `null` (also `null` when the task or branch ref does not exist; throws `unknown-project` if `projectId` is unknown).
  - `GET /projects/:projectId/qa-reports?taskId=<id>` returns `200 { reports: QaReportSummary[], branchHead: string | null }`.
  - `GET /projects/:projectId/qa-reports` (without `taskId`) continues returning `200 { reports: QaReportSummary[] }` synchronously with zero Git subprocesses.

- [ ] **Step 1: Write failing unit and host tests for `branchHead`**

Add to `tests/unit/qa-reports.test.mjs`:

```js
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
})
```

Add an assertion in `tests/host/qa-reports.test.mjs` checking `GET /projects/${projectId}/qa-reports?taskId=M1.1` returns `branchHead` equal to the current branch commit SHA (40 hex chars), while `GET /projects/${projectId}/qa-reports` has `'branchHead' in json === false`.

- [ ] **Step 2: Run targeted QA report tests to verify they fail**

Run: `node --test tests/unit/qa-reports.test.mjs tests/host/qa-reports.test.mjs`
Expected: FAIL (`qa.taskBranchHead is not a function` / `branchHead` undefined).

- [ ] **Step 3: Implement `taskBranchHead` in `src/features/qa-reports/service.mjs` and wire `routes.mjs`**

In `src/features/qa-reports/service.mjs`, add inside `api`:

```js
    /**
     * Current commit SHA of a task's own branch, or null when the task has no
     * distinct branch or the branch ref is gone.
     * @param {{ projectId: string, taskId: string }} query @returns {Promise<string|null>}
     */
    async taskBranchHead({ projectId, taskId }) {
      const gitDir = service.projectGitDir(projectId) // unknown-project 404
      if (typeof taskId !== 'string' || taskId === '') return null
      const view = await service.readView(projectId)
      const task = view.milestones?.flatMap(m => m.tasks ?? []).find(item => item.id === taskId) ?? null
      const branch = task?.target?.branch
      if (typeof branch !== 'string' || branch === '' || branch === view.project?.baseBranch) return null
      return git.resolveCommit(gitDir, `refs/heads/${branch}`, gitOptions)
    },
```

Expose `taskBranchHead: qa.taskBranchHead` in `extendService` (`src/features/qa-reports/service.mjs`), and update `src/features/qa-reports/routes.mjs`:

```js
  router.get('/projects/:projectId/qa-reports', async ({ params, url, send }) => {
    const taskId = url.searchParams.get('taskId')
    if (taskId === null || taskId === '') {
      send(200, service.listQaReports({ projectId: params.projectId }))
      return
    }
    const { reports } = service.listQaReports({ projectId: params.projectId, taskId })
    const branchHead = typeof service.taskBranchHead === 'function'
      ? await service.taskBranchHead({ projectId: params.projectId, taskId })
      : null
    send(200, { reports, branchHead })
  })
```

- [ ] **Step 4: Run QA tests and full check**

Run: `npm run check && node --test tests/unit/qa-reports.test.mjs tests/host/qa-reports.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/qa-reports/service.mjs src/features/qa-reports/routes.mjs tests/unit/qa-reports.test.mjs tests/host/qa-reports.test.mjs
git commit -m "qa-reports: include branchHead on task-scoped report queries"
```

---

### Task 3: Remove all localization (`locale/**`, `@deepseek-ai/dsh-client-locale`) and make the board English-only

**Files:**
- Delete: `locale/**` (all 60 files: `locale/en.json`, `locale/vi.json`, `locale/src/en/*.json`, `locale/src/vi/*.json`)
- Modify: `package.json`, `scripts/build.mjs`, `client/000-prelude.js`, `client/100-copy.js`, `client/900-registration.js`, `client/950-render.js`, `client.js` (via `npm run build`)
- Modify: `tests/unit/architecture.test.mjs`, `tests/unit/terms.test.mjs`, `tests/unit/client.test.mjs`, `tests/unit/kanban.test.mjs`, `tests/unit/dropped-client.test.mjs`, `tests/unit/qa-reports-client.test.mjs`, `tests/unit/master-client.test.mjs`

**Interfaces:**
- Produces:
  - `COPY` (`client/100-copy.js`): frozen flat `Record<string, string>` of active English UI strings (excluding `revision.*`, `artifact.*`, `revisionFeedback.*`, and `attention.question` / `attention.reply*` / `attention.saved` / `attention.unsent` / `attention.sending` / `attention.pending` / `attention.delivered` / `attention.failed` / `attention.unverified` / `attention.acknowledgment` / `attention.retry` / `attention.check` keys, and adding new keys for Task 5: `kanban.settings`, `kanban.inboxCount`, `kanban.inboxOpen`, `integrate.qaLoading`, `integrate.qaNone`, `integrate.qaCounts`, `integrate.qaMatchesHead`, `integrate.qaStaleHead`, `integrate.qaRetry`).
  - `t(key, params)` (`client/100-copy.js`): `(key: string, params?: Record<string, unknown>) => string` interpolating `{name}` placeholders from `COPY[key] ?? key`.
  - `face.inject` (`client/900-registration.js`): `['slots', 'sidebarRightTabs', 'layout']`.
  - `face.testHooks()` (`client/950-render.js`): adds `copy: COPY` and `t`.

- [ ] **Step 1: Update `tests/unit/architecture.test.mjs` to enforce English-only copy and absence of `locale/`**

Replace `test('every locale fragment exists in en and vi with the same keys', ...)` in `tests/unit/architecture.test.mjs` with:

```js
test('the board ships English-only inline copy with no locale directory or dsh-client-locale dependency', () => {
  assert.equal(fs.existsSync(path.join(root, 'locale')), false, 'locale/ directory must not exist')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal('./locale/*.json' in (pkg.exports ?? {}), false)
  assert.equal(pkg.exports?.['./package.json'], './package.json')
  assert.equal((pkg.files ?? []).includes('locale/*.json'), false)
  assert.equal((pkg.dsh?.client?.inject ?? []).includes('@deepseek-ai/dsh-client-locale'), false)
})
```

- [ ] **Step 2: Run `architecture.test.mjs` to verify it fails**

Run: `node --test tests/unit/architecture.test.mjs`
Expected: FAIL (`locale/ directory must not exist`).

- [ ] **Step 3: Delete `locale/`, simplify `scripts/build.mjs`, inline English `COPY` + `t` in `client/100-copy.js`, and update registration & tests**

1. `git rm -r locale`
2. Update `package.json`:
   - In `exports`: remove `"./locale/*.json": "./locale/*.json"`, add `"./package.json": "./package.json"`.
   - In `files`: remove `"locale/*.json"`.
   - In `dsh.client.inject`: remove `"@deepseek-ai/dsh-client-locale"`.
3. Replace `scripts/build.mjs` with pure fragment concatenation:

```js
#!/usr/bin/env node
/**
 * Concatenate `client/*.js` in file-name order into `client.js`.
 *
 * `node scripts/build.mjs`          write `client.js`
 * `node scripts/build.mjs --check`  fail when `client.js` is stale
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function buildClient(root = ROOT) {
  const dir = path.join(root, 'client')
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.js')).sort()
  return files.map(file => fs.readFileSync(path.join(dir, file), 'utf8')).join('')
}

export function buildAll(root = ROOT) {
  return new Map([['client.js', buildClient(root)]])
}

export function staleArtifacts(root = ROOT) {
  const stale = []
  for (const [file, content] of buildAll(root)) {
    const target = path.join(root, file)
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
    if (current !== content) stale.push(file)
  }
  return stale
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleArtifacts()
    if (stale.length > 0) {
      console.error(`Generated files are stale: ${stale.join(', ')}.\nRun \`npm run build\` and commit the result.`)
      process.exit(1)
    }
    console.log('Generated files are up to date.')
  } else {
    for (const [file, content] of buildAll()) fs.writeFileSync(path.join(ROOT, file), content)
    console.log('Built client.js.')
  }
}
```

4. In `client/000-prelude.js`: remove `const NS = 'roadmapBoard'` and `const DICT = { en: enDict(), vi: viDict() }`.
5. In `client/100-copy.js`: populate `const COPY = Object.freeze({ ... })` with all active English keys (migrated from the former English copy, dropping unused `revision.*`, `artifact.*`, and `revisionFeedback.*` keys, and adding the Task 5 toolbar/QA keys listed in **Interfaces** above), plus:

```js
    /** Interpolate `{name}` placeholders against the English `COPY` table. */
    function t(key, params) {
      const template = Object.hasOwn(COPY, key) ? COPY[key] : key
      if (!params || typeof params !== 'object') return template
      return template.replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined || params[name] === null ? '' : String(params[name])))
    }
```

6. In `client/900-registration.js`:
   - Set `inject: ['slots', 'sidebarRightTabs', 'layout']`.
   - Remove `ctx.locale` registration and `locale.bind(NS)` (use the module's `t` directly).
   - Remove `locale: NS` from all `ctx.slots.register(...)` calls.
7. In `client/950-render.js`: expose `copy: COPY` and `t` on `testHooks()`, and default `renderSnapshot(view, customT = t, ...)`.
8. Update `tests/unit/terms.test.mjs` (remove `'locale/en.json', 'locale/vi.json'` from file list) and update `tests/unit/{client,kanban,dropped-client,qa-reports-client,master-client}.test.mjs` to read `hooks.copy` / `hooks.t` instead of `locale/{en,vi}.json`, removing `vi`-duplicate test loops.
9. Run `npm run build`.

- [ ] **Step 4: Run build check and full test suite**

Run: `npm run build && npm run check && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "client: remove all localization and use inline English copy"
```

---

### Task 4: Remove client `revisions`, `questions`, legacy `RoadmapBoard` ("Project tools"), and background polling

**Files:**
- Delete: `client/420-revisions-store.js`
- Modify: `client/400-store.js`, `client/500-styles.js`, `client/600-components.js`, `client/610-milestone-feedback-ui.js`, `client/620-kanban.js`, `client/630-task-chat.js`, `client/950-render.js`, `client/100-copy.js`, `client.js` (via `npm run build`)
- Modify: `tests/unit/architecture.test.mjs`, `tests/unit/client.test.mjs`, `tests/unit/kanban.test.mjs`

**Interfaces:**
- Produces:
  - `CompactRoadmap` (`client/610-milestone-feedback-ui.js`): renders `KanbanBoard` directly without `.rb-kb-sidebar-tools` or `RoadmapBoard`; loads `projects` only on mount, project-id change, or explicit `onRefreshProjects` callback (never on `state.view?.updatedAt`).
  - `kanbanModel(view, { query, hidden })` (`client/620-kanban.js`): drops `questions` and `revisions` arguments and card flags; keeps `needsInput`, `blocked`, and `waitingOn`.
  - `KanbanAttention({ model, onOpen, onChat, t })` (`client/620-kanban.js`) and `AttentionContent({ index, t, onChat, inTask })` (`client/600-components.js`): render only `blocked` tasks (no `/questions` store, no 5-second `setInterval`).

- [ ] **Step 1: Write failing tests in `tests/unit/kanban.test.mjs` for single Kanban sidebar and zero SSE polling**

Add to `tests/unit/kanban.test.mjs`:

```js
test('CompactRoadmap renders KanbanBoard directly with no Project tools toggle', () => {
  const { hooks } = loadClient()
  const tree = hooks.compactRoadmap({ sessionId: 's1', openSession: async () => ({ ok: true }), onOpenFull: () => {}, chat: null, t: hooks.t })
  const text = textOf(tree)
  assert.doesNotMatch(text, /Project tools|Back to board/)
})

test('KanbanModel carries only blocker and dependency flags (no questions or revisions flags)', () => {
  const { hooks } = loadClient()
  const model = hooks.kanbanModel(SAMPLE_VIEW)
  for (const card of model.cards.values()) {
    assert.equal('questions' in card.flags, false)
    assert.equal('revisions' in card.flags, false)
  }
})
```

- [ ] **Step 2: Run `kanban.test.mjs` to verify failure**

Run: `node --test tests/unit/kanban.test.mjs`
Expected: FAIL (`hooks.compactRoadmap` not exposed / `questions` and `revisions` still in `card.flags`).

- [ ] **Step 3: Delete `client/420-revisions-store.js` and strip `revisions`, `questions`, and `RoadmapBoard`**

1. `git rm client/420-revisions-store.js`
2. In `client/400-store.js`: delete `emptyAttention`, `canCheckDelivery`, and `createAttention`.
3. In `client/600-components.js`:
   - Delete `DecisionBadge`, `revisionLabel`, `RevisionBody`, `artifactKind`, `artifactsOf`, `ArtifactItemView`, `ArtifactItem`, `RevisionAttachments`, `RevisionRowView`, `RevisionRow`, `lineDiff`, `CompareBox`, `CompareView`, `RevisionSectionView`, `RevisionSection`.
   - Delete `MilestoneRow`, `Counts`, `RemovedTasks`, `ProjectTimeline`, `ATTENTION_REFRESH_MS`, `useAttention`, `AttentionSection`.
   - Simplify `AttentionContent({ index, t, onChat, inTask = false })` to render only `blockers = [...index.values()].filter(task => task.status === 'blocked' && !task.removed)` (returning `null` when `blockers.length === 0`).
   - Remove `handlers?.revisions` / `RevisionSection` from `TaskCard`.
4. In `client/610-milestone-feedback-ui.js`:
   - Delete `Header`, `useRevisions`, and `RoadmapBoard`.
   - Remove `revisions` parameter from `taskHandlers`.
   - Simplify `CompactRoadmap` to render `h('div', { className: 'rb-kb-sidebar', 'data-roadmap-board': '' }, h(KanbanBoard, { key: store?.key, store, projects, onSelectProject: setPicked, onRefreshProjects: refreshProjects, sessionStore, sessionId, openSession, onOpenFull, compact: true, chat, t }))`, where `refreshProjects` runs inside `useEffect(..., [state.projectId])` (not `state.view?.updatedAt`).
5. In `client/620-kanban.js`:
   - Remove `questionOpen`, `questions`, and `revisions` from `kanbanModel`, `KanbanCard`, `KanbanAttention`, and `KanbanDrawer`.
   - `KanbanAttention({ model, onOpen, onChat, t })` lists `[...model.cards.values()].filter(card => card.task.status === 'blocked')`.
6. In `client/630-task-chat.js`: remove `useAttention` and `useRevisions` calls and props from `KanbanBoard`, and update `KanbanPanel`'s `loadProjects` `useEffect` dependency from `[state.projectId, state.view?.updatedAt]` to `[state.projectId]`.
7. In `client/500-styles.js`: remove `.rb-kb-flag-question`, `.rb-kb-flag-revision`, `.rb-kb-sidebar-tools`, and unused revision diff styles.
8. In `client/100-copy.js`: remove orphaned `attention.question*`, `milestones.collapse/expand`, `removed.*`, and `kanban.projectTools/backToBoard` keys.
9. In `client/950-render.js`: update `renderSnapshot` to render `KanbanBoard` on the seeded store, expose `compactRoadmap: CompactRoadmap`, and remove `attention`, `revisions*`, `artifactItem`, `compareView`, `lineDiff`, `projectTimeline`, `board`, and `boardComponent` test hooks.
10. Update `tests/unit/client.test.mjs` and `tests/unit/kanban.test.mjs` (removing obsolete revision/attention/legacy-board unit tests), lower `LEGACY_CAPS` in `tests/unit/architecture.test.mjs` for `client/600-components.js`, `client/610-milestone-feedback-ui.js`, and `client/630-task-chat.js`, and run `npm run build`.

- [ ] **Step 4: Run build, check, and tests**

Run: `npm run build && npm run check && npm test`
Expected: PASS, with lowered `LEGACY_CAPS` enforced in `tests/unit/architecture.test.mjs`.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "client: retire revisions, questions, and legacy vertical board UI"
```

---

### Task 5: Unify toolbar (`Settings` + `FeedbackInbox`) and lazy-load `M5.1` QA banner inside `M8.2` (`Approve & Merge`)

**Files:**
- Modify: `client/300-helpers.js`, `client/500-styles.js`, `client/600-components.js`, `client/620-kanban.js`, `client/630-task-chat.js`, `client/650-qa-reports.js`, `client/950-render.js`, `client/100-copy.js`, `client.js` (via `npm run build`)
- Test: `tests/unit/qa-reports-client.test.mjs`, `tests/unit/kanban.test.mjs`

**Interfaces:**
- Consumes: `GET /projects/:projectId/qa-reports?taskId=<id>` returning `{ reports, branchHead }` (from Task 2), `SettingsForm` (`client/600-components.js`), `FeedbackInbox` & `loadFeedbackCounts` (`client/610-milestone-feedback-ui.js` / `client/410-milestone-feedback-store.js`).
- Produces:
  - `createTaskQaStore(projectId, taskId, onChange, timeoutMs)` (`client/650-qa-reports.js`): fetches `/projects/${projectId}/qa-reports?taskId=${taskId}`, publishing `{ projectId, taskId, list, branchHead, loaded, loading, loadError, evidence }`.
  - `useTaskQaReports(projectId, taskId, refreshKey)` (`client/650-qa-reports.js`): mounts only when `projectId` and `taskId` are non-empty; refreshes only when `[projectId, taskId, refreshKey]` changes (`refreshKey = "${task.status}:${task.lastSummary ?? ''}"`), **never** on SSE `activity` updates.
  - `QaMergeBanner({ qa, t })` (`client/650-qa-reports.js`): rendered inside `IntegrationConfirmation` (`client/600-components.js`, shared by `ReviewBox`, `MergeBox`, and `TaskChatPane`), showing:
    - loading state (`integrate.qaLoading`),
    - inline error + Retry (`integrate.qaRetry`) on load error,
    - `integrate.qaNone` when `loaded && list.length === 0`,
    - latest report `QaBadge` (`Passed` / `Failed` / `Incomplete`), pass/total count, short tested SHA (+ optional build), and either `integrate.qaMatchesHead` (`branchHead === latest.commit`) or warning `integrate.qaStaleHead` (`branchHead !== null && branchHead !== latest.commit`).
  - Toolbar `Settings` button (`Glyph` `'settings'`) on `KanbanBoard` toggling a popover containing `SettingsForm` (`verifyCommand`, `baseBranch`, `roadmapPath`), plus per-milestone `Inbox` button inside the `Filter` popover opening a milestone `FeedbackInbox` drawer when clicked.

- [ ] **Step 1: Write failing tests for lazy task-scoped QA store, `QaMergeBanner` stale/fresh states, and Kanban toolbar Settings & Inbox**

Add to `tests/unit/qa-reports-client.test.mjs`:

```js
test('createTaskQaStore queries taskId and records branchHead, and QaMergeBanner flags stale vs matching HEAD', async () => {
  const calls = []
  const { hooks } = loadClient({
    fetch: async (url, init) => {
      calls.push([String(url), init?.method ?? 'GET'])
      return jsonResponse(200, {
        reports: [ SAMPLE_PASS_REPORT ],
        branchHead: 'c'.repeat(40), // differs from SAMPLE_PASS_REPORT.commit ('b'.repeat(40))
      })
    },
  })
  let latest = null
  const store = hooks.taskQaStore('p1', 'M1.1', state => { latest = state })
  await store.refresh()
  assert.deepEqual(calls, [['/api/roadmap-board/projects/p1/qa-reports?taskId=M1.1', 'GET']])
  assert.equal(latest.branchHead, 'c'.repeat(40))

  const staleBanner = textOf(hooks.qaMergeBanner({ qa: { state: latest, controls: store }, t: hooks.t }))
  assert.match(staleBanner, /Passed/)
  assert.match(staleBanner, /bbbbbbb/)
  assert.match(staleBanner, /ccccccc/)

  const matching = { ...latest, branchHead: SAMPLE_PASS_REPORT.commit }
  const freshBanner = textOf(hooks.qaMergeBanner({ qa: { state: matching, controls: store }, t: hooks.t }))
  assert.match(freshBanner, /matches branch HEAD/i)
  store.dispose()
})
```

Add to `tests/unit/kanban.test.mjs`:
- A test asserting that pushing 3 consecutive SSE `BoardView` frames with changing `activity` onto a mounted `KanbanBoard` (with no drawer or confirmation open) fires **0** `/qa-reports` requests.
- A test asserting the `KanbanBoard` toolbar renders the `Settings` button (`aria-label="Roadmap settings"`) and the `Filter` popover includes per-milestone `Inbox` triggers.

- [ ] **Step 2: Run targeted client tests to verify they fail**

Run: `node --test tests/unit/qa-reports-client.test.mjs tests/unit/kanban.test.mjs`
Expected: FAIL (`hooks.taskQaStore` / `hooks.qaMergeBanner` undefined; `/qa-reports` still called on `BoardView`).

- [ ] **Step 3: Implement `createTaskQaStore`, `QaMergeBanner` in `IntegrationConfirmation`, and Kanban toolbar `Settings` + `FeedbackInbox`**

1. In `client/300-helpers.js`: add a `'settings'` outline gear SVG path to `GLYPHS` if not already present.
2. In `client/650-qa-reports.js`:
   - Add `emptyTaskQaReports(projectId = null, taskId = null)` with `{ projectId, taskId, list: [], branchHead: null, loaded: false, loading: false, loadError: null, evidence: new Map() }`.
   - Implement `createTaskQaStore(projectId, taskId, onChange, timeoutMs = 10_000)` calling `/projects/${encodeURIComponent(projectId)}/qa-reports?taskId=${encodeURIComponent(taskId)}` and storing `branchHead: typeof payload.branchHead === 'string' ? payload.branchHead : null`.
   - Implement `useTaskQaReports(projectId, taskId, refreshKey)` so when `projectId === null || taskId === null` it makes **zero** network requests; when active, it refreshes only on `[projectId, taskId, refreshKey]`.
   - Implement `QaMergeBanner({ qa, t })` rendering loading, loadError + retry button, `qaNone` notice, or the latest report's `QaBadge`, pass/total summary (`passCount/totalCount`), `shortSha(latest.commit)`, optional `latest.build`, and fresh vs stale `branchHead` caption.
3. In `client/600-components.js`:
   - Accept optional `qa` prop on `IntegrationConfirmation`, `ReviewBox`, `MergeBox`, and `TaskCard`, rendering `qa ? h(QaMergeBanner, { qa, t }) : null` at the top of `IntegrationConfirmation`.
4. In `client/630-task-chat.js` & `client/620-kanban.js`:
   - Remove eager `useQaReports(viewProject, view)` from `KanbanBoard`.
   - Compute `activeQaTask = selected?.task ?? (chatTask?.status === 'review' ? chatTask : null)` and `qaRefreshKey = activeQaTask ? "${activeQaTask.status}:${activeQaTask.lastSummary ?? ''}" : ''`, calling `const taskQa = useTaskQaReports(viewProject, activeQaTask?.id ?? null, qaRefreshKey)` and passing `qa` into `KanbanDrawer` (`handlers.qaReports`) and `TaskChatPane` (for its header `IntegrationConfirmation`).
   - Add `settingsOpen` state + toolbar `Settings` button (`Glyph` `'settings'`) opening a popover with `SettingsForm` (`saveSettings(store, projectId, patch)`).
   - Add `milestoneInboxId` state + per-milestone `Inbox` button inside the `Filter` popover (reading `FEEDBACK_COUNTS.get(projectId)` and calling `loadFeedbackCounts(projectId)` only when `filterOpen` becomes `true` or after feedback changes). Clicking a milestone's `Inbox` button closes the popover and opens a lightweight `FeedbackInbox` drawer for that milestone on `KanbanBoard`.
5. Expose `taskQaStore: createTaskQaStore` and `qaMergeBanner: QaMergeBanner` in `client/950-render.js`, add styling rules for `.rb-qa-banner` and `.rb-kb-settings-pop` in `client/500-styles.js`, and run `npm run build`.

- [ ] **Step 4: Run build, check, and full test suite**

Run: `npm run build && npm run check && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "kanban: add toolbar settings/inbox and lazy QA banner in M8.2 confirmation"
```

---

### Task 6: Update `ROADMAP.md` (`M2` dropped, `M5.2` merged into `M8.2`), sync docs, and run full verification

**Files:**
- Modify: `ROADMAP.md`, `AGENTS.md`, `ARCHITECTURE.md`, `SPEC.md`, `CONTRACTS.md`, `README.md`, `docs/features/README.md`, `docs/features/qa-reports.md`, `docs/features/master.md`
- Test: `tests/unit/parser.test.mjs`, `tests/unit/dropped-parser.test.mjs`, `tests/unit/architecture.test.mjs`

**Interfaces:**
- Produces: Updated `ROADMAP.md` where `M2` is marked `roadmap-dropped` and `M5` has only `M5.1` (`100% (1/1) done`), and synchronized documentation matching the English-only, lean architecture.

- [ ] **Step 1: Update `ROADMAP.md` and documentation files**

1. In `ROADMAP.md`:
   - Under `## M2: Run tasks on the board`, insert:
     `<!-- roadmap-dropped: 2026-12-01 | Superseded by embedded task chat and Needs your input -->`
   - Under `## M5: Verify QA and accept work with evidence`, remove `### M5.2: Request a fix, review a retest, and accept work` and its two bullet lines (lines 71–73), and update `M5.1`'s `- Depends: M3.3` if needed? **Keep `- Depends: M3.3`** because `M3.3` is `[done]` in the ledger (`M5.1` is already `[done]`).
2. Update `AGENTS.md` and `ARCHITECTURE.md`:
   - Replace `locale/src/{en,vi}/<id>.json` instructions with `client/100-copy.js` (English-only copy) and `npm run build` generating `client.js`.
   - Remove the tech-debt note about `questions` / `withQuestion` from `ARCHITECTURE.md`.
3. Update `SPEC.md`, `CONTRACTS.md`, `README.md`, `docs/features/README.md`, `docs/features/qa-reports.md`, and `docs/features/master.md` so they document `branchHead` on `GET /projects/:projectId/qa-reports?taskId=<id>`, English-only `client.js`, and no longer advertise removed `/questions*` or `/projects/:id/revisions*` routes/tools.

- [ ] **Step 2: Run full build, syntax check, and unit + host test suite**

Run: `npm run build && npm run check && npm test`
Expected: PASS across all unit and host test files, with `0` stale artifacts and `0` architecture violations.

- [ ] **Step 3: Parse `ROADMAP.md` via node one-liner to verify zero roadmap errors and expected progress**

Run:
```bash
node -e "import('./src/core/parser.mjs').then(async m => { const fs = await import('node:fs'); const r = m.parseRoadmap(fs.readFileSync('ROADMAP.md', 'utf8')); console.log('errors:', r.errors); console.log('dropped:', r.milestones.filter(x => x.dropped).map(x => x.id)); console.log('M5 tasks:', r.milestones.find(x => x.id === 'M5').tasks.map(t => t.id)); })"
```
Expected: `errors: []`, `dropped: [ 'M2', 'M3', 'M4' ]`, `M5 tasks: [ 'M5.1' ]`.

- [ ] **Step 4: Commit**

```bash
git add ROADMAP.md AGENTS.md ARCHITECTURE.md SPEC.md CONTRACTS.md README.md docs/features/README.md docs/features/qa-reports.md docs/features/master.md
git commit -m "docs: drop M2 and M5.2 on roadmap and sync docs with lean English-only board"
```
