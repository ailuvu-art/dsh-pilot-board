# project-sync — `.roadmap/` bundle sync across machines and one-way legacy migration

Design: `docs/superpowers/specs/2026-12-08-roadmap-bundle-sync-design.md` · Code: `src/core/roadmap-bundle.mjs`, `src/core/git-tree.mjs`, `src/features/project-sync/` · UI: `client/675-project-sync.js` · Copy: `projectSync.*` and `error.*` keys in `client/104-copy-project-sync.js` (English only)

`.roadmap/` replaces `ROADMAP.md` as the repository format for a synced project. The repository holds the roadmap structure and the portable part of the board (task lifecycle, feedback, QA verdicts, portable settings); the live board keeps running from DSH storage (`roadmapSource: 'db'`), so normal board work never dirties `main`. Any machine that clones the repository hydrates its board from `.roadmap/` on first sight, and later changes move in either direction through an explicit push or pull. A project that has not migrated yet keeps reading `ROADMAP.md` in `git` mode until the one-way migration.

## Behaviour

### Repository format

`.roadmap/` is a directory of deterministic JSON files:

```text
.roadmap/
├── manifest.json
├── milestones/<M-id>.json        one file per milestone
└── state/
    ├── tasks.json                portable task lifecycle
    ├── feedback.json             milestone feedback inbox
    └── qa-reports.json           reports, criterion verdicts, inline evidence
```

Every file is canonical UTF-8 LF JSON: two-space indentation, object keys sorted lexicographically, one trailing newline (`canonicalJson` in `src/core/roadmap-bundle.mjs`). The same board state therefore produces byte-identical files, and `bundleHash` hashes the sorted `[relative path, content]` pairs (CRLF normalized to LF) independently of Git's tree object id. `treeSha` is the separate Git subtree SHA.

| File | Shape |
|---|---|
| `manifest.json` | `{ schemaVersion: 1, title: string\|null, preamble: string, milestoneOrder: string[], settings: { baseBranch: string, verifyCommand: string, pilotConfig: { superpowers: boolean, maxGoalRounds: number } }, updatedAt: number }` |
| `milestones/<M>.json` | `{ schemaVersion: 1, id: "M<n>", title, description, dropped: null \| { date: "YYYY-MM-DD", reason }, tasks: Task[] }` |
| `state/tasks.json` | `{ schemaVersion: 1, tasks: TaskState[] }` |
| `state/feedback.json` | `{ schemaVersion: 1, items: FeedbackItem[] }` |
| `state/qa-reports.json` | `{ schemaVersion: 1, reports: QaReport[] }` |

```text
Task       = { id, title, description, doneWhen: string|null, depends: string[], feedbackId: string|null }
TaskState  = { taskId, status: 'todo'|'in_progress'|'blocked'|'review'|'done', branch: string|null,
               lastSummary: string|null, lastFeedback: string|null, feedbackHistory: string[],
               blockerReason: string|null, needsHumanInput: boolean,
               integration: null | { outcome: 'merged'|'conflict'|'check-failed'|'blocked',
                                      commit: string|null, text: string, detail: string|null, at: number },
               updatedAt: number }
FeedbackItem = { id, milestoneId, sourceTaskId: string|null, category: null|'bug'|'addition'|'change',
                 text, actor, createdAt, version, status: 'pending'|'linked'|'closed',
                 resolution: null | { actor, at, targetTaskId?, reason? },
                 conversion: null | { destinationMilestoneId, title, criteria, taskId, baseCommit, actor, createdAt },
                 retiredTaskIds: string[] }
QaReport   = { id, taskId, commit, branch: string|null, build: string|null, summary: string|null,
               author, at, results: [{ criterion, result: 'pass'|'fail'|'not-checked', note: string|null,
               evidence: [{ id, title, kind: 'text'|'image', mediaType, length,
                            blob: "sha256-<64 hex>", inlineText: string|null }] }] }
```

- `state/tasks.json` holds only tasks with non-default state or history, sorted by numeric milestone/task id. `doneWhen` and descriptions are free Markdown strings: headings, `- Done when:` lines, and HTML comments inside them are content, not structure (`validateDoc` runs with `markdownCompat: false`).
- `state/feedback.json` is sorted by `id`; machine-local `sessions` links are stripped on export and never travel.
- `state/qa-reports.json` is sorted by `(at, id)`. Text evidence up to `4096` bytes is embedded as `inlineText` and also materializes a `qa_blobs` record on hydration; larger text evidence and images keep metadata only (`inlineText: null`, `blob` possibly the zero blob).
- `manifest.updatedAt` is the deterministic maximum of the document, task, feedback, and QA timestamps (`0` when empty), not wall-clock time.
- The bundle owns exactly `manifest.json`, `milestones/M<n>.json` (for example `milestones/M1.json`), `state/tasks.json`, `state/feedback.json`, and `state/qa-reports.json`. Push and its worktree export prune only those paths when they leave the bundle; any other file under `.roadmap/` (a hand-written `README.md`, an editor backup, a typo'd `milestones/M1x.json`) is preserved and ignored by the bundle hash, status, hydration, and byte budget. Those paths are also the only ones the status read hashes.
- Validation is all-or-nothing before the first storage write: `schemaVersion` must be `1`, every `milestoneOrder` id needs its file, an unreferenced milestone file or unknown root file is rejected, ids and `depends` must be valid and acyclic, and the document must stay inside `DOC_BYTES_MAX` (1 MiB). A validation failure is `422 bundle-invalid` with `details.errors` naming the file/field; a committed symlink at an owned bundle path is refused with the same code. An invalid bundle never partially hydrates.
- The byte budget is enforced on both sides with one implementation (`assertBundleBudget` in `src/core/roadmap-bundle.mjs`): one bundle file may carry at most 1 MiB and the whole bundle at most 4 MiB. `serializeBundle` refuses a board that would write an oversized file (usually `state/feedback.json` or `state/qa-reports.json`) **before any commit**, with a `422 bundle-invalid` message naming the file, its size, the limit, and the rows to prune. The Git and worktree readers apply the same budget—after ignoring unowned files and before loading blobs—so an invalid bundle is never loaded or partially hydrated, and a refused push leaves the base branch untouched.

### Runtime stays in DSH storage

A synced project reads its board from the `RoadmapDoc` in `dsh_roadmap_board_roadmaps_v1` (`roadmapSource: 'db'`), not from `.roadmap/` on disk. Writes use the kernel's per-project serialization and publish over SSE, so:

- the `main` working tree stays clean during concurrent worktree operations and merges;
- there is no 5 s Git poll for the roadmap (the watcher is disabled on hydration, pull, and migrate);
- every sync action ends with `kernel.refresh(projectId, { force: true })`, so every open tab converges.

`BoardView.project.bundleSyncedAt` is `record.bundleSync.at ?? null` (`src/core/view.mjs`). The client re-reads `GET /projects/:projectId/sync` whenever the project, `updatedAt`, `roadmapVersion`, or `bundleSyncedAt` changes, and de-duplicates concurrent identical reads.

### Sync status

`GET /projects/:projectId/sync` compares two content hashes. `localHash` serializes the current local board; `gitHash` hashes `.roadmap/` on `baseBranch` (or the working tree when `baseHead` is null, as on an unborn or missing base branch), and is `null` when there is no `.roadmap/manifest.json`. Two values are remembered on the project: `bundleHash` (the repository bundle hash that was last synced) and `localBundleHash` (the local serialization at that moment, which can differ after sanitization).

Let `syncedGitHash = record.bundleSync?.bundleHash ?? null` and `syncedLocalHash = record.bundleSync?.localBundleHash ?? syncedGitHash`. `classifySyncStatus` (`src/features/project-sync/model.mjs`) applies these rows in order:

| Status | Applies when | What the board offers |
|---|---|---|
| `uninitialized` | `gitHash === null` — the base branch has no `.roadmap/manifest.json` | **Sync to Project** (creates and commits the bundle), or **Migrate `ROADMAP.md` to `.roadmap/`** when a legacy file exists |
| `synced` | `localHash === gitHash`; or `syncedGitHash === gitHash` and `localHash === syncedLocalHash` | Nothing to do. The second form is the sanitized clone: its only local difference is that foreign `in_progress`/`blocked` tasks became `todo`, so it is in sync with the bundle it hydrated |
| `ahead` | `syncedGitHash === gitHash` and `localHash !== syncedLocalHash` — Git is unchanged since the last sync and the board moved | **Sync to Project** commits the local board |
| `behind` | `syncedLocalHash === localHash` and `gitHash !== syncedGitHash` — the board is unchanged since the last sync and `.roadmap/` on the base branch moved. A files-only push never advances the recorded point, so the export itself cannot produce this row | **Pull from Project** hydrates the repository bundle |
| `diverged` | anything else, including a project with no `bundleSync` record whose two hashes differ — both sides moved, or there is no common recorded point | Explicit **Overwrite `.roadmap/` from Board** or **Overwrite Board from `.roadmap/`** |

A `bundleSync` without `localBundleHash` (a record written before that field existed) falls back to `syncedGitHash` for the local side, so it cannot be mistaken for the sanitized-clone case: with one side unchanged it classifies as `ahead` or `behind`, and with both moved as `diverged`.

`hasLegacyMarkdown` is reported separately: it is true when `record.roadmapPath` is readable on the base branch (or in the main working tree on an unborn branch). A `git`-mode project also gets a status computed from its stored document (or the blank fallback), which is what the card's badge describes; the status hint follows it only in db mode, because a legacy project's hint always explains migration. Whether the card offers **Migrate** instead of the sync actions is decided by `roadmapSource !== 'db'` and `hasLegacyMarkdown`.

### Push (`POST /projects/:projectId/sync/push`)

`projectSyncPush` runs inside `kernel.serialize`, asserts no integration is running, and requires `roadmapSource: 'db'` — a legacy project answers `422 roadmap-invalid` ("run migrate first"). It requires a main working tree (`409 no-working-tree`).

1. It serializes the local board and reads the base tree, then classifies the status.
2. **Sanitized-clone no-op.** When the status is `synced` but `localHash !== gitHash` and `localHash === bundleSync.localBundleHash`, the only local difference is sanitization. Pushing would erase the owning machine's live claims, so it writes nothing: `{ status: 'synced', commit: null, treeSha: bundleSync.treeSha, noop: true, filesWritten: 0, warnings: [], view }`.
3. Without `force`, a `diverged` or `behind` status is refused with `409 sync-diverged` and `details.status`.
4. With `commitToBase !== false` (the default), it calls `commitTreeToBase` with `expected: <base head read in the slot>` and the message from `message` (trimmed) or `chore(roadmap): sync .roadmap/ project bundle`. The helper builds a clean tree in a scratch index, prunes `.roadmap/` entries absent from the bundle, commits with a compare-and-swap on `refs/heads/<baseBranch>`, and fast-forwards the main checkout. An unchanged tree creates no commit (`noop: true`, `commit` is the current base head).
5. With `commitToBase: false`, it atomically writes `<mainRoot>/.roadmap/**` and prunes stale **bundle-owned** files (`manifest.json`, `milestones/M<n>.json`, `state/tasks.json`, `state/feedback.json`, `state/qa-reports.json`), leaving every other file under `.roadmap/` untouched, without committing. `commit` is `null`, `treeSha` is `null`, and `filesWritten` is the number written.
6. On the commit path it stores `bundleSync = { bundleHash: localHash, localBundleHash: localHash, treeSha, baseCommit: commit, at }`, then refreshes and publishes. In origin mode (M17.1) it also pushes the base branch after the local commit and records `originPush` in the same record write; a rejected or offline push keeps the commit and adds its reason to `warnings`. The files-only path leaves `bundleSync` unchanged: it did not sync with git, so the recorded pair still describes the last real sync and `GET /sync` keeps reporting the status it had before the export (an unsynced edit stays `ahead`, not `behind`).

The answer is `{ status, commit, treeSha, noop, filesWritten, warnings, push, view }`. A commit (or the sanitized-clone no-op) answers `status: 'synced'`; a files-only push answers the real post-write status, normally `'ahead'` when the board had unsynced edits, matching the next `GET /sync`. A commit-path `filesWritten` is the bundle's file count; a files-only push reports the count actually written. `push` is the recorded `originPush` in origin mode and `null` otherwise (also `null` for a files-only export). `warnings` comes from the commit helper (for example, the commit succeeded but updating the main checkout failed) and from a failed origin push (with its Git reason); the client renders every warning as a notice line under the success message.

### Pull (`POST /projects/:projectId/sync/pull`)

`projectSyncPull` runs inside `kernel.serialize` and asserts no integration is running. It needs no working tree; reading works in a bare repository.

1. It serializes the local board and reads the base tree. No `manifest.json` on the base branch is `404 bundle-missing` (this happens before the status check, so pulling an uninitialized project is `bundle-missing`, not a no-op).
2. Without `force`, `ahead` and `diverged` are refused with `409 sync-diverged` and `details.status`.
3. It parses and cross-validates the whole incoming bundle in memory first (`parseBundle`), so a malformed bundle is `422 bundle-invalid` and changes nothing.
4. It hydrates in this order: `roadmaps` document, `feedback` rows (upsert, plus prune rows the bundle no longer has), QA blobs, `qa_evidence` (prune rows that left the bundle), `qa_reports` (prune rows that left the bundle), then the `ProjectRecord` last. A write failure before the record leaves the previous record in place; retry the same hydration with `force: true`, because a half-written pull classifies as `diverged` and an unforced pull refuses it.
5. The record gets `roadmapSource: 'db'`, the bundle's portable settings (`baseBranch`, `verifyCommand` — removed when empty, `pilotConfig.superpowers` and `maxGoalRounds`, while local `superpowersInstall` is kept), synthesized `events`, cleared `checkpoints` and `sequenceFloor: 0`, `configVersion + 1`, and `bundleSync = { bundleHash: parsed.bundleHash, localBundleHash: postHydrationLocalHash, treeSha, baseCommit, at }`. The Git watcher is disabled.
6. The answer is the refreshed `BoardView` plus `sync: { status: 'synced', localHash, gitHash: parsed.bundleHash, baseCommit, syncedAt, hasLegacyMarkdown }`.

### Migrate (`POST /projects/:projectId/sync/migrate`)

Migration is one-way: it reads the legacy file, writes `.roadmap/`, and switches the project to the stored roadmap. It runs inside `kernel.serialize`, asserts no integration is running, and requires a main working tree (`409 no-working-tree`).

- In `git` mode it reads `<baseBranch>:<roadmapPath>` (falling back to the main working tree on an unborn branch), imports it once with `importRoadmapMarkdown`, and keeps every existing local ledger, feedback, and QA row. A missing legacy file is `503 roadmap-missing`.
- In `db` mode it normally imports nothing: it renders the current stored document and writes/commits it, which also makes the route a "publish the board bundle" action subject to the same commit safety. Only when no document exists yet and a legacy file is readable does it import that file; when neither exists it starts a blank document.
- With `commitToBase !== false` (the default), it commits the bundle with `chore(roadmap): initialize .roadmap/ project bundle`, or `chore(roadmap): migrate <path> to .roadmap/` when it also removes the legacy file. `removeLegacyMarkdown: true` adds `record.roadmapPath` to the commit's `removePaths`, so the deletion is part of the same commit. With `commitToBase: false`, it writes the working tree and, with `removeLegacyMarkdown: true`, unlinks the legacy file there; `removedLegacyMarkdown` says whether a file was removed.
- Write order is repository first, then document, then record: a `409 base-busy` on the commit path leaves the project in its previous mode with its previous document and no `.roadmap/` commit, so the same request can be retried after clearing the obstruction (host Scenario 6). An import that fails validation answers `422 roadmap-invalid` before any write.
- The answer is `{ status: 'synced', commit, removedLegacyMarkdown, warnings, push, view }`; a non-empty `warnings` (a commit that could not update the main checkout, or a failed origin push) renders as a notice line, like a push. In origin mode the committed bundle is pushed to the configured remote after the local commit; a failure keeps the migration commit and records `originPush` for Retry.

### First-sight clone auto-hydration

`projectForCwd` (`src/core/service.mjs`) hydrates only when the project has no stored record. Inside the first-sight write slot it probes `.roadmap/manifest.json` on `baseBranch`. When `baseHead` is null the working tree reflects the checked-out branch, so that bundle is adopted only if `manifest.settings.baseBranch` names the same branch; the record then takes that branch as its `baseBranch`. A clone whose default branch differs from the host configuration therefore hydrates its own branch instead of remaining on a branch with no commits. If no bundle is found, the usual first-sight source rule applies (`ROADMAP.md` on the relevant branch → `git`, otherwise a blank `db` board; see [onboarding.md](onboarding.md)). If one is found:

- the entire bundle is parsed and validated in memory first;
- `applyHydratedBundle` writes the document, feedback, QA blobs, evidence, and reports in the order above, then returns the record that `projectForCwd` writes last, with `roadmapSource: 'db'`, the bundle settings, synthesized events, `checkpoints: []`, `sequenceFloor: 0`, and `bundleSync`;
- the Git watcher is disabled and the board is published.

A malformed bundle rejects `projectForCwd` with `422 bundle-invalid` and stores no project; every retry fails until the repository bundle is fixed (host Scenario 5). A different probe failure (an unreadable repository, for example) logs a warning and falls back instead of failing first sight. A storage failure during hydration propagates, the project record is not written, and the next `projectForCwd` retries; a document already written by the interrupted attempt is replaced at the next version (host Scenario 7).

The first sight does not bump `configVersion`; it creates a new record.

### Hydration and sanitization rules

Hydration never copies machine-local state: no `projectId` in the files, no absolute `worktree` paths, no live `sessionId` bindings, no feedback `sessions` links, and no `pilotConfig.superpowersInstall`. `synthesizeHydratedEvents` rebuilds a compact ledger (`seq = 1..N`, no checkpoints) using the placeholder session prefix `synced:<taskId>` wherever an agent event needs a holder, and marks those claims with `synced: true`. `chatLinksOf` filters that prefix and `TaskView.claim` is `null` for such a claim, so a cloned board shows no dead task-chat tabs or a claimant it cannot open. The branch survives on `TaskView.target` with `synced: true`. For such a target the client shows a hint with the `git fetch`/`git branch` commands until a local integration attempt reports `conflict` or `check-failed`; only then does it offer **Approve without merging**. The server enforces the same rule: approving a synced branch without merging answers `409 not-integrable` while the local ref is absent.

| Repository state | Synthesized events (folded result on the new machine) |
|---|---|
| `done` with no branch/summary/feedback/integration | one `mark-done` by a human → stays `done`, no claim |
| `done` with history | `claim` → feedback revisions (`submit` + `feedback`) → final `submit` with `lastSummary` when present (no text otherwise, so the summary stays `null`) → the recorded `integrate` when present (outcome, commit, text, detail, at) → `approve` → stays `done`, keeps the branch and merge commit |
| `review` | `claim` (marked `synced`) → feedback revisions → final `submit` with `lastSummary` when present (no text otherwise) → optional non-merged `integrate` → an optional note when `updatedAt` is newer than the integration → stays `review`, keeps the branch and summary; the synthetic claim is hidden from chat links and from `claim`, and `target.synced` marks the branch as remote |
| `todo` (released on the source machine, with or without history) | `claim` (keeping the branch) → feedback revisions → `submit` followed by the recorded `integrate` only when `lastSummary !== null` or `integration !== null` → human `release` at `updatedAt` → stays claimable `todo`. A task released with no summary, feedback, or integration is just `claim` + `release`, so no synthetic system-release warning is invented |
| `in_progress` or `blocked` | `claim` (with the branch) → feedback revisions → `note` carrying `Blocked: <reason>` (and `lastSummary` when there is no feedback history) → system `release` with "Synced from repository; previous session is not on this machine." → an unclaimed `todo`, with the branch, summary, feedback, and blocker reason still in the timeline and immediately claimable |

So `done` stays `done`, `review` stays `review`, and an active claim does not follow the repository to another machine. The sanitization is also why a freshly hydrated clone can differ from the repository bundle: the local hash covers `todo` where the bundle had `in_progress`. `bundleSync.localBundleHash` records that post-hydration hash and keeps the status `synced`; pushing from such a clone is the no-op in the push section, so the owning machine's live claim is not erased.

QA evidence follows the same portability split. Inline text (`≤ 4096` bytes) travels in `state/qa-reports.json` and is materialized into `qa_blobs`; binary images and larger text travel as metadata only, with `syncedWithoutBlob: true` on `qa_evidence`. Reading such evidence answers `404 qa-evidence-not-synced` instead of failing with a missing blob. If a later pull brings a metadata row whose blob content already exists locally, the flag is dropped and the evidence becomes readable. `qa_blobs` is content-addressed (`sha256-<digest>`) and shared across projects, so hydration reuses an identical blob instead of storing a second copy; blobs are intentionally never pruned, because a project deleting a report must not break evidence that another project still references.

### Post-merge auto-sync

After a successful task integration merge (`src/features/integration/service.mjs`) or milestone-pilot merge (`src/features/pilot/merge.mjs`), the composition root calls `projectSyncAutoAfterMerge(projectId, label)`.

- Only an initialized project is touched: it must exist, be on `roadmapSource: 'db'`, and have either `record.bundleSync` or a readable `.roadmap/` tree. Other projects are ignored.
- A project with no main working tree is skipped. A `synced` project needs nothing. `diverged` and `behind` are skipped with a warning: auto-sync never resolves a divergence and never pulls.
- Otherwise it commits the current board bundle to `baseBranch` with `chore(roadmap): sync board state after <label>` (`label` is trimmed, whitespace-collapsed, and bounded to 200 characters; `merge` when absent), then records `bundleSync` and refreshes the view.
- The whole routine is wrapped in try/catch and the merge callers guard the hook too. Any failure (busy base, moved branch, storage error) is logged and leaves the change unsynced (normally `ahead`); the code merge is never failed or rolled back.

### At-most-two-click flows

The sync card lives in **Roadmap settings** (`client/670-roadmap-store.js` renders `ProjectSyncSection`), and the toolbar button carries `data-sync-status` plus a warning dot only for `ahead`, `behind`, and `diverged`. The status is re-read automatically as the board changes.

| Goal | Clicks | What is sent |
|---|---|---|
| Sync to Project | 1 | `POST /sync/push` with `{ commitToBase: true }` (the commit box is checked by default) |
| Write files only | 1 | `POST /sync/push` with `{ commitToBase: false }` |
| Pull from Project | 2 | **Pull** opens a confirmation, then `POST /sync/pull` |
| Migrate a legacy file | 1 | `POST /sync/migrate` with `{ commitToBase: true, removeLegacyMarkdown: true }` (both boxes checked by default) |
| Overwrite `.roadmap/` from Board (diverged) | 2 | choice, then `POST /sync/push` with `{ commitToBase: true, force: true }`; the commit toggle is not shown while diverged, and the confirm path always commits |
| Overwrite Board from `.roadmap/` (diverged) | 2 | choice, then `POST /sync/pull` with `{ force: true }` |

A refused push or pull with `409 sync-diverged` makes the client adopt the status carried in `details.status`, refetch `/sync`, and render the overwrite controls immediately instead of leaving a stale badge. Each flow applies the returned `BoardView` (`push` and `migrate` nest it under `view`; `pull` returns it at the top level) so the board updates without a reload.

## HTTP routes

All paths are relative to the board API base path (`/api/roadmap-board`) and use the board's normal owner authentication. Bodies are JSON objects; `commitToBase`, `force`, `removeLegacyMarkdown` must be booleans when present, `message` must be a string, and a wrong type is `400 bad-request`. Errors are `{ ...details, code, message }`.

| Method and path | Body | Answer |
|---|---|---|
| `GET /projects/:projectId/sync` | — | `{ status, localHash, gitHash, baseCommit, syncedAt, hasLegacyMarkdown }` |
| `POST /projects/:projectId/sync/push` | `{ commitToBase?, force?, message? }` | `{ status, commit, treeSha, noop, filesWritten, warnings, push, view }` (`status` is `'synced'` on a commit; a files-only push answers its observed status, usually `'ahead'`) |
| `POST /projects/:projectId/sync/pull` | `{ force? }` | `BoardView & { sync: { status: 'synced', localHash, gitHash, baseCommit, syncedAt, hasLegacyMarkdown } }` |
| `POST /projects/:projectId/sync/migrate` | `{ commitToBase?, removeLegacyMarkdown? }` | `{ status: 'synced', commit, removedLegacyMarkdown, warnings, push, view }` |

- `commitToBase` defaults to `true` for push and migrate; `force` and `removeLegacyMarkdown` default to `false`.
- `GET /sync` is read-only: it serializes the local board and hashes the base tree but writes nothing and opens no write slot.
- `commit` is a full SHA on a commit, `null` for a files-only push or the sanitized-clone no-op; `treeSha` is the `.roadmap` subtree SHA or `null` when no tree was read/written.
- `syncedAt` is `record.bundleSync.at` or `null` ("never").
- `hasLegacyMarkdown` is whether `roadmapPath` exists on the base branch (or the worktree on an unborn branch), not whether the project is in `git` mode.

## Agent tools

| Tool | Parameters | Result |
|---|---|---|
| `roadmap_sync_status` | none (`{ type: 'object', additionalProperties: false, properties: {} }`) | Six plain-text lines, below |

```text
Sync status: <status>
Local bundle hash: <sha256>
Git bundle hash: <sha256 | none (.roadmap/ not initialized)>
Base commit: <full sha | none>
Last synced at: <ISO timestamp | never>
Legacy ROADMAP.md present: <yes | no>
```

The tool resolves the project from the session's working directory (`service.projectForCwd`), so calling it in a fresh clone performs the normal first-sight hydration first. The status call itself is read-only: it calls `projectSyncStatus` and never writes. A `RoadmapError` becomes the usual tool text `Error <code>: <message>` (for example `not-a-project` when the session has no repository).

## Error codes

Feature codes (`src/features/project-sync/errors.mjs`):

| Code | Status | When |
|---|---|---|
| `sync-diverged` | 409 | Push while `diverged` or `behind` without `force`; pull while `ahead` or `diverged` without `force`. The error body's top-level `status` carries the observed status |
| `bundle-missing` | 404 | Pull when the base branch has no `.roadmap/manifest.json` |

Shared codes thrown by this feature:

| Code | Status | When |
|---|---|---|
| `integration-running` | 409 | Push, pull, or migrate while a task integration or pilot merge is running (`kernel.assertNotIntegrating`, checked first) |
| `not-integrable` | 409 | Approving a `target.synced` task without merging while its branch has no local ref. Fetch it first (`git fetch origin <branch>:<branch>`) and approve again; approving with a merge, or after the branch exists locally, proceeds. A git implementation without `branchHead` cannot verify the ref and is allowed (unit-test fakes) |
| `base-busy` | 409 | A committing push or migrate is refused: the main tree is missing, dirty, on another branch, or mid-operation; the base tip moved since the slot read; or untracked files exist under `.roadmap/`. The helper's reason is in the message. Auto-sync logs and skips instead |
| `bundle-invalid` | 422 | Core's `.roadmap/` codec and tree reader throw it: `parseBundle` rejects any file, reference, task state, or size in a pull or first-sight hydration (validation failures carry a top-level `errors` list of `{ file, field?, message }`); a committed symlink under `.roadmap/` or a bundle over the per-file/total byte budget is refused while reading the tree |
| `no-working-tree` | 409 | Push or migrate when the project has no main working tree (a bare repository). Pull still works |
| `roadmap-invalid` | 422 | Push on a project still on `roadmapSource: 'git'` ("run migrate first"); a `.roadmap/` path that crosses a symlink or is not a directory while reading or writing the working tree |
| `roadmap-missing` | 503 | Migrate on a `git`-mode project whose `roadmapPath` cannot be read on the base branch or in the unborn worktree |
| `unknown-project` | 404 | Any sync route with a projectId the kernel does not know (the tool resolves the project from its session cwd instead) |
| `bad-request` | 400 | A sync body field has the wrong type, or the JSON body is malformed |

`qa-evidence-not-synced` (404) is owned by `src/features/qa-reports/errors.mjs`, not by this feature: it is what reading metadata-only evidence answers after hydration (see the sanitization rules).

## Storage

### `ProjectRecord.bundleSync`

Optional field in `src/domain.mjs` (table `projects` of `dsh_roadmap_board_v2`, key `projectId`):

```js
bundleSync: {
  bundleHash: string,           // hash of the .roadmap/ bundle last synced
  localBundleHash?: string,     // local serialization recorded at that sync (differs after sanitization)
  treeSha: string | null,       // .roadmap subtree SHA, null for a files-only write/no tree
  baseCommit: string | null,    // base-branch commit at the sync
  at: number,                   // kernel.now() when recorded
}
```

| Action | Writes `bundleSync` | `configVersion` |
|---|---|---|
| First sight | from the parsed bundle: `bundleHash = parsed.bundleHash`, `localBundleHash = post-serialization hash` | unchanged (new record) |
| Push (commit) | `bundleHash = localBundleHash = localHash`; `baseCommit = commit`, `treeSha` from the commit | unchanged |
| Push (files only) | unchanged: the export did not sync with git, so the previous pair still describes the last real sync | unchanged |
| Pull | `bundleHash = parsed.bundleHash`, `localBundleHash = post-hydration hash`, `baseCommit = base head`, `treeSha = base subtree` | `+1` |
| Migrate | `bundleHash = localBundleHash = localHash`; `baseCommit = commit ?? base head`, `treeSha` from the commit or `null` | `+1` |
| Post-merge auto-sync | `bundleHash = localBundleHash = localHash`; `baseCommit = commit`, `treeSha` from the commit | unchanged |

`bundleSync.at` is what the view exposes as `bundleSyncedAt`; it updates on every recorded sync. The record's `updatedAt` is also bumped by push, pull, migrate, and auto-sync. Pull and migrate set `roadmapSource: 'db'`; push leaves the source unchanged (it requires `db`). Pull and migrate also disable the Git watcher.

### QA evidence

`qaEvidenceSchema` (`src/features/qa-reports/schema.mjs`) gains `syncedWithoutBlob: z.literal(true).optional()`, meaning "this row came from a repository bundle and its content was not portable". Hydration writes the row with the flag and, when the bundle supplied inline text, also writes the `qa_blobs` content; the evidence read route rejects flagged rows with `404 qa-evidence-not-synced` before looking up the blob.

### Hydration write order and retryability

`applyHydratedBundle` writes inside one `kernel.serialize` slot, in this order:

1. `roadmaps` — the `RoadmapDoc` at `currentVersion + 1`;
2. `feedback` — upsert incoming rows (preserving local `sessions` when the row already exists) and delete local rows absent from the bundle;
3. `qa_blobs` — add any inline text not already present;
4. `qa_evidence` — upsert incoming rows, prune project rows that left the bundle;
5. `qa_reports` — upsert incoming reports, prune project rows that left the bundle;
6. `projects` — the `ProjectRecord` with `bundleSync`, written **last**.

Because the record is last, an interruption at any earlier step leaves the project without the new `bundleSync`; the next pull or first sight re-parses the same bundle and retries, and the document simply advances to the next version. Nothing claims the six writes are one transaction: they are ordered and idempotent on retry. The host tests cover a failure after the document write (Scenario 7) and pruning on pull (Scenario 8).

A startup capability check in `extendService` throws a `TypeError` if a provided `feedbackTable`, `qaReports`, or `qaEvidence` table lacks `delete()`, because Pull must be able to prune stale rows rather than silently diverge.

## Copy

All keys are English-only and live in `client/104-copy-project-sync.js`, a fragment of `COPY`:

| Group | Keys |
|---|---|
| Card and toolbar | `projectSync.title`, `.toolbar`, `.loading` |
| Status labels | `.status.synced`, `.status.ahead`, `.status.behind`, `.status.diverged`, `.status.uninitialized`, `.status.unknown` |
| Hints | `.hint.synced`, `.hint.ahead`, `.hint.behind`, `.hint.diverged`, `.hint.uninitialized`, `.hint.unknown`, `.hint.git` |
| Timestamp | `.lastSynced` |
| Push | `.sync`, `.writeOnly`, `.commitToBase`, `.commitHint`, `.pushedCommit`, `.pushedNoop`, `.written`, `.pushWarning` |
| Pull | `.pull`, `.pullConfirm`, `.pullConfirmYes`, `.pulled` |
| Diverged | `.resolveHint`, `.overwriteGit`, `.overwriteBoard`, `.overwriteGitConfirm`, `.overwriteBoardConfirm`, `.confirm`, `.cancel` |
| Migration | `.migrate`, `.migrateHint`, `.removeLegacy`, `.migrated`, `.migratedRemoved` |
| Errors | `error.sync-diverged`, `error.bundle-invalid`, `error.bundle-missing`, `error.qa-evidence-not-synced` |

Copy placeholders: `{status}`, `{base}`, `{path}`, `{time}`, `{commit}`, `{count}`. The five status labels are exactly `Synced`, `Ahead — changes not in git`, `Behind`, `Diverged`, and `Not initialized`; an unreadable status renders `Sync status unavailable`.

`integrate.syncedBranchHint` lives in `client/100-copy.js`, next to the approval controls. The review box shows it on first render whenever `target.synced` is true (before any approve attempt) and never offers **Approve without merging** for that target; it uses the `{branch}` placeholder.

## Known limits and deferred work

- **A files-only push is not a sync by itself.** `commitToBase: false` writes `<mainRoot>/.roadmap/` and leaves `bundleSync` unchanged, but nothing is committed. `GET /sync` keeps the status it had before the export: `ahead` when the board has unsynced edits (an unforced pull keeps refusing it), `uninitialized` when no bundle exists on the base branch, or `synced` when the two sides already matched; an unborn base branch reads the working tree instead and can report `synced` immediately (see the next bullet). Because the export changes the working tree (untracked files, or modified tracked files under `.roadmap/`; unowned files are left alone), the next committing push or migrate answers `409 base-busy` ("untracked files under .roadmap" or a dirty tree), so the human must commit or remove the export first. This is the deliberate export-then-commit workflow.
- **An unborn base branch needs a manual first commit.** First-sight hydration can read `.roadmap/` from the working tree when `baseHead` is null. A committing push or migrate then answers `409 base-busy` ("the main working tree already contains untracked .roadmap") because `commitTreeToBase` refuses to create the initial commit over an existing directory. Run `git add .roadmap && git commit` once; later pushes work normally.
- **Binary and oversized QA evidence stays metadata on another machine.** Only text evidence up to 4096 bytes travels inline; images and larger text answer `404 qa-evidence-not-synced` after hydration. Blobs are never pushed through Git.
- **Divergence is resolved explicitly, never merged.** There is no automatic three-way merge and no automatic pull. Unforced push refuses `behind`/`diverged`; unforced pull refuses `ahead`/`diverged`; post-merge auto-sync skips both. The two overwrite choices replace one side wholesale.
- **Auto-sync does not retry.** A busy main tree or a moved base leaves the change unsynced (normally `ahead`) with a log warning; the human runs **Sync to Project** later.
- **Migration only moves one way.** The sync UI offers migrate for a legacy project and no export or source rollback. The older `roadmap-store` API still exposes `POST /projects/:projectId/roadmap/export-file` and the `exportToFile` option of `POST /projects/:projectId/roadmap/source` for compatibility, but no board UI or project-sync code calls them; this feature itself never writes `ROADMAP.md`.
- **Pull replaces the local board.** It prunes feedback/QA rows the bundle no longer has and overwrites the local ledger with synthesized events; local `sessionId`/worktree links are not preserved. Use it as the explicit "take the repository version" action.
- **The repository bundle is not the archive.** Hydration clears checkpoints and the sequence floor and rebuilds compact events; the archive domain is not part of `.roadmap/`.
- **One dashboard tab's status is only as fresh as its last read.** The client refetches on `updatedAt`, `roadmapVersion`, and `bundleSyncedAt`; a repository change made outside the board (a manual `git pull`) is reflected by the next status read but is never auto-applied — the human still pulls.

## Tests

- `tests/unit/project-sync-model.test.mjs` — all five statuses, including the sanitized-clone hash pair and the pre-`localBundleHash` record.
- `tests/unit/project-sync-client.test.mjs` — five badges, push/files-only, warnings, a synced target withholding Approve without merging, confirmed pull, both diverged overwrites, refused-push recovery, migrate defaults, toolbar dot, refetch inputs, copy coverage.
- `tests/host/project-sync.test.mjs` — twelve scenarios: Machine A → clone → Machine B continuity (sanitization, QA evidence, no-op clone push), the full status lifecycle with SSE and forced resolution, legacy migration with removal, `commitToBase: false` plus pilot auto-sync, malformed first sight, busy-migrate retry, interrupted hydration retry, pull pruning, unborn-branch worktree hydration, a files-only push that answers and stays `ahead` and refuses pull, an oversized unowned `.roadmap/README.md` that is ignored by status and survives a push, and an oversized `state/feedback.json` that refuses the push before committing and recovers after pruning.
- `tests/unit/roadmap-bundle.test.mjs` — canonical JSON/hash stability, free-Markdown round-trip, invalid bundles, and hydration event synthesis (including `synced` provenance).
- `tests/unit/view.test.mjs` — the view hides a hydrated `synced:` claim but keeps `target.branch` and `target.synced`.
- `tests/host/git-tree-commit.test.mjs` — `readBaseTree`/`commitTreeToBase` on real repositories (initial commit, owned-path prune, no-op, legacy removal, busy/moved refusals), one `cat-file --batch` per tree read, the same-commit cache with moved-branch invalidation, unowned files ignored by the reader, and the per-file/total bundle budget.
