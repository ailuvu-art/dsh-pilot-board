# roadmap-store — Storage-domain roadmap, project agents, and per-project config

Roadmap tasks: M12.1 (architecture spec & migration contract), M12.2 (roadmap storage domain, versioned API, and Markdown import/export), M12.3 (board roadmap editor and Master/feedback cutover on DB roadmaps), M12.4 (per-project agent definitions and config in storage domain) · Code: `src/features/roadmap-store/`, `src/domain.mjs`, `src/core/store.mjs`, `src/core/service.mjs`, `src/features/agents/`, `src/features/master/`, `src/features/milestone-feedback/` · UI: `client/670-roadmap-store.js` · Copy: `roadmapStore.*` and `error.*` keys in `client/100-copy.js` (English only)

Migrate roadmap definitions, project agent definitions, and per-project configuration from git-polled files to DSH storage domains (**Approach A**) with monotonic `version` + `baseVersion` optimistic concurrency (`409` conflict checks inside `kernel.serialize`), instant multi-client SSE broadcast replacing 5s git polling, explicit per-project `roadmapSource` (`'git' | 'db'`) cutover and rollback, and lossless `ROADMAP.md` / `.agent` import and export.

---

## 1. Architecture & DSH Storage Constraints

### 1.1 Verified `@deepseek-ai/dsh-storage-domain` mechanics

From DSH's `DomainFacility` and `DomainImpl`:

1. **Full-table RAM load at `open`:** `DomainFacility.open(spec)` calls `unit.loadAll()` and validates **every stored record of every declared table** through its Zod schema into in-memory `Map`s before resolving. Synchronous `table.get(key)` and `table.entries()` read directly from memory with zero I/O; returned objects are live references and **must never be mutated in place**.
2. **Zod unknown-key stripping:** `z.object(...)` strips undeclared keys at `open`. Every persisted field — current or passive-legacy — must be explicitly declared in `src/domain.mjs` and covered in `tests/unit/domain-schema.test.mjs`.
3. **Single write chain per domain, no cross-table transactions:** `put`, `delete`, `deleteMany`, and `update` queue on one promise chain per open domain, await backend durability **before** mutating memory, and then emit in-process `domain/changed`. Neither the JSON backend nor the SQLite backend offers multi-table or multi-record atomic `put` transactions.
4. **`per-record` key grammar:** On the JSON `per-record` layout, record keys become filesystem path segments and **must match `/^[a-zA-Z0-9_-]+$/`**. Any `projectId` (`^[0-9a-f]{16}$`) satisfies this directly; composite keys continue to use `tupleKey(prefix, tuple)` (`<prefix>_<base64url(JSON.stringify(tuple))>`).
5. **Single-open reservation & dead handles:** Opening an already-open domain name rejects with `already-open`. Storage failures `closed` and `unknown-state` quarantine the domain handle; `lazyDomain` in `src/core/store.mjs` closes and drops poisoned handles so subsequent calls reopen cleanly and surface retryable `503` errors instead of `500`.

### 1.2 Per-project atomic aggregate layout (why aggregate records)

Because DSH storage domains load all declared tables into RAM on `open` and provide **no cross-table or multi-key atomic writes**:

- **One atomic roadmap document per project** (`RoadmapDoc` in table `roadmaps`, keyed by `projectId` in lazy domain `dsh_roadmap_board_roadmaps_v1`, `layout: 'per-record'`). Reordering milestones, moving tasks, allocating IDs, validating the full dependency graph, and incrementing `version` happen in **one** `put(projectId, nextDoc)` call. A crash or backend rejection can never leave half-updated tasks, dangling dependencies, or torn `version` counters.
- **One atomic agent-directory document per project** (`AgentDirectoryDoc` in table `definitions`, keyed by `projectId` in existing lazy domain `dsh_roadmap_board_agents_v1`, `version: 1`, `layout: 'per-record'`). Creating/updating/removing an agent or bulk-importing `.agent/agents/*.md` atomically increments the directory `version` in a single `put(projectId, nextDirectory)` write. Existing `mappings` and `delegations` tables in `dsh_roadmap_board_agents_v1` remain untouched so existing stores open with zero migration.
- **Per-project configuration on `ProjectRecord`** (table `projects`, keyed by `projectId` in active domain `dsh_roadmap_board_v2`, `version: 1`, `layout: 'per-record'`). `ProjectRecord` is already loaded at boot to serve `listProjects()` and `BoardView.project`, and already persists per-project overrides (`baseBranch`, `roadmapPath`, `verifyCommand`). Extending `projectRecordSchema(z)` with optional `configVersion` and `roadmapSource` keeps all per-project config (`roadmapSource`, `baseBranch`, `roadmapPath`, `verifyCommand`) atomic with the project record without cross-domain joins on cold start, while older records without those fields validate unchanged (`configVersion ?? 1`, `roadmapSource ?? 'git'`). Global defaults (`DEFAULT_CONFIG` in `src/core/config.mjs` / `cordis.patch.yml`) continue to provide initial defaults when a project record is first created.
- **Lazy opening:** `dsh_roadmap_board_roadmaps_v1` opens via `lazyDomain` only when a project with `roadmapSource === 'db'` is read or when a roadmap-store route/tool is invoked. Projects staying on `roadmapSource === 'git'` never open or hold DB roadmap documents in RAM.

```mermaid
flowchart LR
  subgraph Active["dsh_roadmap_board_v2 (eager at boot)"]
    PR["projects[projectId]<br/>ProjectRecord + configVersion + roadmapSource"]
  end
  subgraph Roadmaps["dsh_roadmap_board_roadmaps_v1 (lazy)"]
    RD["roadmaps[projectId]<br/>RoadmapDoc (version, title, milestones[], tasks[])"]
  end
  subgraph Agents["dsh_roadmap_board_agents_v1 (lazy)"]
    AD["definitions[projectId]<br/>AgentDirectoryDoc (version, agents[])"]
    AM["mappings / delegations"]
  end
  K["kernel.serialize(projectId, fn)"] --> PR
  K --> RD
  K --> AD
  K --> SSE["publish(projectId, view) → StreamHub SSE"]
```

### 1.3 Module & layer boundaries (`ARCHITECTURE.md`)

- **Feature folder:** `src/features/roadmap-store/` (`index.mjs`, `errors.mjs`, `schema.mjs`, `model.mjs`, `markdown.mjs`, `service.mjs`, `routes.mjs`, `tools.mjs`), registered in sorted order in `src/features/index.mjs` (between `qa-reports` and `start`).
- **Kernel port (`src/core/service.mjs`):** `readRoadmap(record)` delegates to an optional injected `readStoredRoadmap(projectId)` callback when `(record.roadmapSource ?? 'git') === 'db'`. `src/core/` never imports `src/features/roadmap-store/`; composition root `src/service.mjs` wires the reader between `store.roadmaps` and the kernel.
- **Router (`src/core/http.mjs`):** Add `delete: (path, handler) => add('DELETE', path, handler)` alongside `get`, `post`, and `put` (1 line) so RESTful `DELETE` endpoints work with `405 Allow` headers.

---

## 2. Storage Domains & Zod Schemas (`src/domain.mjs` & `src/core/store.mjs`)

### 2.1 Domain constants (`src/core/store.mjs`)

```js
export const ROADMAPS_DOMAIN_SPEC = Object.freeze({
  name: 'dsh_roadmap_board_roadmaps_v1',
  version: 1,
})
// Existing constants unchanged:
// DOMAIN_SPEC          = { name: 'dsh_roadmap_board_v2', version: 1 }
// ARCHIVE_DOMAIN_SPEC  = { name: 'dsh_roadmap_board_archive_v2', version: 1 }
// FEEDBACK_DOMAIN_SPEC = { name: 'dsh_roadmap_board_feedback_v1', version: 1 }
// AGENTS_DOMAIN_SPEC   = { name: 'dsh_roadmap_board_agents_v1', version: 1 }
// QA_BLOB_DOMAIN_SPEC  = { name: 'dsh_roadmap_board_qa_blobs_v1', version: 1 }
```

`lazyRoadmapTable(opener)` wraps `lazyDomain(opener, 'roadmap-store-unavailable', 'Roadmap storage')` and exposes `{ get(projectId), put(doc), delete(projectId), isOpen(), close() }` over `handle.table('roadmaps')`. `fromDomain(...)` closes `roadmaps` before `domain.close()` during plugin teardown.

### 2.2 Roadmap domain schema (`src/features/roadmap-store/schema.mjs`, wired in `src/domain.mjs`)

Bounds enforce safe RAM footprint per project (`≤ 200` milestones, `≤ 200` tasks per milestone, bounded text fields):

```js
export function roadmapDroppedSchema(z) {
  return z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string().min(1).max(1000),
  })
}

export function roadmapTaskSchema(z) {
  return z.object({
    id: z.string().regex(/^M[1-9]\d*\.[1-9]\d*$/),
    title: z.string().min(1).max(500),
    description: z.string().max(32_768),          // trimmed Markdown, '' when none
    doneWhen: z.string().min(1).max(16_384).nullable(),
    depends: z.array(z.string().regex(/^M[1-9]\d*\.[1-9]\d*$/)).max(100),
    feedbackId: z.string().min(1).max(200).nullable().optional(), // preserves <!-- roadmap-feedback:<id> -->
  })
}

export function roadmapMilestoneSchema(z) {
  return z.object({
    id: z.string().regex(/^M[1-9]\d*$/),
    title: z.string().min(1).max(500),
    description: z.string().max(32_768),          // goal / free-text Markdown, '' when none
    dropped: roadmapDroppedSchema(z).nullable(),
    tasks: z.array(roadmapTaskSchema(z)).max(200), // array order = display & export order
  })
}

export function roadmapDocSchema(z) {
  return z.object({
    projectId: z.string().min(1),
    version: z.number().int().positive(),         // starts at 1 on initial import/init, +1 per write
    title: z.string().min(1).max(500).nullable(), // H1 title ('Roadmap: ' stripped), null = untitled
    preamble: z.string().max(16_384).optional(),  // optional intro prose between H1 and first ## M<n>
    milestones: z.array(roadmapMilestoneSchema(z)).max(200), // array order = display & export order
    importedFrom: z.object({
      commit: z.string().nullable(),
      path: z.string(),
      fileHash: z.string(),                       // sha256 hex of source ROADMAP.md
      at: z.number().int(),
    }).nullable(),
    updatedAt: z.number().int(),
  })
}
```

`roadmapStoreDomainSpec()` in `src/domain.mjs`:

```js
export function roadmapStoreDomainSpec() {
  const storageDomain = require('@deepseek-ai/dsh-storage-domain')
  const z = zodModule()
  return storageDomain.defineDomain({
    name: ROADMAPS_DOMAIN_SPEC.name,
    version: ROADMAPS_DOMAIN_SPEC.version,
    layout: 'per-record',
    tables: { roadmaps: storageDomain.domainTable(roadmapDocSchema(z)) },
  })
}
```

### 2.3 Per-project config schema additions on `ProjectRecord` (`src/domain.mjs`, M12.2 + M12.4)

Added as optional fields on `projectRecordSchema(z)` in `dsh_roadmap_board_v2` (no domain version bump needed; existing records validate unchanged):

```js
// Inside projectRecordSchema(z):
roadmapSource: z.enum(['git', 'db']).optional(), // undefined → 'git'
configVersion: z.number().int().positive().optional(), // undefined → 1; +1 on every settings/source mutation
```

Normalized view on `BoardView.project`:

```ts
interface ProjectView {
  projectId: string
  repoName: string
  baseBranch: string
  roadmapPath: string
  roadmapSource: 'git' | 'db'        // default 'git'
  roadmapVersion: number | null      // RoadmapDoc.version when roadmapSource === 'db' (0 if doc missing), null when 'git'
  configVersion: number              // record.configVersion ?? 1
  baseCommit: string | null          // git base sha in 'git' mode; null in 'db' mode (importedFrom kept on RoadmapDoc)
  verifyCommand: string
}
```

### 2.4 Agent definitions schema (`dsh_roadmap_board_agents_v1`, M12.4)

`roadmapAgentsDomainSpec()` in `src/domain.mjs` adds table `definitions` alongside `mappings` and `delegations` (existing tables untouched; `version` stays `1` because unpopulated tables load as empty `{}` on both JSON and SQLite backends):

```js
export function agentDefinitionEntrySchema(z) {
  return z.object({
    name: z.string().min(1).max(64),              // validated by src/core/agent-fields.mjs
    description: z.string().min(1).max(1024),
    body: z.string().min(1).refine(s => Buffer.byteLength(s, 'utf8') <= 16_384, 'body exceeds 16 KiB'),
    extra: z.array(z.string().max(1024)).max(50).optional(), // preserved non-name/description frontmatter lines
    updatedAt: z.number().int(),
  })
}

export function agentDirectoryDocSchema(z) {
  return z.object({
    projectId: z.string().min(1),
    version: z.number().int().positive(),         // monotonic per project, starts at 1, +1 per write
    agents: z.array(agentDefinitionEntrySchema(z)).max(200), // sorted lexicographically by name
    importedAt: z.number().int().nullable().optional(),
    exportedAt: z.number().int().nullable().optional(),
    updatedAt: z.number().int(),
  })
}
```

---

## 3. Optimistic Concurrency & `kernel.serialize` Ordering

### 3.1 Single per-project serialization lock

**Rule:** Every write to `ProjectRecord` (ledger, settings, `roadmapSource`), `RoadmapDoc` (`roadmaps` table), `AgentDirectoryDoc` (`definitions` table, M12.4), Master proposals, and Milestone Feedback DB-mode task creation **must execute inside `kernel.serialize(projectId, async () => { ... })`**.

- Neither `roadmap-store` nor `agents` (in M12.4) maintains a separate private promise chain when mutating project state; sharing `kernel.serialize(projectId, ...)` guarantees total per-project write ordering across HTTP requests, Master confirmations, feedback conversions, and agent tools.
- **No re-entrancy:** Helpers invoked inside `kernel.serialize` must call unlocked internal primitives (never re-calling `kernel.serialize` for the same `projectId`, which would deadlock).

### 3.2 Monotonic `version` and `baseVersion` `409` check

Every mutating HTTP request on a versioned resource must include integer `baseVersion`:

| Resource | Stored version field | Initial value (before first write) | Missing / non-integer `baseVersion` | Mismatch (`baseVersion !== currentVersion`) |
|---|---|---|---|---|
| `RoadmapDoc` | `doc.version` | `0` when no `RoadmapDoc` exists yet (`init` / first `import` accepts `baseVersion: 0`); `>= 1` once created | `400 bad-request` | `409 roadmap-version-conflict` with `{ code, message, version: currentVersion, roadmap }` |
| `ProjectRecord` config | `record.configVersion ?? 1` | `1` on legacy records without `configVersion` | `400 bad-request` (when required; see §8.1) | `409 config-version-conflict` with `{ code, message, configVersion: currentVersion, project }` |
| `AgentDirectoryDoc` (M12.4) | `dir.version` | `0` before first write/seed; `>= 1` once stored | `400 bad-request` | `409 agent-conflict` with `{ code, message, version: currentVersion, agents }` |

Inside `kernel.serialize(projectId, ...)`:
1. Read the current authoritative record synchronously from the domain table (`table.get(projectId)`).
2. Compare `input.baseVersion` against `currentVersion`. If unequal, throw the `409` conflict error immediately with the latest state attached in `error.details` so the client can reconcile without an extra `GET`. Nothing is written.
3. Validate domain invariants (IDs, field rules, dependency existence, cycle detection via `detectCycles`, active-integration guard). If invalid, throw `400` / `404` / `409` / `422` and write nothing.
4. Construct a **brand-new immutable object** with `version: currentVersion + 1` and `updatedAt: kernel.now()`, `await domainTable.put(projectId, next)`, recompute `BoardView`, call `kernel.publish(projectId, view)`, and return.

### 3.3 Structural invariants enforced on every `RoadmapDoc` write

Unlike forgiving `parseRoadmap` on hand-edited git files, mutations to `RoadmapDoc` **reject invalid structure before persisting** (`422 roadmap-invalid` or `400 invalid-roadmap-edit`):

- Milestone IDs are unique `M<positive int>`; task IDs are unique `<enclosingMilestone.id>.<positive int>`.
- Milestone IDs and task IDs never collide with another item in `doc.milestones`.
- **Allocated ID rule:** Auto-allocated milestone IDs (`M<max+1>`) and task IDs (`M<m>.<max+1>`) advance past every ID in `doc.milestones`, every ID in `record.events` / `record.checkpoints` (`removedTasks`), and (for task IDs) every reserved/retired ID in `dsh_roadmap_board_feedback_v1` for that project, so a new item never inherits stale ledger history or collides with a feedback draft.
- Every ID in `task.depends` must exist in `doc.milestones` (no `unknown-dependency`), cannot self-depend, and the resulting graph must be acyclic (`dependency-cycle` rejected).
- Removing a task (`DELETE .../tasks/:taskId`) is refused with `409 task-has-dependents` if another task in `doc` still lists `taskId` in `depends`, and refused with `409 task-active` if the ledger state of `taskId` is in `ACTIVE` (`in_progress`, `blocked`, `review`) or currently integrating. Removing a `todo` or `done` task succeeds; if a `done` (or previously claimed) task has ledger events, it naturally surfaces under `BoardView.removedTasks` (`orphan-state`) with its history preserved, identical to git mode.
- Removing a milestone (`DELETE .../milestones/:milestoneId`) is refused with `409 task-active` if any of its tasks is active/integrating, or `409 task-has-dependents` if any task outside that milestone depends on one of its tasks.

---

## 4. Multi-Client SSE Sync & Polling Elimination

### 4.1 Replacing 5-second git polling on `'db'` projects

In `src/core/service.mjs`:

1. **`readRoadmap(record)` dispatch:**
   - When `(record.roadmapSource ?? 'git') === 'git'`: unchanged (`git.unmergedBranches` + `git.readBaseFile` + `parseRoadmap`).
   - When `record.roadmapSource === 'db'`: calls `readStoredRoadmap(record.projectId)` (from `dsh_roadmap_board_roadmaps_v1`, zero git file read). Converts `RoadmapDoc` directly into `ParsedRoadmap` (`title`, `milestones`, `errors: []`, `feedbackMarkers` synthesized from each task's non-null `feedbackId`). If no `RoadmapDoc` exists yet, returns `{ parsed: blankRoadmap(), commit: null, missing: true, unmerged }` with missing error message `'No stored roadmap in database; import ROADMAP.md or create a milestone.'`. Note: `git.unmergedBranches` is still queried only when `fold` has at least one `done` task with an own branch (`target !== null`), so `TaskView.mergeable` stays accurate without polling `ROADMAP.md`.
2. **Timer suppression (`state.watch`):**
   - `subscribe(projectId, fn)` starts the `config.pollIntervalMs` (5s) `setInterval` **only when `(record.roadmapSource ?? 'git') === 'git'`**.
   - Switching `roadmapSource` from `'git'` to `'db'` immediately clears `state.watch` (`clearInterval(state.watch); state.watch = null`).
   - Switching `roadmapSource` from `'db'` back to `'git'` starts `state.watch` if `state.subscribers.size > 0`.
   - `refresh(projectId)` in `'db'` mode skips `git.baseHead` and `pollIntervalMs` throttling: it reads `RoadmapDoc` from memory (opening the lazy domain once if cold) and publishes.

### 4.2 End-to-end SSE broadcast across clients

1. Every mutation to `RoadmapDoc`, `ProjectRecord` settings/`roadmapSource`, Master proposals, or `AgentDirectoryDoc` (M12.4) ends inside `kernel.serialize` by calling `kernel.publish(projectId, view)` (or `kernel.republishShown(projectId)` for sidecar agent/master updates, bumping a monotonic `agentsRevision` / `viewRevision` on `BoardView`).
2. `createStreamHub` (`src/core/sse.mjs`) fans `data: ${JSON.stringify(view)}\n\n` out immediately to every open `GET /api/roadmap-board/stream?projectId=<id>` connection across all browser tabs and sidebar/full-board slots.
3. On the client (`client/400-store.js`), `applyView` compares `state.viewRevision` against `store.view.viewRevision` so an out-of-order HTTP response can never overwrite a newer SSE frame. Open Subagent configuration modals or Master panes observe `view.agentsRevision` / `view.viewRevision` changes on the SSE stream and re-fetch their list (`GET .../agents`, `GET .../master`) automatically.

---

## 5. Per-Project `roadmapSource` (`'git' | 'db'`) Cutover & Rollback

### 5.1 Default & compatibility

- Every existing and newly discovered project defaults to `roadmapSource: 'git'` (`record.roadmapSource ?? 'git'`). Zero forced migration on upgrade.
- In `'git'` mode, `roadmap_*` tools, `POST /reload`, M8 Approve & Merge, M6.2 git publication, and M10.3 git-commit Master proposals behave 100% identically to pre-M12.

### 5.2 Cutover (`'git' → 'db'`)

Triggered via `POST /projects/:projectId/roadmap/source` with `{ source: 'db', baseConfigVersion, mode?: 'import' | 'existing' | 'empty' }`:

1. Runs inside `kernel.serialize(projectId, ...)`, guarded against active integration (`assertNotIntegrating`). Checks `baseConfigVersion` against `record.configVersion ?? 1` (`409 config-version-conflict` on mismatch).
2. **Mode resolution:**
   - `mode: 'import'` (default when no `RoadmapDoc` exists yet): reads `<baseBranch>:<roadmapPath>` via `git.readBaseFile`. Refuses with `503 roadmap-missing` if unreadable, or `422 roadmap-invalid` (listing `parsed.errors`) if the git `ROADMAP.md` currently has structural parse errors (`duplicate-id`, `task-outside-milestone`, `unknown-dependency`, `dependency-cycle`, `legacy-id`) — fix `ROADMAP.md` first so the imported DB document starts valid. Writes `RoadmapDoc` (`version: (existing?.version ?? 0) + 1`, `importedFrom: { commit, path: record.roadmapPath, fileHash, at }`).
   - `mode: 'existing'` (default when a `RoadmapDoc` already exists): keeps the existing `RoadmapDoc` as-is; fails with `409 roadmap-empty` if none exists.
   - `mode: 'empty'`: initializes an empty `RoadmapDoc` (`title: record.repoName`, `milestones: []`, `importedFrom: null`, `version: 1`) only if no `RoadmapDoc` exists yet (or overwrites only when `allowOverwrite: true` + `baseRoadmapVersion` matches).
3. Updates `ProjectRecord`: `roadmapSource: 'db'`, `configVersion: (record.configVersion ?? 1) + 1`, `updatedAt: now()`. Stops the 5s git polling timer on `LiveState`.
4. **Task ledger continuity:** `ProjectRecord.events` and `checkpoints` are keyed by `taskId` (`M1.1`, …) and are untouched. Every `done`, `in_progress`, `blocked`, and `review` task keeps its exact status, claim, chat sessions, QA reports, and timeline across cutover.
5. Recomputes `BoardView` from `RoadmapDoc` and broadcasts immediately to all SSE subscribers.

### 5.3 Rollback (`'db' → 'git'`)

Triggered via `POST /projects/:projectId/roadmap/source` with `{ source: 'git', baseConfigVersion, exportToFile?: boolean }`:

1. Runs inside `kernel.serialize(projectId, ...)`, guarded against active integration and `baseConfigVersion`.
2. If `exportToFile === true`: exports `RoadmapDoc` to deterministic Markdown (§6.2) and writes `<mainWorktreeRoot>/<record.roadmapPath>` via `atomicWrite` (refusing with `409 no-working-tree` for bare repos or `422 roadmap-invalid` if `roadmapPath` escapes the repo root or traverses a symlink). Consistent with M7.1, writing the working-tree file does **not** auto-commit; to have `'git'` mode (`git show <baseBranch>:<roadmapPath>`) serve the exported roadmap immediately, the human commits `<roadmapPath>` to `<baseBranch>` (or uses the explicit commit option `commitToBase: true`, which uses `commitFileToBase` from `src/core/git-commit.mjs` and refuses with `409 base-busy` if the main tree is dirty).
3. Updates `ProjectRecord`: `roadmapSource: 'git'`, `configVersion: (record.configVersion ?? 1) + 1`. **Preserves `RoadmapDoc`** in `dsh_roadmap_board_roadmaps_v1` (never deleted on rollback, per repo rules) so switching back to `'db'` with `mode: 'existing'` loses nothing.
4. Re-arms `state.watch` if SSE subscribers are attached, refreshes from `<baseBranch>:<roadmapPath>`, and publishes `BoardView` via SSE.

---

## 6. Lossless `ROADMAP.md` Import / Export (`src/features/roadmap-store/markdown.mjs`)

### 6.1 Import (`importRoadmapMarkdown(text, meta)`)

Parses `text` using `parseRoadmap(text)` from `src/core/parser.mjs` plus header preamble extraction:

1. **Rejects broken structure:** If `parsed.errors.length > 0`, throws `422 roadmap-invalid` with `{ errors: parsed.errors }`.
2. **Preamble extraction:** Captures lines before the first `## M<n>:` heading (excluding the first `# ` title heading), trimmed cleanly, into `doc.preamble` (`''` omitted) so introductory prose (such as line 3 of this repo's `ROADMAP.md`) survives round-trip.
3. **Feedback markers:** Maps `parsed.feedbackMarkers` (`taskId !== null && duplicateTaskId === undefined`) onto the owning task's `feedbackId`. Multiple feedback markers on a single task or stray markers outside a task fail import with `422 roadmap-invalid` so nothing is silently dropped.
4. **Dropped milestones:** Maps `milestone.dropped` (`{ date, reason }`) directly onto `RoadmapMilestone.dropped`.
5. **Multi-line `doneWhen`, descriptions, fenced/indented code, and `depends`:** Taken directly from `parseRoadmap`'s normalized output.

### 6.2 Deterministic Export (`renderRoadmapMarkdown(doc)`)

Produces canonical LF-terminated UTF-8 Markdown ending with a single `\n`:

```markdown
# Roadmap: <doc.title>

<doc.preamble (if non-empty)>

## M1: <milestone.title>
<!-- roadmap-dropped: YYYY-MM-DD | <reason> -->
<milestone.description (if non-empty)>

### M1.1: <task.title>
<task.description (if non-empty)>
- Done when: <first line of doneWhen>
  <continuation line 2>
- Depends: <depends.join(', ') or '—'>
<!-- roadmap-feedback:<task.feedbackId> -->
```

Formatting rules:
- If `doc.title === null`, omits the `# Roadmap:` heading.
- Blank line after `# Roadmap: <title>` (and after `preamble`), blank line before every `## M<n>:` and `### M<n>.<k>:` heading (except at byte 0).
- `<!-- roadmap-dropped: <date> | <reason> -->` is emitted immediately below `## M<n>: <title>` (before `milestone.description`) so `parseRoadmap` always reads it in milestone scope before the first task.
- If `task.doneWhen === null`, the `- Done when:` bullet is omitted (so `parseRoadmap` reads back `doneWhen: null`, not `''`). Multi-line `doneWhen` indents lines `2..N` by two spaces (`  <line>`).
- `- Depends: —` when `task.depends.length === 0`, else `- Depends: ${task.depends.join(', ')}`.
- If `task.feedbackId` is non-null, emits `<!-- roadmap-feedback:${task.feedbackId} -->` on the line after `- Depends:`.

### 6.3 Lossless round-trip verification invariant

Every export and every `RoadmapDoc` mutation runs a pure self-check before returning/writing:

```text
parseRoadmap(renderRoadmapMarkdown(doc))  ≡  semanticProjection(doc)
```

Specifically: `title`, milestone IDs/titles/descriptions/dropped states, task IDs/titles/descriptions/`doneWhen`/`depends`, `feedbackMarkers`, and `errors: []` must match `doc` identically. Any input field (e.g., a task description containing an unescaped `## M99:` heading or `<!--` comment marker outside a code fence) that would alter the parsed structure is rejected with `400 invalid-roadmap-edit` before storage is touched. Importing any valid canonical `ROADMAP.md` and exporting it produces zero semantic diff, and `renderRoadmapMarkdown(importRoadmapMarkdown(renderRoadmapMarkdown(doc))) === renderRoadmapMarkdown(doc)` (byte-for-byte idempotence).

---

## 7. Transition Rules for M6.2, M10.3, and M7.4

### 7.1 M6.2 Milestone feedback follow-up tasks (`src/features/milestone-feedback/`)

| Aspect | `roadmapSource === 'git'` (unchanged) | `roadmapSource === 'db'` (M12.3 cutover) |
|---|---|---|
| `takenIds(projectId, view)` | Active roadmap tasks + `removedTasks` + prepared `conversion.taskId`s + `retiredTaskIds` | **Same**, read against the DB-backed `BoardView` |
| `POST .../feedback/:id/conversion` | Reserves `taskId`, saves `conversion` draft (`awaiting-publication`), returns Markdown snippet for manual git commit | **Atomic DB creation:** inside `kernel.serialize(projectId, ...)`, validates `feedback.version`, allocates `taskId = nextTaskId(...)`, appends the new task (`{ id: taskId, title, description: '', doneWhen: criteria, depends: [], feedbackId: row.id }`) to `destinationMilestoneId` in `RoadmapDoc` (`doc.version + 1`), transitions `FeedbackRecord` directly to `status: 'linked'` (`version: row.version + 1`, `resolution: { actor, at, targetTaskId: taskId }`, `conversion: { ..., taskId, baseCommit: null }`), and calls `kernel.publish(projectId, view)`. Answer includes `{ state: 'linked', feedback, task }` |
| Pending draft created before `'git' → 'db'` switch | Manual git publish + `/reconcile` | Calling `POST .../reconcile` in `'db'` mode checks `RoadmapDoc`: if a task already carries `feedbackId === row.id` at `taskId`, links it; if `taskId` is free in `destinationMilestoneId`, **atomically inserts** the prepared task into `RoadmapDoc` and links the feedback item; if `taskId` is already occupied by another task without `feedbackId`, reports `state: 'conflict'` (`kind: 'collision'`) so `regenerate: true` allocates the next free ID and inserts + links atomically. `cancel: true` cancels an uninserted draft and retires `taskId` as before |

### 7.2 M10.3 Master roadmap proposals (`src/features/master/`)

Master keeps its strict **"propose, never apply without human Confirm"** rule in both modes:

| Step | `roadmapSource === 'git'` (unchanged) | `roadmapSource === 'db'` (M12.3 cutover) |
|---|---|---|
| `master_propose_milestone_add` / `_drop` / `_restore` | Reads base-branch `ROADMAP.md`, records `baseCommit`, `fileHash`, `afterHash`, unified diff | Reads `RoadmapDoc` inside `kernel.serialize`. Refuses with `proposal-invalid` if no `RoadmapDoc` exists. Computes `beforeMd = renderRoadmapMarkdown(doc)`, applies structured transform (`addMilestoneDoc` / `dropMilestoneDoc` / `restoreMilestoneDoc`) producing `afterDoc`, validates invariants + round-trip, renders `diff = lineDiff(beforeMd, renderRoadmapMarkdown(afterDoc), 'ROADMAP.md (db)')`. Stores proposal with `baseCommit: null`, `fileHash: sha(beforeMd)`, `afterHash: sha(renderRoadmapMarkdown(afterDoc))`, and `payload.source = 'db'`, `payload.baseRoadmapVersion = doc.version` |
| Human **Confirm** (`POST .../proposals/:id/confirm`) | Verifies `baseCommit` + `fileHash`, commits to `baseBranch` via git plumbing (`commitFileToBase`), refuses `base-busy` on dirty main tree | Runs inside `kernel.serialize(projectId, ...)`: verifies `record.roadmapSource === 'db'` (else marks `stale`: `'Project roadmap source changed since this proposal was drafted.'`) and re-applies `payload` to current `RoadmapDoc`:<br/>• If `doc.version === payload.baseRoadmapVersion`: writes `afterDoc` (`version: doc.version + 1`), closes proposal `applied` (`commit: null`), delivers `[Roadmap master] Confirmed: <summary> — applied (roadmap v<version>).`, and publishes `BoardView` via SSE.<br/>• If `doc.version !== payload.baseRoadmapVersion`: marks proposal `stale` (`'The roadmap changed (v<base> → v<current>) since this proposal was drafted.'`), writes nothing, notifies Master, and throws `409 proposal-stale`. **Main working tree dirtiness never blocks Confirm (`base-busy` is never thrown in `'db'` mode).** |
| Mode switch `'git' ↔ 'db'` | Pending DB proposals become `stale` on Confirm | Pending git proposals (`payload.source !== 'db'`) become `stale` on Confirm |

### 7.3 M7.4 Project agents & Codex / Claude Code CLI sync (`src/features/agents/`, M12.4)

In M12.4, `dsh_roadmap_board_agents_v1` (`definitions` table, `AgentDirectoryDoc`) becomes the authoritative store for board agent definitions and `roadmap_delegate` (M7.3), while preserving full compatibility with Codex CLI (`0.159.2+`) and Claude Code (`2.1.252+`) filesystem discovery:

1. **Zero-data-loss bootstrap on first read:** When `AgentDirectoryDoc` is absent for `projectId` (`definitions.get(projectId) === undefined`):
   - If the project has a main working tree containing `.agent/agents/*.md`, the service parses valid files (`error === null`) and seeds `AgentDirectoryDoc` (`version: 1`, `importedAt: now()`) inside `kernel.serialize` on first access. Invalid files on disk are not imported into `definitions`; they are surfaced as non-blocking import warnings until fixed or re-imported.
   - Bare repositories (no main working tree) work natively in DB mode (`agents: []`, `version: 1`) instead of failing `list`/`create`/`update` with `not-a-project`.
2. **Board & Master agent CRUD with `baseVersion` + SSE:**
   - `GET /projects/:projectId/agents` returns `{ version: number, agents: AgentView[], syncStatus }` where `syncStatus` (`'synced' | 'unsynced' | 'conflict' | 'no-worktree'`) compares `AgentDirectoryDoc` against `.agent/agents/*.md` when a main working tree exists.
   - `POST /projects/:projectId/agents` (`{ baseVersion, name, description, body }`), `PUT /projects/:projectId/agents/:name` (`{ baseVersion, description, body }`), and `POST /projects/:projectId/agents/:name/remove` (`{ baseVersion }`) mutate `AgentDirectoryDoc` inside `kernel.serialize(projectId, ...)`, increment `version`, reject stale `baseVersion` with `409 agent-conflict` (`{ version, agents }`), bump `agentsRevision`, and call `kernel.republishShown(projectId)` so every connected client updates live via SSE **without touching git or dirtying the main working tree** (eliminating the M10.4 `base-busy` side effect when an agent is edited before a git merge).
   - Legacy `hash`-based calls from M10.4 proposals transition cleanly: Master `agent-upsert` / `agent-remove` proposals record `payload.baseAgentVersion = dir.version` at draft time and verify it on Confirm (`proposal-stale` on version mismatch).
3. **Explicit `.agent/` Import / Export & M7.4 CLI Link Sync:**
   - Because Codex CLI and Claude Code discover agents from the filesystem (`.claude/agents -> ../.agent/agents/*.md` and `.codex/agents -> ../.agent/targets/codex/agents/*.toml`), M12.4 provides explicit filesystem sync actions (requiring a main working tree; `409 no-working-tree` on bare repos):
     - **Export to `.agent/`** (`POST /projects/:projectId/agents/export`, `{ prune?: boolean }`): writes each agent in `AgentDirectoryDoc` via `serializeAgent` (`name`, `description`, preserved `extra` frontmatter, normalized `body`) using `atomicWrite` into `.agent/agents/<name>.md`; when `prune === true`, removes `.agent/agents/<stale>.md` files no longer in `AgentDirectoryDoc`; then runs `syncCodexAgents(root)` to regenerate `.agent/targets/codex/agents/<name>.toml` (skipping hand-written TOML files without `GENERATED_HEADER` and returning `warning`, exactly as M7.4 specifies). Records `exportedAt`.
     - **Import from `.agent/`** (`POST /projects/:projectId/agents/import`, `{ baseVersion, mode?: 'merge' | 'replace' }`): reads `.agent/agents/*.md` via `listAgents(root)`. Refuses with `422 agent-invalid` if any `.md` file has a parse/validation error (naming the file and error). Under `kernel.serialize`, checks `baseVersion`, merges or replaces `AgentDirectoryDoc.agents`, increments `version`, runs `syncCodexAgents(root)`, and broadcasts via SSE.
     - **`POST /projects/:projectId/agent-links` (M7.4):** exports current `AgentDirectoryDoc` to `.agent/agents/*.md`, runs `syncCodexAgents(root)`, and creates missing symlinks (`.claude/agents`, `.codex/agents`, `.agents/skills`, `.claude/skills`), stopping with `409 link-conflict` before modifying links if any target path conflicts — preserving the exact M7.4 CLI discovery contract in worktrees and fresh clones once committed.

---

## 8. HTTP API, Agent Tools, Error Codes & Copy Contract

### 8.1 HTTP routes (`src/features/roadmap-store/routes.mjs`, M12.2; agent/config routes in M12.4)

All POST/PUT/DELETE routes require `content-type: application/json` (even `{}`) and run behind the Host auth guard. Mutating roadmap routes return `{ version, roadmap, view }` (where `view` is the published `BoardView`) so the caller gets both the new `RoadmapDoc` version and the updated board in one round-trip.

| Method | Path | Body | Answer |
|---|---|---|---|
| `GET` | `/projects/:projectId/roadmap` | — | `{ source: 'git'\|'db', version: number, roadmap: RoadmapDoc \| null }` (`version: 0` when `roadmap === null`) |
| `POST` | `/projects/:projectId/roadmap/source` | `{ source: 'git'\|'db', baseConfigVersion: number, mode?: 'import'\|'existing'\|'empty', allowOverwrite?: boolean, baseRoadmapVersion?: number, exportToFile?: boolean, commitToBase?: boolean }` | `{ source, configVersion, version, view }` |
| `POST` | `/projects/:projectId/roadmap/import` | `{ baseVersion: number, from?: 'git'\|'worktree'\|'markdown', markdown?: string }` | `{ version, roadmap, view }` (`from` defaults to `'git'`, reading `<baseBranch>:<roadmapPath>`; `'worktree'` reads `<mainRoot>/<roadmapPath>`; `'markdown'` parses `body.markdown`) |
| `GET` | `/projects/:projectId/roadmap/export` | `?source=db\|git` (default active source) | `{ markdown: string, version: number \| null, filename: string }` |
| `POST` | `/projects/:projectId/roadmap/export-file` | `{ commitToBase?: boolean }` | `{ path: string, bytes: number, commit: string \| null }` (writes `<mainRoot>/<roadmapPath>` atomically; optional base-branch commit) |
| `PUT` | `/projects/:projectId/roadmap/meta` | `{ baseVersion: number, title: string \| null, preamble?: string }` | `{ version, roadmap, view }` |
| `POST` | `/projects/:projectId/roadmap/milestones` | `{ baseVersion: number, id?: string, title: string, description?: string, afterMilestoneId?: string \| null }` | `201 { milestone, version, roadmap, view }` (`id` optional; auto-allocates free `M<n>` when omitted; `afterMilestoneId: null` prepends, omitted appends) |
| `PUT` | `/projects/:projectId/roadmap/milestones/order` | `{ baseVersion: number, milestoneIds: string[] }` | `{ version, roadmap, view }` (`milestoneIds` must be an exact permutation of current milestone IDs) |
| `PUT` | `/projects/:projectId/roadmap/milestones/:milestoneId` | `{ baseVersion: number, title?: string, description?: string, dropped?: { date?: string, reason: string } \| null }` | `{ milestone, version, roadmap, view }` (`dropped: null` restores; `dropped: { reason }` drops using host local `YYYY-MM-DD` when `date` omitted) |
| `DELETE` | `/projects/:projectId/roadmap/milestones/:milestoneId` | `{ baseVersion: number }` | `{ removed: milestoneId, version, roadmap, view }` |
| `POST` | `/projects/:projectId/roadmap/milestones/:milestoneId/tasks` | `{ baseVersion: number, id?: string, title: string, description?: string, doneWhen?: string \| null, depends?: string[], afterTaskId?: string \| null }` | `201 { task, version, roadmap, view }` (`id` optional; auto-allocates free `M<m>.<k>` when omitted) |
| `PUT` | `/projects/:projectId/roadmap/milestones/:milestoneId/tasks/order` | `{ baseVersion: number, taskIds: string[] }` | `{ version, roadmap, view }` (`taskIds` must be an exact permutation of `:milestoneId`'s task IDs) |
| `PUT` | `/projects/:projectId/roadmap/tasks/:taskId` | `{ baseVersion: number, title?: string, description?: string, doneWhen?: string \| null, depends?: string[] }` | `{ task, version, roadmap, view }` |
| `DELETE` | `/projects/:projectId/roadmap/tasks/:taskId` | `{ baseVersion: number }` | `{ removed: taskId, version, roadmap, view }` |

*(Router detail: `readBody(req)` applies to `DELETE` bodies just like `POST`/`PUT` — `content-type: application/json` with `{ baseVersion }`.)*

**Settings & Agent sync extensions (M12.4):**
- `PUT /projects/:projectId/settings` accepts optional `baseConfigVersion?: number` (when provided, mismatches reject with `409 config-version-conflict`; omitted stays accepted for existing callers in M12.2–M12.3 and becomes required by the board UI in M12.4) and always increments `configVersion`.
- `POST /projects/:projectId/agents/import` (`{ baseVersion, mode?: 'merge' | 'replace' }`) → `{ version, agents, warning? }`.
- `POST /projects/:projectId/agents/export` (`{ prune?: boolean }`) → `{ exported: string[], removed: string[], warning? }`.

**Mode guard:** Mutating `/projects/:projectId/roadmap/meta`, `/milestones*`, and `/tasks*` while `(record.roadmapSource ?? 'git') !== 'db'` fails with `409 roadmap-source-git` (`'Switch roadmap source to database before editing on the board.'`). `/roadmap/import` and `/roadmap/export` work regardless of active `roadmapSource` so a user can preview/stage `RoadmapDoc` before cutover.

### 8.2 Agent tools (`src/features/roadmap-store/tools.mjs`, M12.2)

Task worker agents **cannot** mutate roadmap definitions directly (preserving the board's governance: workers use `roadmap_status`, `roadmap_claim`, `roadmap_note`, `roadmap_submit`, `roadmap_block`, `roadmap_unblock`, `roadmap_report_qa`; Master proposes roadmap changes via `master_propose_*` confirmed by the human).

One read-only tool is added in `src/features/roadmap-store/tools.mjs`:

| Tool | Parameters | Result text |
|---|---|---|
| `roadmap_export_markdown` | `milestone_id?` (optional string) | Plain-text canonical Markdown of the project's active roadmap (from `RoadmapDoc` when `roadmapSource === 'db'`, or `<baseBranch>:<roadmapPath>` when `'git'`), optionally filtered to one milestone, bounded by `config.toolResultMaxChars`. Lets CLI workflows and agents inspect or sync `ROADMAP.md` cleanly in `'db'` mode. |

Additionally, `renderStatus` in `src/core/tools.mjs` updates its header line when `view.project.roadmapSource === 'db'`:
- Header line 1: `Roadmap: <title> — <repoName> · storage domain (v<roadmapVersion>)`
- Header line 2: `Source: database (version <roadmapVersion>)` (replacing `Base commit: ...`).

### 8.3 Error codes (`src/features/roadmap-store/errors.mjs`)

All codes below are unique across `STATUS_BY_CODE` (`src/core/errors.mjs`) and every feature's `errors.mjs` (enforced by `tests/unit/architecture.test.mjs`):

| Code | HTTP | Owner | When |
|---|---|---|---|
| `roadmap-store-unavailable` | 503 | core `STATUS_BY_CODE` (used by `src/core/store.mjs` `lazyRoadmapTable` + routes) | `dsh_roadmap_board_roadmaps_v1` cannot be opened or read; retryable |
| `roadmap-version-conflict` | 409 | `roadmap-store` | `baseVersion !== currentVersion` on a `RoadmapDoc` write; body includes `{ version, roadmap }` |
| `config-version-conflict` | 409 | `roadmap-store` (or core when shared by settings) | `baseConfigVersion !== (record.configVersion ?? 1)` on source/settings update; body includes `{ configVersion, project }` |
| `roadmap-source-git` | 409 | `roadmap-store` | Roadmap CRUD called while `roadmapSource === 'git'` |
| `roadmap-empty` | 409 | `roadmap-store` | Cutover to `'db'` with `mode: 'existing'`, or export from `'db'`, when no `RoadmapDoc` exists yet |
| `invalid-roadmap-edit` | 400 | `roadmap-store` | Bad ID format, blank/oversized title or description, invalid permutation on reorder, non-boolean/non-integer field, or Markdown round-trip failure |
| `duplicate-roadmap-id` | 409 | `roadmap-store` | Explicit milestone or task `id` is already in `RoadmapDoc`, ledger history, or feedback reservations |
| `task-has-dependents` | 409 | `roadmap-store` | Deleting a task or milestone while another task depends on it; body includes `{ dependents: string[] }` |
| `task-active` | 409 | `roadmap-store` | Deleting a task (or its milestone) while the task is `in_progress`, `blocked`, `review`, or integrating |

Existing reused codes: `unknown-project` (404, core), `unknown-milestone` (404 — move from `milestone-feedback/errors.mjs` to core `STATUS_BY_CODE` in M12.2 since two features share it, per `ARCHITECTURE.md` line 53), `unknown-task` (404, core), `roadmap-invalid` (422, core), `roadmap-missing` (503, core), `no-working-tree` (409, core), `integration-running` (409, core), `agent-conflict` (409, `agents`), `agent-invalid` (422, `agents`), `link-conflict` (409, `agents`).

### 8.4 Client UI & Copy contract (`client/670-roadmap-store.js`, `client/100-copy.js`, M12.3 & M12.4)

- **Source & sync controls (Project settings / toolbar):** Shows current source badge (`Git · <baseBranch>` vs `Database · v<roadmapVersion>`), **Switch to database (import ROADMAP.md)**, **Switch back to Git**, **Import ROADMAP.md**, and **Export ROADMAP.md** (copy / write to `<roadmapPath>`).
- **Board roadmap editor (`roadmapSource === 'db'` only):** **New milestone**, milestone edit/reorder/drop/restore/delete, **New task**, task edit/reorder/delete in the drawer and milestone headers. Every editor form captures `view.project.roadmapVersion` as `baseVersion` when opened; on `409 roadmap-version-conflict`, the UI keeps the user's unsaved draft text, refreshes from `error.roadmap` / SSE, highlights what changed, and offers **Apply on latest** or **Discard**.
- **Copy keys (`client/100-copy.js`, English only):** `roadmapStore.*` (`roadmapStore.source.git`, `roadmapStore.source.db`, `roadmapStore.switchToDb`, `roadmapStore.switchToGit`, `roadmapStore.import`, `roadmapStore.export`, `roadmapStore.exportFile`, `roadmapStore.milestone.new`, `roadmapStore.milestone.edit`, `roadmapStore.milestone.delete`, `roadmapStore.task.new`, `roadmapStore.task.edit`, `roadmapStore.task.delete`, `roadmapStore.conflict.banner`, `roadmapStore.conflict.reapply`, `roadmapStore.agents.import`, `roadmapStore.agents.export`) plus `error.roadmap-store-unavailable`, `error.roadmap-version-conflict`, `error.config-version-conflict`, `error.roadmap-source-git`, `error.roadmap-empty`, `error.invalid-roadmap-edit`, `error.duplicate-roadmap-id`, `error.task-has-dependents`, and `error.task-active`.

---

## 9. Milestone Implementation Breakdown & Verification Matrix

| Task | Scope | Required Tests |
|---|---|---|
| **M12.2** | `ROADMAPS_DOMAIN_SPEC`, `roadmapDocSchema`, `lazyRoadmapTable`, `ProjectRecord` `roadmapSource` + `configVersion`, `src/features/roadmap-store/` (`model`, `markdown`, `service`, `routes`, `tools`, `errors`), kernel `'db'` reader + poll-timer suppression, `DELETE` in `http.mjs`, move shared `unknown-milestone` + `config-version-conflict` + `roadmap-store-unavailable` to core `STATUS_BY_CODE` | `tests/unit/roadmap-store-model.test.mjs`, `tests/unit/roadmap-store-markdown.test.mjs`, `tests/unit/domain-schema.test.mjs` (new schemas), `tests/host/roadmap-store-api.test.mjs` (CRUD, dependency cycles, `409` stale `baseVersion`, restart durability, two-client SSE push, `ROADMAP.md` round-trip on `tests/fixtures/ROADMAP.md` + repo `ROADMAP.md`, `'git' ↔ 'db'` cutover & rollback) |
| **M12.3** | `client/670-roadmap-store.js` + `COPY` keys, DB-mode atomic task creation in `milestone-feedback` (§7.1), DB-mode Master roadmap proposals & Confirm in `master` (§7.2) | `tests/unit/roadmap-store-client.test.mjs`, `tests/host/master-roadmap-db.test.mjs`, `tests/host/feedback-roadmap-db.test.mjs`, live GUI two-tab SSE + `409` conflict + Master Confirm + feedback follow-up QA |
| **M12.4** | `agentDirectoryDocSchema` (`definitions` table in `dsh_roadmap_board_agents_v1`), `baseVersion` agent CRUD + SSE `agentsRevision`, `.agent/agents/*.md` + Codex TOML import/export + M7.4 `agent-links` sync (§7.3), `baseConfigVersion` enforcement in settings UI | `tests/unit/agents-store.test.mjs`, `tests/host/agents-store-sync.test.mjs` (restart persistence, multi-client SSE, `409` stale `baseVersion`, `.agent/agents/*.md` + `.agent/targets/codex/agents/*.toml` export + M7.4 CLI discovery compatibility) |
