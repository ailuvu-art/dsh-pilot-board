# `.roadmap/` Project Bundle & Cross-Machine Board Sync — Design Spec

Replace `ROADMAP.md` as the repository storage format with a structured, Git-friendly `.roadmap/` JSON directory that synchronizes both roadmap structure and portable board state between DSH storage domains and the Git repository, allowing any machine that clones or pulls the repository to continue the board seamlessly.

Every implementation task follows `AGENTS.md` and `ARCHITECTURE.md`: strict layer boundaries, `< 600` lines per file, `npm run check` + `npm test` green, code review, independent QA, and human review.

---

## 1. Key Decisions

| Topic | Decision |
|---|---|
| Repository format | `.roadmap/` directory at the repository root containing canonical, deterministically formatted JSON files (`manifest.json`, `milestones/<M-id>.json`, `state/tasks.json`, `state/feedback.json`, `state/qa-reports.json`). |
| Legacy `ROADMAP.md` | **No longer written or exported.** `importRoadmapMarkdown` is retained strictly as a one-way legacy importer so older repositories can migrate from `ROADMAP.md` to `.roadmap/` (with an option to delete `ROADMAP.md` in the migration commit). |
| Free Markdown text | Because `.roadmap/` stores descriptions and `doneWhen` as JSON strings rather than ATX Markdown headings/bullets, DB-backed `RoadmapDoc` validation drops Markdown `forgedLine` restrictions while keeping ID, size, dependency-cycle, and active-task guards. |
| Runtime vs Git | Live runtime stays in DSH storage domains (`roadmapSource: 'db'`) with `kernel.serialize` and instant SSE broadcast, keeping the `main` working tree clean during concurrent worktree operations and merges. |
| Sync Scope (Standard Portable State) | Roadmap structure (`RoadmapDoc`), portable project settings (`baseBranch`, `verifyCommand`, `pilotConfig`), task lifecycle state & summaries/feedback/integration commits, Milestone Feedback inbox items, and QA Report verdicts + inline text evidence (`<= 4 KiB`, excluding binary `qa_blobs`). |
| Sync Trigger (Hybrid) | 1) **Auto-sync on Merge:** After a Task Integration or Milestone Pilot merge completes on `baseBranch`, automatically commit the updated `.roadmap/` tree onto `baseBranch` via Git plumbing (non-fatal fallback to `ahead` badge if `main` becomes busy). 2) **1-click Manual Sync:** Toolbar Sync control to Push (commit to `baseBranch` or write files to working tree) or Pull at any time. |
| Clone Continuity | On first sight of a repository (`projectForCwd`) whose `baseBranch` (or working tree on an unborn branch) contains `.roadmap/manifest.json`, automatically hydrate structure, settings, sanitized task ledger events, feedback, and QA reports into local DSH storage. |
| Machine Sanitization | `.roadmap/` never stores machine-local `projectId`, absolute `worktree` paths, or live DSH `sessionId` bindings. On hydration: `done` stays `done`; `review` stays `review` (preserving `branch` and `lastSummary`); `in_progress` and `blocked` transition to unclaimed `todo` while preserving `branch`, `lastSummary`, `lastFeedback`, and `blockerReason` in timeline history so a new session can claim and continue immediately. |

---

## 2. `.roadmap/` Directory Layout & Canonical JSON Schemas

All files under `.roadmap/` use UTF-8 LF, 2-space indentation, lexicographically sorted keys (or fixed schema field order via canonical serializer), and a single trailing `\n`. Serializing an unchanged board state produces byte-identical files and an identical `bundleHash`.

```text
.roadmap/
├── manifest.json
├── milestones/
│   ├── M1.json
│   └── M2.json
└── state/
    ├── tasks.json
    ├── feedback.json
    └── qa-reports.json
```

### 2.1 `.roadmap/manifest.json`

```json
{
  "schemaVersion": 1,
  "title": "dsh-roadmap-board",
  "preamble": "Optional project overview (arbitrary Markdown allowed).",
  "milestoneOrder": ["M1", "M2"],
  "settings": {
    "baseBranch": "main",
    "verifyCommand": "npm run check && npm test",
    "pilotConfig": {
      "superpowers": true,
      "maxGoalRounds": 12
    }
  },
  "updatedAt": 1765190000000
}
```

- `milestoneOrder`: exact ordered list of milestone IDs; every ID must match `.roadmap/milestones/<id>.json`, and no extra `M*.json` file may exist unreferenced (`422 bundle-invalid` on mismatch).
- `settings.pilotConfig`: omits machine-specific transient install queue (`superpowersInstall`), syncing only portable configuration (`superpowers`, `maxGoalRounds`).
- `updatedAt`: deterministic maximum of `doc.updatedAt`, task `updatedAt`s, feedback timestamps, and QA report timestamps (`0` when empty), avoiding wall-clock drift during hash checks.

### 2.2 `.roadmap/milestones/<M-id>.json`

One file per milestone so parallel edits to different milestones merge cleanly in Git:

```json
{
  "schemaVersion": 1,
  "id": "M1",
  "title": "Foundation",
  "description": "Milestone goal text (arbitrary Markdown allowed).",
  "dropped": null,
  "tasks": [
    {
      "id": "M1.1",
      "title": "CI setup",
      "description": "Set up GitHub Actions.\n### Details\n- Lint and unit tests",
      "doneWhen": "Pipeline green on every PR\n100% unit tests pass",
      "depends": [],
      "feedbackId": null
    }
  ]
}
```

- `dropped`: `null` or `{ "date": "YYYY-MM-DD", "reason": "..." }`.
- Bounds match `src/core/roadmap-doc.mjs` (`MILESTONES_MAX = 100`, `TASKS_PER_MILESTONE_MAX = 100`, `TITLE_MAX = 300`, `DESCRIPTION_MAX = 16384`, `DONE_WHEN_MAX = 8192`, `DEPENDS_MAX = 50`).

### 2.3 `.roadmap/state/tasks.json`

Persists every task that has non-default state or history (`status !== 'todo'`, `lastSummary !== null`, `lastFeedback !== null`, `feedbackHistory.length > 0`, `blockerReason !== null`, or `integration !== null`), sorted by milestone/task numeric order (then lexicographically for orphan/removed task IDs):

```json
{
  "schemaVersion": 1,
  "tasks": [
    {
      "taskId": "M1.1",
      "status": "done",
      "branch": "task/m1-1-ci-setup",
      "lastSummary": "Configured CI workflow on Node 26.",
      "lastFeedback": null,
      "feedbackHistory": [],
      "blockerReason": null,
      "needsHumanInput": false,
      "integration": {
        "outcome": "merged",
        "commit": "406db0b9f12a34c8e90123456789abcdef012345",
        "text": "Merged task/m1-1-ci-setup into main",
        "detail": null,
        "at": 1765190000000
      },
      "updatedAt": 1765190000000
    }
  ]
}
```

### 2.4 `.roadmap/state/feedback.json`

Sorted ascending by `id`. Machine-local `sessions` links are stripped on export:

```json
{
  "schemaVersion": 1,
  "items": [
    {
      "id": "fb_a8fd518b-a182-4007-9c2e-74a2e68a7291",
      "milestoneId": "M6",
      "sourceTaskId": "M6.3",
      "category": "ux",
      "text": "Open a session directly when feedback is submitted.",
      "actor": "board",
      "createdAt": 1764500000000,
      "version": 2,
      "status": "linked",
      "resolution": {
        "actor": "board",
        "at": 1764500100000,
        "targetTaskId": "M6.4"
      },
      "conversion": null,
      "retiredTaskIds": []
    }
  ]
}
```

### 2.5 `.roadmap/state/qa-reports.json`

Sorted ascending by `(at, id)`. Preserves every QA report row and criterion verdict (`qaReportSchema` requires `evidence.min(1)` per criterion). Inline UTF-8 text evidence up to `4096` bytes is embedded in `inlineText`; larger text or binary image evidence keeps metadata with `inlineText: null` so `qa_blobs` PNGs never bloat Git:

```json
{
  "schemaVersion": 1,
  "reports": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "taskId": "M1.1",
      "commit": "406db0b9f12a34c8e90123456789abcdef012345",
      "branch": "task/m1-1-ci-setup",
      "build": "0.2.0",
      "summary": "All criteria verified.",
      "author": "session-qa",
      "at": 1765189000000,
      "results": [
        {
          "criterion": "Pipeline green on every PR",
          "result": "pass",
          "note": null,
          "evidence": [
            {
              "id": "660e8400-e29b-41d4-a716-446655440001",
              "title": "npm test output",
              "kind": "text",
              "mediaType": "text/plain; charset=utf-8",
              "length": 128,
              "inlineText": "PASS 42/42 tests"
            }
          ]
        }
      ]
    }
  ]
}
```

---

## 3. Bidirectional Sync & Cross-Machine Hydration

### 3.1 Hydration & Ledger Event Synthesis (`Project → Board`)

To remain 100% compatible with `projectRecordSchema(z)` and `fold(record.events, record.checkpoints)` (`src/core/ledger.mjs`, `src/core/view.mjs`), hydrating `state/tasks.json` into `ProjectRecord` constructs deterministic, compact `LedgerEvent` sequences (`seq = 1..N`, `checkpoints = []`, `sequenceFloor = 0`) using placeholder session prefix `synced:<taskId>` where an agent event requires a holder:

1. **`done` task:**
   - If `branch === null`, `lastSummary === null`, `feedbackHistory.length === 0`, and `integration === null`: one `mark-done` (`actor: 'human'`, `at: updatedAt`).
   - Otherwise: `claim` (`sessionId: 'synced:<taskId>'`, `branch`, `worktree: null`) → for each `fb` in `feedbackHistory`: `submit` (`text: 'Revision'`) + `feedback` (`actor: 'human'`, `text: fb`) → final `submit` (`text: lastSummary ?? 'Completed'`) → optional `integrate` (`actor: 'human'`, `outcome`, `commit`, `text`, `detail`, `at: integration.at`) → `approve` (`actor: 'human'`, `at: updatedAt`).
2. **`review` task:**
   - `claim` (`sessionId: 'synced:<taskId>'`, `branch`, `worktree: null`) → for each `fb` in `feedbackHistory`: `submit` (`text: 'Revision'`) + `feedback` (`actor: 'human'`, `text: fb`) → final `submit` (`text: lastSummary ?? 'Submitted for review'`, `at: updatedAt`) → optional non-merged `integrate` attempt.
   - On Machine B: human `approve`, `release`, and `feedback` (which automatically releases to `todo` while retaining feedback when `synced:<taskId>` is not a live session, per SPEC §7) all work natively.
3. **`in_progress` or `blocked` task (sanitized on hydration when no live local claim exists):**
   - `claim` (`sessionId: 'synced:<taskId>'`, `branch`, `worktree: null`) → for each `fb` in `feedbackHistory`: `submit` (`text: 'Revision'`) + `feedback` (`actor: 'human'`, `text: fb`) → optional `note` preserving `lastSummary` / `blockerReason` → `release` (`actor: 'system'`, `text: 'Synced from repository; previous session is not on this machine.'`, `at: updatedAt`).
   - Resulting folded state on Machine B: `status: 'todo'`, `claim: null`, `target: { branch, worktree: null }`, `collectFeedback` intact — immediately claimable!
4. **Chat links filter (`src/core/view.mjs`):**
   - `chatLinksOf` omits placeholder IDs starting with `synced:` so the Task Chat drawer never renders dead cross-machine session tabs.
5. **QA evidence on Machine B:**
   - Inline text evidence (`inlineText !== null`) writes both `qa_evidence` and its `sha256-<hex>` `qa_blobs` record. Evidence items with `inlineText === null` (binary screenshots or oversized logs) write `qa_report` and `qa_evidence` metadata without a `qa_blobs` payload; reading missing blob content answers `404 qa-evidence-not-synced` with a clear UI message instead of `500`.

### 3.2 Multi-File Git Plumbing Commit (`Board → Project`)

`src/core/git-commit.mjs` adds `commitTreeToBase(root, { commonDir, baseBranch, prefix: '.roadmap', files, removePaths = [], expected, message }, opts)`:

1. Verify main working tree readiness (`worktreeStatus`: exists, on `baseBranch`, no rebase/merge in progress, `dirty.length === 0`) and `branchHead(baseBranch) === expected`; otherwise return `{ ok: false, code: 'busy' | 'moved', reason }`.
2. In a temporary `GIT_INDEX_FILE`:
   - If `expected !== null`: `git read-tree <expected>`, then remove existing `.roadmap` index entries (`git rm -r --cached --ignore-unmatch -- .roadmap` and any explicit `removePaths` such as legacy `ROADMAP.md` during migration) so deleted milestone files do not remain in the tree.
   - For each `[relPath, content]` in `files`: `git hash-object -w --stdin` and `git update-index --add --cacheinfo 100644,<blobSha>,.roadmap/<relPath>`.
   - `git write-tree` → `<treeSha>`.
   - **No-op short-circuit:** If `expected !== null` and `<treeSha>` equals `git rev-parse <expected>^{tree}`, create no commit and return `{ ok: true, commit: expected, treeSha, noop: true, warnings: [] }`.
   - `git commit-tree <treeSha> [-p <expected>] -m <message>` → `git update-ref refs/heads/<baseBranch> <commitSha> <expected || zeroSha>` → update checkout via `git read-tree -m -u` (or `read-tree --reset -u` from unborn branch when working tree is clean).

For working-tree-only export (`commitToBase: false`), write files atomically into `<mainRoot>/.roadmap/` and prune stale `<mainRoot>/.roadmap/milestones/M*.json` files not present in `milestoneOrder`.

### 3.3 Sync State Model (`synced | ahead | behind | diverged | uninitialized`)

`ProjectRecord` gains an optional `bundleSync` field in `src/domain.mjs`:

```js
bundleSync: z.object({
  bundleHash: z.string(),
  treeSha: z.string().nullable(),
  baseCommit: z.string().nullable(),
  at: z.number().int(),
}).optional()
```

Let `localHash` be the `bundleHash` of the current in-DB project state, `gitHash` be the `bundleHash` of `.roadmap/**` on `<baseBranch>` (`null` if `.roadmap/manifest.json` is absent), and `lastSyncedHash = record.bundleSync?.bundleHash ?? null`:

| Condition | `syncStatus` | Allowed 1-click Action |
|---|---|---|
| `gitHash === null` | `uninitialized` | **Sync to Project** (initializes `.roadmap/`; or **Migrate to `.roadmap/`** if legacy `ROADMAP.md` exists) |
| `localHash === gitHash` | `synced` | Up to date (no-op) |
| `lastSyncedHash === gitHash && localHash !== gitHash` | `ahead` | **Sync to Project** (commits local DB changes to `.roadmap/`) |
| `lastSyncedHash === localHash && gitHash !== localHash` | `behind` | **Pull from Project** (hydrates newer `.roadmap/` from `<baseBranch>` into local DB) |
| `gitHash !== null && localHash !== gitHash && lastSyncedHash !== gitHash && lastSyncedHash !== localHash` | `diverged` | **Resolve Divergence** modal requiring explicit `force: true` on either **Overwrite `.roadmap/` from Board** or **Overwrite Board from `.roadmap/`** |

### 3.4 Automatic Triggers

1. **First-sight Clone Auto-Hydrate (`projectForCwd`):**
   - When a repository is opened for the first time (`table.get(projectId) === undefined`):
     - Check `.roadmap/manifest.json` on `baseBranch` (falling back to main working tree when `baseBranch` is unborn).
     - If present and valid: hydrate the full bundle into `roadmaps`, `feedback`, `qa_reports`/`qa_evidence`/`qa_blobs`, and `projects` (`roadmapSource: 'db'`, `bundleSync` set to `{ bundleHash, treeSha, baseCommit, at }`) before returning `projectId`.
     - If absent: fall back to existing `firstSightSource` behavior (legacy `ROADMAP.md` → `'git'`, blank repo → blank `'db'`).
2. **Post-Merge Auto-Sync:**
   - When Task Integration (`src/features/integration/service.mjs`) finishes `approveMerged` (or `merge` on a done task) with `outcome === 'merged'`, or Milestone Pilot (`src/features/pilot/merge.mjs`) finishes `completeTasks`, invoke `onProjectMerged(projectId, label)` callback wired in `index.mjs`.
   - When `.roadmap/` is already initialized (`gitHash !== null` or `record.bundleSync !== undefined`), commit the updated `.roadmap/` bundle to `baseBranch` (`chore(roadmap): sync board state after <label>`). Any `busy`/`moved` failure logs a warning and leaves the board cleanly in `ahead` status without failing the already-completed code merge.

---

## 4. Architecture & Module Boundaries

Strictly adheres to `ARCHITECTURE.md` (`src/core/**` imports only core; `src/features/project-sync/**` imports only core and its own folder; every file `< 600` lines):

| File | Layer | Responsibility |
|---|---|---|
| `src/core/roadmap-bundle.mjs` | Core | Pure canonical JSON serializer/parser, `bundleHashOf`, schema & dependency validation, and `synthesizeHydratedEvents` (`state/tasks.json` ↔ folded ledger). Zero I/O. |
| `src/core/roadmap-doc.mjs` | Core | Remove Markdown-only `forgedLine` rejection from `validateDoc` (keep `forgedLine` checks isolated inside `src/core/roadmap-markdown.mjs` for legacy Markdown operations only). |
| `src/core/git.mjs` & `src/core/git-commit.mjs` | Core | `readBaseTree` (list & read `.roadmap/**` blobs + subtree SHA from `<baseBranch>`), `readWorktreeBundle` (fallback for unborn branches), and `commitTreeToBase`. |
| `src/core/view.mjs` | Core | Filter `synced:*` synthetic session IDs out of `chatLinksOf`; expose `bundleSyncedAt: record.bundleSync?.at ?? null` on `BoardView.project` so SSE clients re-query `GET /projects/:projectId/sync` whenever a sync or board mutation completes. |
| `src/features/project-sync/index.mjs` | Feature | Descriptor (`id = 'project-sync'`, `routes`, `tools`, `extendService`, `errors`), registered in sorted order in `src/features/index.mjs`. |
| `src/features/project-sync/model.mjs` | Feature | Pure sync status classification (`uninitialized`, `synced`, `ahead`, `behind`, `diverged`) and legacy migration planner. |
| `src/features/project-sync/service.mjs` | Feature | `projectSyncStatus`, `projectSyncPush`, `projectSyncPull`, `projectSyncMigrate`, `hydrateOnFirstSight` inside `kernel.serialize(projectId, ...)`. Coordinates sidecar ports (`feedbackPort`, `qaPort`) injected by `index.mjs`. |
| `src/features/project-sync/routes.mjs` | Feature | `GET /projects/:projectId/sync`, `POST /projects/:projectId/sync/push`, `POST /projects/:projectId/sync/pull`, `POST /projects/:projectId/sync/migrate`. |
| `src/features/project-sync/tools.mjs` | Feature | `roadmap_sync_status` read-only agent tool reporting `.roadmap/` sync state. |
| `src/features/project-sync/errors.mjs` | Feature | `defineErrors({ 'sync-diverged': 409, 'bundle-invalid': 422, 'bundle-missing': 404 })` (while `'qa-evidence-not-synced': 404` is added to `src/features/qa-reports/errors.mjs`, which owns the evidence blob read route). |
| `client/675-project-sync.js` & `client/100-copy.js` | Client | Toolbar `.roadmap/` Sync badge & popover (`Sync to Project`, `Pull from Project`, `Migrate ROADMAP.md → .roadmap/`, `Diverged` resolution dialog). Removes `ROADMAP.md` file-write and switch-to-git UI actions from `client/670-roadmap-store.js` while keeping legacy git-mode reading on the server until a project migrates. |
| `docs/features/project-sync.md` | Docs | Feature contract & user/agent workflow documentation. |

---

## 5. HTTP API & Legacy Migration Contract

| Method & Path | Body | Response | Behavior |
|---|---|---|---|
| `GET /projects/:projectId/sync` | — | `{ status, localHash, gitHash, baseCommit, syncedAt, hasLegacyMarkdown }` | Computes live sync status without mutating storage. |
| `POST /projects/:projectId/sync/push` | `{ commitToBase?: boolean, force?: boolean, message?: string }` | `{ status: 'synced', commit, treeSha, filesWritten, view }` | Refuses `diverged` unless `force: true` (`409 sync-diverged`). Commits `.roadmap/**` to `baseBranch` (`commitToBase: true`, default) or writes `<mainRoot>/.roadmap/**` (`commitToBase: false`), updates `record.bundleSync`, publishes view. |
| `POST /projects/:projectId/sync/pull` | `{ force?: boolean }` | `BoardView & { sync }` | Refuses `ahead` / `diverged` unless `force: true` (`409 sync-diverged`); `404 bundle-missing` if no `.roadmap/manifest.json`; `422 bundle-invalid` if invalid. Replaces `RoadmapDoc`, `feedback`, `qa_reports`, and `ProjectRecord` ledger/settings inside `kernel.serialize`, updates `bundleSync`, publishes view. |
| `POST /projects/:projectId/sync/migrate` | `{ commitToBase?: boolean, removeLegacyMarkdown?: boolean }` | `{ status: 'synced', commit, removedLegacyMarkdown, view }` | If `roadmapSource === 'git'`, imports `<baseBranch>:<roadmapPath>` via `importRoadmapMarkdown`, switches `roadmapSource` to `'db'`, combines with all existing local DB task states/feedback/QA/settings, and commits `.roadmap/**` (optionally removing `<roadmapPath>` in the same commit). |

---

## 6. Error Handling & Edge Cases

- **All-or-nothing validation on Pull/Hydrate:** Every file in `.roadmap/` is parsed and cross-checked in memory (schema bounds, `milestoneOrder` completeness, unique task/milestone IDs, acyclic `depends`, valid task state enums) before the first storage `put`. Malformed JSON or broken references fail with `422 bundle-invalid` naming the exact file and field.
- **Ordered multi-domain hydration inside `kernel.serialize`:** Writes execute in order: 1) `roadmaps` (`RoadmapDoc`), 2) `feedback` rows (upsert + prune rows absent from bundle), 3) `qa_reports` + `qa_evidence` + inline `qa_blobs`, 4) `projects` (`ProjectRecord` with `roadmapSource: 'db'`, synthesized `events`, settings, and `bundleSync`). Because `ProjectRecord` (`bundleSync`) commits last, an interrupted hydration remains retryable on the next `pull`.
- **Active integration guard:** `push`, `pull`, and `migrate` call `kernel.assertNotIntegrating(projectId)` (`409 integration-running`) before mutating state or touching Git.
- **Bare repositories:** Auto-hydrate and `pull` from `<baseBranch>` via `readBaseTree` work even in bare repositories (`git ls-tree` / `git cat-file` use `commonDir`); `push` requires a main working tree (`409 no-working-tree`).

---

## 7. Verification & Testing Plan

1. **Unit tests (`tests/unit/roadmap-bundle.test.mjs`):**
   - Canonical JSON byte-for-byte idempotence and `bundleHash` stability.
   - Arbitrary Markdown in `title`, `preamble`, `description`, and `doneWhen` (including `#` headings, `- Done when:` lines, code fences, and HTML comments) round-trips without error.
   - Validation failures (`bundle-invalid`) for missing milestone files, orphan milestone files, duplicate IDs, dependency cycles, and malformed task states.
   - Hydration event synthesis & sanitization for `done` (merged vs `mark-done`), `review`, `in_progress` → `todo`, and `blocked` → `todo`, verifying `deriveView` output (`status`, `lastSummary`, `target.branch`, `integration.commit`, `chatLinksOf` excluding `synced:*`).
2. **Host Git plumbing tests (`tests/host/git-tree-commit.test.mjs`):**
   - `commitTreeToBase` and `readBaseTree` on real temporary Git repositories: initial commit, updating files, pruning deleted milestone files (`M2.json`), idempotent no-op when tree SHA is unchanged, optional removal of legacy `ROADMAP.md`, and `busy`/`moved` refusals when `main` has uncommitted edits.
3. **End-to-End Cross-Machine Host tests (`tests/host/project-sync.test.mjs`):**
   - **Machine A → `git clone` → Machine B continuity:** Machine A creates milestones/tasks, runs claim/submit/QA/feedback/merge (verifying post-merge auto-sync creates `.roadmap/` commit), leaves one task `review` and one task `in_progress`, and runs `sync/push`. Machine B `git clone`s the repo into a separate directory with a brand-new empty DSH storage instance, calls `projectForCwd`, and verifies:
     - All milestones, descriptions, `verifyCommand`, `done` tasks (`100%` progress & merge commits), `review` tasks, feedback items, and QA verdicts match Machine A.
     - Machine A's `in_progress` task is sanitized to claimable `todo` with prior feedback/branch preserved, and an agent on Machine B immediately claims and completes it.
   - **Sync states (`synced`, `ahead`, `behind`, `diverged`):** Verify `git pull` on Machine B transitions to `behind` → `POST /sync/pull` updates live SSE subscribers; concurrent edits on both sides report `diverged` and refuse non-forced push/pull (`409 sync-diverged`).
   - **Legacy `ROADMAP.md` migration:** Migrate a `git`-mode repo with existing ledger history + `ROADMAP.md` into `.roadmap/` (with `removeLegacyMarkdown: true`), verifying zero history loss.
4. **Client & Architecture tests (`tests/unit/project-sync-client.test.mjs`, `tests/unit/architecture.test.mjs`):**
   - Verify toolbar sync states, divergence modal, removal of `ROADMAP.md` export buttons, layer import rules, unique routes/error codes, and `< 600` line caps.
