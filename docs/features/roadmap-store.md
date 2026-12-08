# roadmap-store — Storage-domain roadmap, project agents, and per-project config

Roadmap tasks: M12.1 (architecture spec & migration contract), M12.2 (roadmap storage domain, versioned API, Markdown import/export), M12.3 (board roadmap editor, Master/feedback cutover), M12.4 (agent definitions and per-project config in storage) · Code: `src/core/roadmap-doc.mjs`, `src/core/roadmap-markdown.mjs`, `src/core/view.mjs`, `src/features/roadmap-store/`, `src/domain.mjs`, `src/core/store.mjs`, `src/core/service.mjs`, `src/features/agents/`, `src/features/master/`, `src/features/milestone-feedback/` · UI: `client/670-roadmap-store.js` · Copy: `roadmapStore.*` and `error.*` keys in `client/100-copy.js` (English only)

Move roadmap definitions, project agent definitions, and per-project configuration from git-polled files to DSH storage domains (**Approach A**): monotonic `version` + `baseVersion` optimistic concurrency (`409` inside `kernel.serialize`), instant multi-client SSE broadcast instead of the 5 s git poll, an explicit per-project `roadmapSource` (`'git' | 'db'`) cutover and rollback, and lossless `ROADMAP.md` / `.agent` import and export.

---

## 1. Architecture and DSH storage constraints

### 1.1 Verified `@deepseek-ai/dsh-storage-domain` mechanics

Read from `packages/storage/storage-domain/src/{index,domain,spec}.ts`, `packages/storage/storage/src/backend.ts`, and the JSON/SQLite backends:

1. **Full-table RAM load at `open`.** `DomainFacility.open(spec)` calls `unit.loadAll()` and validates **every stored record of every declared table** through its zod schema into memory before resolving. `table.get` / `entries` / `size` read synchronously from that memory; returned values are the stored objects and **must never be mutated in place**. A record that fails its schema rejects the whole open with `invalid-record`.
2. **`put` does not validate.** Schema bounds are enforced only at the next `open`. A document that violates its own schema therefore bricks the domain for **every project** on the next Host start, so every write must `parse` its next record first (§3.4).
3. **Zod strips unknown keys** at open, so every persisted field — current or passive legacy — must be declared in `src/domain.mjs` and covered by `tests/unit/domain-schema.test.mjs`.
4. **One write chain per domain; no cross-table or multi-key transaction.** `put` / `delete` / `deleteMany` / `update` queue per open domain, await backend durability, then mutate memory and emit in-process `domain/changed`. Two domains are two chains; a crash between two writes leaves the first durable and the second absent (§1.4).
5. **`per-record` keys are path segments.** The JSON per-record backend requires `/^[a-zA-Z0-9_-]+$/` and rejects any other key. A `projectId` (first 16 hex of a sha256) is valid as-is; composite keys keep the `tupleKey(prefix, tuple)` (`<prefix>_<base64url(JSON)>`) encoding already used in `src/core/store.mjs`.
6. **One open handle per domain name.** A second `open` rejects `already-open`; `closed` and `unknown-state` quarantine a handle. `lazyDomain` already closes and drops poisoned handles so the next call reopens and callers see a retryable 503.
7. **Adding a table keeps the domain version.** Both shipped backends load a declared table that has no records as empty (JSON per-record: no files; SQLite: `CREATE TABLE IF NOT EXISTS`), so `dsh_roadmap_board_agents_v1` can gain a `definitions` table without a version bump.

### 1.2 Per-project atomic aggregate layout

Because a domain loads every declared record into RAM and offers no cross-table transaction:

- **One roadmap document per project** — `RoadmapDoc` in table `roadmaps` of lazy domain `dsh_roadmap_board_roadmaps_v1` (`layout: 'per-record'`, key `projectId`). Reordering milestones or tasks, allocating ids, validating the whole dependency graph, and incrementing `version` happen in **one** `put(projectId, nextDoc)`. No crash or rejection can leave half-reordered tasks, dangling `depends`, or a torn version counter.
- **One agent-directory document per project** — `AgentDirectoryDoc` in the new table `definitions` of the existing lazy domain `dsh_roadmap_board_agents_v1` (key `projectId`). Agent create/update/remove and bulk `.agent` import are one `put` each; `mappings` and `delegations` stay as they are, so existing stores open unchanged.
- **Per-project configuration stays on `ProjectRecord`** — table `projects` of the eager domain `dsh_roadmap_board_v2` (key `projectId`). It already holds `baseBranch`, `roadmapPath`, and `verifyCommand`, and is loaded at boot for `listProjects()` and `BoardView.project`; two optional fields (`roadmapSource`, `configVersion`) are added, so older records validate unchanged (`'git'`, `1`). No cross-domain join is needed to know where a project's roadmap lives.
- **Lazy open.** `dsh_roadmap_board_roadmaps_v1` opens on the first db-mode read, the first roadmap-store route or tool, or a cutover — never at boot. A project on `'git'` never holds a `RoadmapDoc` in RAM. `dsh_roadmap_board_agents_v1` keeps its existing lazy open.

```mermaid
flowchart LR
  subgraph Active["dsh_roadmap_board_v2 (eager)"]
    PR["projects[projectId]<br/>ProjectRecord + roadmapSource + configVersion"]
  end
  subgraph Roadmaps["dsh_roadmap_board_roadmaps_v1 (lazy)"]
    RD["roadmaps[projectId]<br/>RoadmapDoc"]
  end
  subgraph Agents["dsh_roadmap_board_agents_v1 (lazy)"]
    AD["definitions[projectId]<br/>AgentDirectoryDoc"]
    AM["mappings / delegations (unchanged)"]
  end
  K["kernel.serialize(projectId, fn)"] --> PR
  K --> RD
  K --> AD
  K --> SSE["kernel.publish → StreamHub SSE"]
```

### 1.3 Module boundaries, shared code, and the Kernel port

Features may import only `src/core/**` and their own folder, and never each other (`ARCHITECTURE.md`). Four consumers need the same roadmap logic — `roadmap-store` (routes, tools), `master` (M10.3 db proposals), `milestone-feedback` (M6.2 db conversion), and core `view.mjs` (view derivation) — so the pure model lives in **core**, not in the feature folder:

| New core module | Exports | Why core |
|---|---|---|
| `src/core/roadmap-doc.mjs` | `roadmapDocSchema(z)`, `emptyRoadmapDoc(...)`, `normalizeDoc`, `validateDoc(doc, { taskStates })` → `{ errors, warnings }`, `nextMilestoneId(doc, reserved)`, `nextTaskId(doc, milestoneId, reserved)`, `addMilestoneDoc`, `updateMilestoneDoc`, `removeMilestoneDoc`, `reorderMilestones`, `addTaskDoc`, `updateTaskDoc`, `removeTaskDoc`, `reorderTasks`, `dropMilestoneDoc`, `restoreMilestoneDoc`, `applyMasterProposal(doc, kind, payload)` | Used by three features and the view layer; keeps `RoadmapDoc` rules in one place |
| `src/core/roadmap-markdown.mjs` | `importRoadmapMarkdown(text, meta)` → `RoadmapDoc` (throws `roadmap-invalid` with `errors`), `renderRoadmapMarkdown(doc)`, `semanticProjection(doc)`, `sourceInventory(text)` | Same three features plus the export tool |
| `src/core/view.mjs` | `deriveView(parsed, record, { states = fold(record.events, record.checkpoints), missing = false, roadmapVersion = null, docUpdatedAt = null, missingMessage = null })`, `decorateView(view, { states, record, unmerged, roadmapVersion, missingMessage, docUpdatedAt })`, `integrationToken`, `integrationOf`, `targetOf`, `chatLinksOf`, `needsHumanInputOf`, `viewError`, `blankRoadmap`, `lastSeq` | Split out of `src/core/service.mjs` (§3.5) |
| `src/core/atomic-write.mjs` | `atomicWrite(dir, fileName, text)`, `atomicWriteFile(file, text)` | Shared by `agents` (M7.1, unchanged behaviour) and `roadmap-store` export |

**Pure-model signatures** (fixed here so M12.2–M12.4 do not invent shapes):

```js
// src/core/roadmap-doc.mjs
export function emptyRoadmapDoc({ projectId, title, now }) → RoadmapDoc  // version 1, milestones [], preamble '', importedFrom null
export function normalizeDoc(doc) → RoadmapDoc    // trim title/preamble/descriptions and every doneWhen line, '' for absent text, dedupe depends in first-seen order
export function validateDoc(doc, { taskStates = new Map() }) → { errors: [{ code, message, field?, line? }], warnings: string[] }
// taskStates: Map<taskId, 'todo'|'in_progress'|'blocked'|'review'|'done'> from the kernel fold,
// used for the task-active / task-has-dependents delete guards
// codes: duplicate-roadmap-id | unknown-dependency | dependency-cycle | invalid-roadmap-edit | roadmap-invalid (422, duplicate feedbackId)
//        | task-active | task-has-dependents

// src/core/roadmap-markdown.mjs
export function sourceInventory(text) → {
  titleLine: number|null,
  preamble: string,                                  // pre-milestone prose, '' when none
  milestones: [{ id, line }], tasks: [{ id, milestoneId, line }],
  lossHeadings: [{ level, text, line }],             // item 2's (c): headings under which the parser drops content
  doneWhenBullets: [{ taskId, line }],               // all of them → importer rejects a second per task
  feedbackMarkers: [{ id, taskId, milestoneId, line }],
}
export function semanticProjection(doc) → { title, preamble, milestones: [{ id, title, description, dropped, tasks: [{ id, title, description, doneWhen, depends, feedbackId }] }] }
export function importRoadmapMarkdown(text, { projectId, now, source, commit, path, fileHash, title }) → RoadmapDoc
// 422 roadmap-invalid { errors } on any rule of §6.1; `title` fills doc.title when the text has no H1
export function renderRoadmapMarkdown(doc) → string              // §6.2, ends in one "\n"
```

`roadmapDocSchema` and `agentDirectoryDocSchema` are **built** in those core modules and **wired** into domain specs in `src/domain.mjs` (the task's "zod schemas in `src/domain.mjs`"): `src/domain.mjs` remains the single place that declares domains, while `master` and `milestone-feedback` can validate the same shape without importing another feature.

**Feature folder** `src/features/roadmap-store/`: `index.mjs` (`id`, `routes`, `tools`, `extendService`, `errors`), `service.mjs` (orchestration over the Kernel), `routes.mjs`, `tools.mjs`, `errors.mjs`. Registered in `src/features/index.mjs` in sorted position (between `qa-reports` and `start`).

**Kernel port additions** (`src/core/service.mjs`, all documented in `CONTRACTS.md`):

```js
// added to the frozen Kernel object
readRoadmapDoc(projectId): Promise<RoadmapDoc | null>   // built over options.roadmaps; opens the lazy domain on first use
writeRoadmapDoc(projectId, nextDoc): Promise<void>       // parse, then put; the caller already holds serialize()
assertNotIntegrating(projectId, taskId?): void           // today task-scoped (required taskId); CHANGED so an omitted taskId means "any running merge of this project"
assertConfigVersion(record, baseConfigVersion): void     // config-version-conflict
setWatchEnabled(projectId, enabled): void                // sets LiveState.watchEnabled, then arms or clears the git timer
bumpAgentsRevision(projectId): number                    // +1 on the in-memory agentsRevision, returns the new value
feedbackReservations(projectId): Promise<Set<string>>    // conversion.taskId and retiredTaskIds, from options.reservationsOf
```

**Wiring (no circularity).** `createRoadmapService` gains **two** options: `roadmaps` (the lazy table accessor `{ get(projectId), put(projectId, doc), isOpen, close }` from `src/core/store.mjs`; the memory fallback uses the new `memoryRoadmapTable(memoryTable())`, a thin wrapper that maps `put(projectId, doc)` onto the table's `put(key, value)` and answers `isOpen()`/`close()`) and `reservationsOf(projectId)` (async rows; `index.mjs` passes `store.feedback.list`, and the kernel derives the reserved/retired id set). The kernel itself builds `readRoadmapDoc`/`writeRoadmapDoc` from `roadmaps`, so `readRoadmap` needs no injected callback. The facade exposes `serialize(projectId, fn)`, `readRoadmapDoc`, `writeRoadmapDoc`, `republishShown(projectId)`, and `bumpAgentsRevision(projectId)`. After `createRoadmapService` returns, `index.mjs` hands them out: `createFeedbackService({ serialize, roadmaps: { read: service.readRoadmapDoc, write: service.writeRoadmapDoc }, ... })` (both optional, like `agents`' `serialize`: git-mode unit tests that omit them keep the private chain and never touch a document) and `createAgentService({ serialize, revision: service.bumpAgentsRevision, republish: service.republishShown, ... })`. Both services take an optional `serialize`; the private chain remains for unit tests that omit it.

**Lock discipline.** Only a mutating public method of `feedback`/`agents` takes the shared chain (wrapped) and calls its unlocked body. `agents.list`, `agents.directory`, `agents.models`, and `agents.links` are true reads and **never** take the lock, so Master's `proposeAgent` and its appliers (which already hold it) can read freely. `feedback.counts`/`get` are reads; `feedback.list` is **not**: it reconciles prepared conversions (a real write) exactly as today, so it takes the project chain and calls `reconcileUnlocked` inside it. The Master model-map applier for the `master` role goes through `writeMasterModel`, and its port gets `bumpAgentsRevision` from the Kernel, so both the agent and the master-role paths bump the counter. `index.mjs` (`installHost`/`openTable`) is the only wiring root; `src/service.mjs` keeps spreading options.

**Re-entrancy.** A service that already holds the project lock (Master Confirm and its appliers, the roadmap-store routes) must call **unlocked** primitives, never a public method that re-enters `serialize`. The agents service therefore exposes `createUnlocked`/`updateUnlocked`/`removeUnlocked`/`setModelUnlocked` beside its public wrappers, and `master/agent-proposals.mjs` uses those; the feedback service exposes `reconcileUnlocked` for the roadmap-store conversion path. Master Confirm already holds the slot, so it must never call the public `agents.create/update/remove/setModel`. A test confirms an `agent-upsert` and a `model-map` proposal Confirm in both modes without hanging.

**Router:** `src/core/http.mjs` `createRouter` gains `delete: (path, handler) => add('DELETE', path, handler)` (1 line). Route registration must respect the router's overlap rule (a literal segment and a parameter at the same position for the same method throw at startup; `tests/unit/architecture.test.mjs` asserts it) — hence the `order/...` paths in §8.1.

**`ProjectView`** (`BoardView.project`) adds:

```ts
roadmapSource: 'git' | 'db'      // record.roadmapSource ?? 'git'
roadmapVersion: number | null    // RoadmapDoc.version in db mode (0 when missing); null in git mode
configVersion: number            // record.configVersion ?? 1
baseCommit: string | null        // git sha in git mode; null in db mode
```

`BoardView` adds `agentsRevision: number` (§4.2), and `updatedAt` becomes `max(record.updatedAt, doc?.updatedAt ?? 0)` so a roadmap edit is visible as a change.

**Wiring contract summary** — the exact files each task touches:

| Task | Files |
|---|---|
| M12.2 | `src/core/roadmap-doc.mjs`, `src/core/roadmap-markdown.mjs`, `src/core/atomic-write.mjs`, `src/core/view.mjs` (extraction), `src/core/service.mjs` (thin wrapper, port, timer flag), `src/core/http.mjs` (`delete`), `src/core/store.mjs` (+`roadmaps`, `memoryRoadmapTable`, `fromDomain`), `src/core/routes.mjs` + `setProjectSettings` (`baseConfigVersion`, `configVersion`), `src/core/tools.mjs` (`renderStatus` db header), `src/core/errors.mjs` (+`unknown-milestone`, `config-version-conflict`, `roadmap-store-unavailable`, `base-busy`), `src/domain.mjs` (+`roadmapStoreDomainSpec`, `ProjectRecord` fields), `src/features/roadmap-store/*`, `src/features/index.mjs` (+1 entry), `src/features/milestone-feedback/errors.mjs` (delete `unknown-milestone`) and `src/features/master/errors.mjs` (delete `base-busy`; `defineErrors` throws while a core code is still listed in a feature), `index.mjs` (wiring + memory fallback `roadmaps`), `ARCHITECTURE.md` (Kernel member list, extraction/cap note), `CONTRACTS.md`, `SPEC.md` (§9 shape, §10 routes), `tests/unit/architecture.test.mjs` (lower the `src/core/service.mjs` cap) |
| M12.3 | `index.mjs` (pass `serialize` + the `roadmaps` port to `createFeedbackService`), `client/670-roadmap-store.js` (new), `client/100-copy.js`, `client/600-components.js` (small wiring), `client/610-milestone-feedback-ui.js` + `client/410-milestone-feedback-store.js` (linked-in-place answer instead of a Markdown preview), `src/features/milestone-feedback/{service,roadmap,routes}.mjs` (db mode), `src/features/master/{propose,apply,proposals,schema,service}.mjs` (db mode, `resultVersion`/`resultHash`) |
| M12.4 | `src/features/agents/{schema,service,directory,routes,errors}.mjs` (+ unlocked methods, `directory`, `definitions`, `agent-file-conflict`; `directory.mjs` uses `src/core/atomic-write.mjs`), `src/features/master/{agent-proposals,service}.mjs` (`baseAgentVersion`, unlocked appliers, and the `extendService` port that carries `bumpAgentsRevision` for the master-role path), `src/core/store.mjs` (`definitions` in `agentTables`/`lazyAgentTables`), `src/domain.mjs` (+`definitions` table), `index.mjs` (memory fallback `definitions: memoryTable()`, pass `serialize`/`revision`/`republish`), `client/640-agents.js`, `client/100-copy.js`, `SPEC.md` §10.7 (`AgentView`), and the rewrites of the file-first assertions in `tests/host/boot.test.mjs`, `tests/host/api.test.mjs` (`createAgentService({ rootOf })`, `agentTables({ mappings, delegations })`, `hash`-based 409s and `{ removed }`), `tests/unit/agent-service.test.mjs`, `tests/host/master-agents.test.mjs`, and `tests/unit/store.test.mjs` (create persists in `definitions`; export writes `.agent/agents/<name>.md`) |

### 1.4 Consistency across two domains (compensation, not transactions)

Per-record writes are atomic; **flows that touch two domains are ordered and compensated**, never called atomic. Every flow below runs inside one `kernel.serialize(projectId, …)`, so no other write of the project interleaves, and each step is idempotent on retry.

**M6.2 feedback conversion in db mode** (`feedback` domain A, `roadmaps` domain B):

1. `A`: save the draft (`conversion.taskId`, version +1).
2. `B`: write the `RoadmapDoc` with the task carrying `feedbackId`.
3. `A`: mark the item `linked` (version +1).

Recovery: `/reconcile` (also run by `list`) reads the document and decides in this order, mirroring git's `checkPublication`:
1. **More than one task carries `feedbackId === row.id`** → `conflict` with `kind: 'duplicate-marker'`, naming the task ids; never auto-links. `RoadmapDoc` forbids this state (`validateDoc` requires a unique `feedbackId`, §3.3), so it is reachable only for a document written before M12.2.
2. **Exactly one, at `conversion.taskId` under `destinationMilestoneId`** → step 3 only (a crash after 2 never inserts a second task).
3. **Exactly one, but at another task id or milestone** → `conflict` with `kind: 'misplaced-marker'` (the git rule, unchanged).
4. **None, the destination milestone still exists, and the reserved id is free** → steps 2–3.
5. **None and the reserved id is held by an unrelated task** → `conflict` with `kind: 'collision'` (regenerate allocates a new id).
6. **The destination milestone no longer exists and the reserved id is free** → `conflict` with `kind: 'misplaced-marker'` and a message naming the removed milestone; the draft stays cancellable and a new preparation can pick another destination. With the id taken, rule 5 applies.

A crash after step 1 leaves a normal prepared draft. `cancel` mirrors the same order: marker correct → **link instead** (`state: 'linked'` with Prepare's `{ state, feedback, task, feedbackVersion, roadmapVersion }` answer), so a crash after the document write is repaired rather than abandoned; marker present but misplaced or duplicated → `409 feedback-conflict` (fix the roadmap first); no marker → remove the draft, retire the id, and write nothing to the document (insertion and marker are one `put`, so "inserted but unlinked" is unreachable). The error message says "the roadmap is written; the item is linked on the next reconcile" rather than claiming atomicity.

**M10.3 Master Confirm in db mode** (`roadmaps` domain B, `master_proposals` domain A):

1. `B`: write `afterDoc` (`version = baseVersion + 1`).
2. `A`: close the proposal `applied` with `resultVersion` and `resultHash = sha(renderRoadmapMarkdown(afterDoc))`.

Recovery on a retry: if `doc.version === baseVersion + 1` and `sha(render(doc)) === afterHash`, close `applied` without writing again (the existing `alreadyApplied` idea, keyed by version+hash for db mode); if the version moved for another reason → `stale`. A second Confirm of a closed proposal is `proposal-closed`.

**M12.4 agent export** (`definitions` domain A, filesystem): write the files, then `put` the doc with `exportedAt`/`fileHash`es/`version+1`; a crash leaves `syncStatus: 'unsynced'`, and re-running export accepts the bytes it wrote (a file matching the export's own target text, §7.3 item 4), so it is idempotent instead of a false outside-edit conflict. Import is the mirror: read files, then the `definitions` `put` and the idempotent mapping deletes of §7.3 item 6 (document first; a leftover mapping is an ignored orphan cleaned by the next write).

**Agent import `replace`** (tables `definitions` and `mappings` of `dsh_roadmap_board_agents_v1`): document `put` first, then one idempotent `mappings.delete` for every mapping whose agent is not in the new document (§7.3 item 6); a failed delete leaves an ignored orphan, never an agent that lost its model.

**Cutover and rollback** (`roadmaps`/filesystem and `projects`): write the document (or the exported file) **first**, then the `ProjectRecord` source/config update. A crash between them leaves the source unchanged (git) with an orphan document that the next cutover reuses via `mode: 'existing'` or overwrites with `allowOverwrite`; the reverse order could switch a project to `'db'` with no document behind it. Rollback is the same shape: export/commit first, then the record. `POST /roadmap/source` after such a crash is safe when `mode` is omitted; an explicit retry of `mode: 'import'`/`'empty'` must re-read `GET /roadmap` and send the orphan's current `baseVersion` (or a `409 roadmap-version-conflict` names it), so the retry never silently replaces the orphan.

Failure-injection tests for each flow live in the M12 matrix (§9).

---

## 2. Storage domains and zod schemas

### 2.1 Domain constants (`src/core/store.mjs`)

```js
export const ROADMAPS_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_roadmaps_v1', version: 1 })
// unchanged: DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC, FEEDBACK_DOMAIN_SPEC, AGENTS_DOMAIN_SPEC, QA_BLOB_DOMAIN_SPEC
```

`lazyRoadmapTable(opener)` wraps `lazyDomain(opener, 'roadmap-store-unavailable', 'Roadmap storage')` and exposes `{ get(projectId), put(projectId, doc), isOpen(), close() }` over `handle.table('roadmaps')`. `fromDomain(domain, archives, feedbackDomain, agentsDomain, qaBlobDomain, roadmapsDomain)` gains the last opener (positional, documented in `CONTRACTS.md`), closes it with the others, and `openTable`'s memory fallback supplies `memoryRoadmapTable(memoryTable())`.

### 2.2 Roadmap document (`src/core/roadmap-doc.mjs`, wired in `src/domain.mjs`)

Bounds are **validation limits enforced before every `put`**, not a RAM budget: the document cap (≤ 1 MiB rendered) is what keeps a lazy domain's memory bounded (~a few MB per db project), and every write checks it.

```js
export const DOC_BYTES_MAX = 1024 * 1024     // renderRoadmapMarkdown(doc) UTF-8 bytes
export const MILESTONES_MAX = 100
export const TASKS_PER_MILESTONE_MAX = 100
export const TITLE_MAX = 300
export const DESCRIPTION_MAX = 16 * 1024
export const DONE_WHEN_MAX = 8 * 1024
export const DEPENDS_MAX = 50
export const ID_RE = /^M[1-9]\d*(\.[1-9]\d*)?$/
export const TASK_ID_RE = /^M[1-9]\d*\.[1-9]\d*$/

export function roadmapDroppedSchema(z) {
  return z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: z.string().min(1).max(1000) })
}

export function roadmapTaskSchema(z) {
  return z.object({
    id: z.string().regex(TASK_ID_RE),
    title: z.string().min(1).max(TITLE_MAX),
    description: z.string().max(DESCRIPTION_MAX),        // trimmed Markdown, '' when none
    doneWhen: z.string().min(1).max(DONE_WHEN_MAX).nullable(),
    depends: z.array(z.string().regex(TASK_ID_RE)).max(DEPENDS_MAX),
    feedbackId: z.string().min(1).max(200).nullable(),   // preserves <!-- roadmap-feedback:<id> -->
  })
}

export function roadmapMilestoneSchema(z) {
  return z.object({
    id: z.string().regex(/^M[1-9]\d*$/),
    title: z.string().min(1).max(TITLE_MAX),
    description: z.string().max(DESCRIPTION_MAX),        // goal / free text, '' when none
    dropped: roadmapDroppedSchema(z).nullable(),
    tasks: z.array(roadmapTaskSchema(z)).max(TASKS_PER_MILESTONE_MAX), // array order = display and export order
  })
}

export function roadmapDocSchema(z) {
  return z.object({
    projectId: z.string().min(1),
    version: z.number().int().positive(),                // 1 when created, +1 per write
    title: z.string().min(1).max(TITLE_MAX).nullable(),  // H1 without the 'Roadmap: ' prefix
    preamble: z.string().max(DESCRIPTION_MAX),           // prose between the H1 and the first ## M<n>; '' when none
    milestones: z.array(roadmapMilestoneSchema(z)).max(MILESTONES_MAX),
    importedFrom: z.object({
      commit: z.string().nullable(), path: z.string(), fileHash: z.string(), at: z.number().int(),
    }).nullable(),
    updatedAt: z.number().int(),
  })
}
```

`roadmapStoreDomainSpec()` in `src/domain.mjs` declares `dsh_roadmap_board_roadmaps_v1` (`layout: 'per-record'`, table `roadmaps` → `roadmapDocSchema(z)`).

### 2.3 `ProjectRecord` additions (`src/domain.mjs`)

Optional, so every stored record validates unchanged and no domain version bump is needed:

```js
roadmapSource: z.enum(['git', 'db']).optional(),        // undefined → 'git'
configVersion: z.number().int().positive().optional(),  // undefined → 1, +1 on every settings/source write
```

### 2.4 Agent definitions (`src/features/agents/schema.mjs`, wired in `src/domain.mjs`)

`roadmapAgentsDomainSpec()` declares a third table `definitions` beside `mappings` and `delegations` (same domain name and version; §1.1 item 7):

```js
export function agentDefinitionEntrySchema(z) {
  return z.object({
    name: z.string().min(1).max(64),                 // rules in src/core/agent-fields.mjs
    description: z.string().min(1).max(1024),
    body: z.string().min(1).refine(s => Buffer.byteLength(s, 'utf8') <= 16 * 1024, 'body exceeds 16 KiB'),
    extra: z.array(z.string().max(1024)).max(50),    // unmanaged frontmatter lines, verbatim
    fileHash: z.string().nullable(),                 // sha256 of the .agent/agents/<name>.md last imported/exported; null when never on disk
    updatedAt: z.number().int(),
  })
}

export function agentDirectoryDocSchema(z) {
  return z.object({
    projectId: z.string().min(1),
    version: z.number().int().positive(),            // 1 when created/imported, +1 per write
    agents: z.array(agentDefinitionEntrySchema(z)).max(100), // sorted by name
    importedAt: z.number().int().nullable(),
    exportedAt: z.number().int().nullable(),
    updatedAt: z.number().int(),
  })
}
```

`agentTables({ mappings, delegations, definitions })` and `lazyAgentTables` gain `getDirectory(projectId)` / `putDirectory(doc)`. The agents service exposes `directory(projectId)` → `{ version, agents, invalid, syncStatus }`, an **unlocked, never-writing** read (behind `GET /agents` and Master drafting; `list()` keeps returning the array). When no `definitions` document is stored it returns the *derived* projection of `.agent/agents` (valid files, their `fileHash`, invalid files listed) at `version: 0`. The first mutating call materializes that projection and its change in one `put` at `version: 1`; nothing is written by a read. Existing call sites pass the third table from `fromDomain`. `AgentView` (SPEC §10.7) gains `version` (the directory version at which the row was read), `extra`, and `fileHash`; `hash` is removed. The full view is therefore `{ name, description, body, extra, model, status, error, version, fileHash }` plus §10.7's optional `route`/`reason`; §7.3 refers to this one list. `GET /projects/:projectId/agents` answers `{ version, agents, invalid, syncStatus }` (§7.3), and create/update/remove take `baseVersion` instead of `hash`.

### 2.5 BoardView additions

`BoardView.project` = §1.3's `ProjectView`. `BoardView` adds `agentsRevision: number` (in memory, §4.2). `BoardView.updatedAt` = `max(record.updatedAt, doc?.updatedAt ?? 0)`. `Telemetry` (internal) gains `roadmapVersion: number | null`, `docUpdatedAt: number | null`, and `missingMessage: string | null`, so `decorateView` can fill `project.roadmapVersion` and `updatedAt`, and a db-mode missing document can say so (§4.1).

---

## 3. Concurrency, ordering, and validation

### 3.1 One write slot per project

**Rule:** every write that touches `ProjectRecord`, `RoadmapDoc`, the agent `definitions` document, a Master proposal, or a milestone feedback row for a project runs inside **`kernel.serialize(projectId, …)`**. `roadmap-store` adds no second chain.

- `src/features/milestone-feedback/service.mjs` and `src/features/agents/service.mjs` currently own private per-project chains. Both gain an optional `serialize` dependency: when the composition root passes `service.serialize` (from `createRoadmapService`, §1.3), they use it instead of their private chain; when it is omitted (unit tests), the private chain remains, so their existing tests keep working. `index.mjs` passes it, so HTTP routes, Master Confirm, feedback conversions, and agent writes of one project are ordered by one lock.
- **No re-entrancy:** helpers called inside the slot use unlocked primitives. `feedback`/`agents` service methods that are invoked from another feature's slot must expose unlocked internals (e.g. `feedbackService.reconcileUnlocked`) rather than calling `serialize` again, which would deadlock the chain.

### 3.2 Monotonic `version` and `baseVersion` → `409`

| Resource | Version field | Before the first write | Missing / non-integer `baseVersion` | Mismatch |
|---|---|---|---|---|
| `RoadmapDoc` | `doc.version` | `0` (no document) | `400 bad-request` | `409 roadmap-version-conflict`, body `{ version, roadmap }` |
| `ProjectRecord` config | `record.configVersion ?? 1` | `1` | `400 bad-request` where the route requires it (§8.1) | `409 config-version-conflict`, body `{ configVersion }` (the client re-reads the view) |
| `AgentDirectoryDoc` | `doc.version` | `0` (no document) | `400 bad-request` | `409 agent-conflict`, body `{ version, agents }` |

The comparison is against the **stored** value, never a read-time projection. When no document exists only `baseVersion: 0` is accepted, and the first write materializes the derived content (git import, `.agent` files) **and** its change in one `put` at `version: 1`. A client that reads (`GET /roadmap` or `GET /agents` → `version: 0`) then writes with `0` succeeds once; every later write needs the new version.

Inside the slot: read the current value, compare, throw the coded conflict with the latest state in `RoadmapError.details` (nothing written), validate (§3.3, §3.4), build a **new** object with `version: current + 1` and `updatedAt: kernel.now()`, `put`, recompute and `publish`. A no-op source switch is idempotent: when the requested source equals the current one, answer the current state, write nothing, and do not increment `configVersion` (§5.2).

### 3.3 Structural invariants on every `RoadmapDoc` write

Persisted documents are always valid (unlike the forgiving parser on hand-edited files):

- Milestone ids are unique `M<n>`; task ids are unique `<milestone id>.<k>`; no id collides with any other item.
- **Allocation:** auto-allocated ids advance past every id in `doc`, every id in `record.events`/`checkpoints` (`removedTasks`), and every reserved/retired id reported by `feedbackReservations(projectId)` (§1.3), so a new item never inherits old ledger history or collides with a feedback draft.
- Every `depends` id exists in `doc`, is not the task itself, and the graph is acyclic (`validateDoc` reuses the parser's cycle detection rules via a projection).
- **`feedbackId` is unique across the document** (§7.1 relies on it to pick one target); a write or import that would set the same id on two tasks is `422 roadmap-invalid` naming both.
- **Delete a task:** `409 integration-running` when the task is being merged (`assertNotIntegrating(projectId, taskId)`, checked first, matching the kernel's precedence), else `409 task-active` when its ledger state is `in_progress`, `blocked`, or `review`, else `409 task-has-dependents` (body `{ dependents }`) when another task depends on it. A `todo`, `dropped`, or `done` task is removed; ledger history then surfaces in `BoardView.removedTasks` (`orphan-state`) exactly as in git mode.
- **Delete a milestone:** the same checks across all of its tasks, plus `task-has-dependents` for dependencies from other milestones.
- Renaming a milestone or task id is not supported (ids are stable keys, as in git mode); cross-milestone task moves are not part of M12.2 (no route, §8.1).
- **Free text cannot forge structure.** Outside a balanced fence, `title`, `preamble`, `description`, and `doneWhen` must not contain a line that the Markdown format would read as an owning heading or bullet: for `preamble`/`title` any `^ {0,3}#{1,6}\s` line (a preamble has no owning target, so every heading there would be dropped), for descriptions `^ {0,3}#{1,2}\s` and `### M<n>.<k>:`, `- Done when:` / `- Depends:` in any emphasis form, `<!-- roadmap-feedback:` / `<!-- roadmap-dropped:`, or an **unbalanced** fence. Such an edit is `400 invalid-roadmap-edit`. A descriptive `###`/`####` heading, a balanced fence, and an ordinary HTML comment inside a description are content and are allowed (§6.1 accepts exactly the same shapes). The §6.2 self-check runs before every write, so a document can never stop round-tripping.

### 3.4 Schema bounds are enforced before every `put`

`writeRoadmapDoc` and the agent-directory write run `roadmapDocSchema(z).parse(next)` / `agentDirectoryDocSchema(z).parse(next)` before `put`, and the size caps (`DOC_BYTES_MAX`, counts, field lengths) are checked in `validateDoc`/import/export with `422 roadmap-invalid` or `400 invalid-roadmap-edit` (`agent-invalid` for agents). A rejected document never reaches storage, so the next `open` cannot fail with `invalid-record`. Tests write the maximum accepted values, reopen the domain, and assert it opens with the records intact; a document one byte over is refused and nothing is written.

### 3.5 Size ratchet: extract the view layer first

`src/core/service.mjs` is exactly 1,307 lines and `tests/unit/architecture.test.mjs` caps it at 1,307 with "legacy files may only shrink", so M12.2 cannot add the db reader, timer control, and `ProjectView` fields without a plan. M12.2 therefore **first** extracts `src/core/view.mjs` (§1.3) from `service.mjs`: `deriveView`, `decorateView`, `integrationToken`, `integrationOf`, `targetOf`, `chatLinksOf`, `needsHumanInputOf`, `viewError`, `blankRoadmap`, `lastSeq`. `service.mjs` keeps thin wrappers (`viewOf` calls `decorateView(deriveView(...))`), preserves every existing test, and lowers `LEGACY_CAPS['src/core/service.mjs']` in the same commit to the new measured line count. No cap is ever raised.

---

## 4. Multi-client SSE instead of git polling

### 4.1 Reading the roadmap

`readRoadmap(record)` dispatches on `(record.roadmapSource ?? 'git')`:

- **`'git'`** — unchanged (`git.unmergedBranches`, `git.readBaseFile`, `parseRoadmap`).
- **`'db'`** — `readRoadmapDoc(record.projectId)` (the Kernel member built over `options.roadmaps`), zero git file read. It projects `RoadmapDoc` onto `ParsedRoadmap` (`title`, `milestones`, `errors: []`, `feedbackMarkers` from each task's `feedbackId`) and answers `{ parsed, commit: null, missing: false, unmerged, roadmapVersion: doc?.version ?? 0, docUpdatedAt: doc?.updatedAt ?? null }`. Since M13.1 an absent document is a blank board (`milestones: []`, `roadmapVersion: 0`, no `roadmap-missing`); see [onboarding.md](onboarding.md). `git.unmergedBranches` is queried only when the fold has a `done` task with an own branch (M12.2 changes `readRoadmap` to gate it; today it is unconditional), so `mergeable` keeps its meaning without reading `ROADMAP.md`.

`refresh(projectId)` in db mode skips `git.baseHead` and the `pollIntervalMs` throttle: it reads the document from memory (opening the lazy domain once) and publishes. `POST /reload` stays force-refresh and also re-reads a db-mode document from memory; it never touches git in db mode.

**Timer ownership.** `LiveState` gains `watchEnabled: boolean`, `true` for a project on `'git'` and `false` on `'db'`. `subscribe(projectId, fn)` arms the `pollIntervalMs` timer **only when `watchEnabled` is true**; `setWatchEnabled(projectId, enabled)` sets the flag and, when subscribers already exist, arms the timer on `true` or clears it on `false`. Without this, every new board or sidebar viewer would re-arm the git poll in db mode and a db project would publish a full `BoardView` every 5 s forever — the opposite of the goal. A host test opens a subscriber after a cutover and asserts no interval, no `git.baseHead` call, and no periodic publish; switching back re-arms exactly one timer.

**`mergeable` on the write that finishes a task.** M12.2 gates `git.unmergedBranches` on the fold containing a `done` task with an own branch (today it is unconditional), so the fold used for that gate must be the **post-command** one: `commit` reads telemetry before applying commands, and using that pre-command fold would publish the approve that finishes a task with `unmerged: []` and `mergeable: false`, with no 5 s timer (db mode) to repair it. M12.2 therefore `persist` recomputes `unmerged` after the appended events are folded (in db mode always; in git mode only when the previous telemetry was computed before the write) and passes it to `decorateView`. Test: approving a `review` task with its own unmerged branch answers `mergeable: true` in the same response in db mode.

### 4.2 Broadcast

1. Every mutation of `RoadmapDoc`, `ProjectRecord` settings/`roadmapSource`, or a Master proposal ends inside the slot with `kernel.publish(projectId, view)`. `AgentDirectoryDoc` mutations are roadmap-neutral sidecar writes: they call `kernel.republishShown(projectId)` after `bumpAgentsRevision(projectId)`, which republishes the current view with the new `agentsRevision` instead of recomputing every task.
2. `createStreamHub` (`src/core/sse.mjs`) writes `data: <BoardView>\n\n` immediately to every open `GET …/stream?projectId=<id>` connection, so every browser tab, the sidebar tab, and the full board converge without polling.
3. `agentsRevision` is an **in-memory, per-project, monotonic counter**, initialised to `0` on first view (not persisted, so it starts at 0 after a Host restart). It increments via `kernel.bumpAgentsRevision(projectId)` on every agent create/update/remove, every `setModel` (board and Master `model-map`), and every import/export, and is written into the published `shown` view by `publish` (like `viewRevision`); `republishShown` publishes a view whose `agentsRevision` is the current counter, so a subscriber sees the change. The Subagent configuration panel and the Master agent-model row re-fetch `GET …/agents` / `GET …/master` when `view.agentsRevision` differs from the value they loaded. The persisted `AgentDirectoryDoc.version` (from `GET …/agents`) is what editors send as `baseVersion` — the two numbers answer different questions and both are needed.
4. The client already refuses an out-of-order answer in `mutate` (`streamRevision` / `viewRevision`, `client/400-store.js`); `applyView` itself adopts whatever it is given. No client change is needed for roadmap frames beyond that.

---

## 5. Per-project `roadmapSource` (`'git' | 'db'`) cutover and rollback

### 5.1 Defaults and compatibility

Every existing project reads `'git'` (`record.roadmapSource ?? 'git'`); no migration runs on upgrade. In `'git'` mode, `roadmap_*` tools, `POST /reload`, M8 Approve & Merge, M6.2 git publication and M10.3 git commits behave exactly as today.

### 5.2 Cutover (`'git' → 'db'`)

`POST /projects/:projectId/roadmap/source` with `{ source: 'db', baseConfigVersion, mode?, baseVersion?, allowOverwrite? }`, inside the slot:

1. A request naming the **current** source is a no-op decided first: `200` with the current view, no write, no version bump, and no `baseConfigVersion` check (a stale editor is not a conflict when nothing changes). Otherwise `assertNotIntegrating(projectId)` (`409 integration-running`) and `assertConfigVersion(record, baseConfigVersion)` (`409 config-version-conflict`).
2. Modes:
   - `'import'` (default when no `RoadmapDoc` exists): read `<baseBranch>:<roadmapPath>`; `503 roadmap-missing` when unreadable; `422 roadmap-invalid` listing `parsed.errors` (or the import inventory errors, §6.1) so the DB document starts valid. When a document already exists, the request must carry `baseVersion` (`409 roadmap-version-conflict` on mismatch; 0 is accepted only when none exists) and the imported document replaces it with `version: existing.version + 1`, `importedFrom: { commit, path: record.roadmapPath, fileHash: sha(text), at: now() }` (a mode-`'empty'` document has `importedFrom: null`).
   - `'existing'` (default when a document exists): keep it; `409 roadmap-empty` when none exists.
   - `'empty'`: create `{ title: record.repoName, preamble: '', milestones: [], importedFrom: null }` with `version: 1` when none exists. With an existing document and no `allowOverwrite`, answer `409 roadmap-empty` (`A database roadmap already exists; pass allowOverwrite and its baseVersion to replace it.`). An overwrite (`allowOverwrite: true` + matching `baseVersion`) keeps monotonicity: `version: existing.version + 1`, never back to 1.
3. Write the document (if any) through `writeRoadmapDoc` (schema-checked), then update `ProjectRecord`: `roadmapSource: 'db'`, `configVersion: (record.configVersion ?? 1) + 1`, `updatedAt: now()`. `setWatchEnabled(projectId, false)` clears the 5 s git timer.
4. Ledger continuity: `record.events`/`checkpoints` are keyed by task id and untouched, so every status, claim, chat link, QA report, and timeline survives.
5. Recompute the view from the document and publish.

### 5.3 Rollback (`'db' → 'git'`)

`POST /projects/:projectId/roadmap/source` with `{ source: 'git', baseConfigVersion, exportToFile?, commitToBase? }`, inside the slot:

1. A request naming the current source (`'git'`) is a no-op decided first (`200`, current view, no write, no `baseConfigVersion` check); otherwise the `integration-running` / `config-version-conflict` guards.
2. With `exportToFile: true` (implied by `commitToBase: true`), render the document (§6.2) and put it at `<mainWorktreeRoot>/<roadmapPath>` by exactly one of the two paths below; `409 no-working-tree` for a bare repository; `422 roadmap-invalid` when the path escapes the root or crosses a symlink. **Order matters:** with `commitToBase: true` the rendered text is committed first with `commitFileToBase` (`expected: <base head read in the slot>`; the helper's `read-tree`/checkout update is what puts the file on disk), and `atomicWriteFile` is called only when `commitToBase` is false. The helper reports `code: 'busy' | 'moved'`; **both become `409 base-busy`** here (`busy`: dirty tree or a stopped merge/rebase; `moved`: the base tip moved since the slot read), with the helper's reason in the message. Writing first and committing second would always fail `base-busy`, because the file just written is itself a dirty-tree change. A refused commit writes nothing; a refused plain export leaves the previous file untouched. Without `commitToBase` the file stays uncommitted, as M7.1's agent writes do, and `syncStatus`-style reporting names that state instead of pretending it is committed.
3. Update `ProjectRecord` (`roadmapSource: 'git'`, `configVersion + 1`). **The `RoadmapDoc` is never deleted**, so switching back with `mode: 'existing'` loses nothing.
4. `setWatchEnabled(projectId, true)` — the project is on `'git'` again, so the flag stays enabled and `subscribe` decides whether to arm the timer for the viewers that exist. (`false` here would silently stop git polling for the next viewer.) Refresh from `<baseBranch>:<roadmapPath>` and publish.
5. **Rollback UX (M12.3, §8.4):** "Switch back to Git" opens a confirmation that names the consequence ("Git mode shows `<baseBranch>:<roadmapPath>`; database edits stay stored but are not shown until you export them") with a checked-by-default **Export `<roadmapPath>` to the working tree** box and an unchecked **Commit to `<baseBranch>`** box. Copy keys `roadmapStore.rollback.title/body/export/commit/confirm`. No silent data loss, no silent commit.

---

## 6. Lossless `ROADMAP.md` import and export (`src/core/roadmap-markdown.mjs`)

### 6.1 Import

`importRoadmapMarkdown(text, meta)` parses with `parseRoadmap` and additionally runs `sourceInventory(text)` (a small scanner over the same rules: headings and metadata bullets outside code fences/indented code) to detect content the parser would drop:

1. `parsed.errors.length > 0` → `422 roadmap-invalid` with `{ errors }` (ids, dependencies, cycles, legacy ids).
2. `sourceInventory` walks the same headings, fences, and indented-code rules as the parser and records (a) every milestone heading, (b) every task heading, and (c) only the **loss-causing** ATX headings — those under which the parser discards content because it clears the current target. A descriptive `###`/`####` heading inside a description is *content*, not (c), and is preserved by round-trip (§3.3 allows it). The parsed counts must equal (a) and (b), and **no (c) heading may cause dropped content**: a second `# ` heading, a non-milestone `##` heading, a legacy `P` heading, or a `###` task heading the parser ignored (duplicate id, outside a milestone) is `422 roadmap-invalid` naming its line, because every line under such a heading is silently discarded by `parseRoadmap` (it clears the current milestone/task target).
3. `preamble`: the trimmed lines between the first `# ` title line (or byte 0 when the file has no title) and the first `## M<n>` milestone heading, when that region contains **no ATX heading of any level** (blank lines at the edges dropped); it round-trips ahead of the first milestone. `parseRoadmap` itself never reports such a heading — it simply discards the text — so the refusal is the importer's (item 2), never a truncation.
4. Feedback markers: exactly one `<!-- roadmap-feedback:<id> -->` per task maps to `feedbackId`; more than one on a task, or one outside any task (`taskId === null` or `duplicateTaskId` set), is `422 roadmap-invalid` instead of being dropped.
5. Dropped markers, multi-line `doneWhen`, descriptions, and `depends` come from the parser's normalized output.
6. **Duplicate metadata bullets are rejected by `sourceInventory`,** because the parser silently keeps only the first: a task with two `- Done when:` bullets (in any emphasis form) is `422 roadmap-invalid` naming the second line. (Several `- Depends:` bullets are merged by value into one list, which is lossless in meaning; their text is canonicalized into one bullet on export, §6.3.)
7. **Verification, defined so that it is possible.** `parseRoadmap` has no `preamble` field (it discards text before the first milestone), so the check cannot be a plain parser comparison. The import verifies two things over `rendered = renderRoadmapMarkdown(doc)`: `sourceInventory(rendered)` reports no loss-causing heading from item 2's list (c) and exactly `doc.preamble` as pre-milestone prose, and `parseRoadmap(rendered)` yields `errors: []` plus the same title, milestones, tasks, dropped states and feedback ids as `doc`. It also checks the §2.2 size caps. Any difference, any duplicate `Done when` bullet, any heading the parser would drop, or any oversized field is `422 roadmap-invalid` naming the field or line — never silently normalized.

### 6.2 Deterministic export

`renderRoadmapMarkdown(doc)` produces canonical LF UTF-8 ending in one `\n`:

```markdown
# Roadmap: <title>

<preamble (if non-empty)>

## M1: <milestone title>
<!-- roadmap-dropped: YYYY-MM-DD | reason -->
<milestone description (if non-empty)>

### M1.1: <task title>
<task description (if non-empty)>
- Done when: <first line of doneWhen>
  <continuation lines, two spaces>
- Depends: <ids joined by ', ' or '—'>
<!-- roadmap-feedback:<feedbackId> -->
```

Rules: no `# ` heading when `title === null`; one blank line after the title and after `preamble`, and before every `##`/`###` heading except at byte 0; the dropped marker is emitted directly under the milestone heading (before its description) so the parser always reads it in milestone scope; a `null` `doneWhen` omits the bullet (so it reads back `null`); an empty `depends` renders `—`; the feedback marker follows `- Depends:` only when `feedbackId` is non-null. Idempotence: `render(import(render(doc))) === render(doc)` byte for byte, and every export runs the §6.1 item 7 self-check.

### 6.3 Round-trip guarantees and their limits

- `tests/fixtures/ROADMAP.md` and this repository's `ROADMAP.md` import → export with an empty semantic diff and a byte-identical second export.
- Git-mode `ROADMAP.md` files that today carry `orphan-state` (ledger rows for removed tasks) import unchanged; the removed tasks stay in `removedTasks`.
- The parser's existing normalizations are the canonical form: trailing whitespace, `Depends` placeholders (`—`, `-`, `none`) and heading spacing are not preserved verbatim; the spec calls that canonicalization, and §6.1 step 2/6 rejects only content that would be **lost**, not content that is normalized. A file whose bytes differ but whose projection is identical is accepted and its export is canonical.

---

## 7. Transition rules for M6.2, M10.3, and M7.4

### 7.1 M6.2 milestone feedback follow-ups (`src/features/milestone-feedback/`)

| Aspect | `'git'` (unchanged) | `'db'` (M12.3) |
|---|---|---|
| `takenIds` | roadmap tasks + `removedTasks` + prepared `conversion.taskId`s + `retiredTaskIds` | same, from the db view plus `feedbackReservations` |
| Prepare (`POST …/feedback/:id/conversion`) | reserve id, save draft, return Markdown for a manual commit | inside the slot, through the `roadmaps` port (§1.3: `read`/`write`, never a second lock): validate `feedback.version`, allocate `nextTaskId(doc, milestone, reserved)`, step 1 of §1.4 (save draft), then insert the task `{ id, title, description: '', doneWhen: criteria, depends: [], feedbackId: row.id }` into the destination milestone (doc `version + 1`) and mark the item `linked` (`version + 1`, `resolution.targetTaskId`, `baseCommit: null`); answer `{ state: 'linked', feedback, task, feedbackVersion, roadmapVersion }` (the two version counters are both bumped by this flow, so each is named) |
| Reconcile | reads the base branch for the marker | §1.4's ordered rules 1–7: correct marker task → link; misplaced or duplicated → `conflict`; destination milestone gone → `misplaced-marker`; reserved id free → insert then link; unrelated task at the id → `collision`. `cancel` links a correctly published marker, refuses a misplaced/duplicated one, and otherwise retires the id without touching the document |
| Draft created before the switch | manual publish + reconcile | reconcile performs the insert (§1.4); the item keeps its `version` semantics |

### 7.2 M10.3 Master roadmap proposals (`src/features/master/`)

"Propose, never apply without Confirm" holds in both modes.

| Step | `'git'` (unchanged) | `'db'` (M12.3) |
|---|---|---|
| Propose (`master_propose_milestone_*`) | base file + commit/hash pinning, unified diff | inside the slot: `roadmap-invalid`/`proposal-invalid` when no document; `applyMasterProposal(doc, kind, payload)` builds `afterDoc`; `validateDoc` + §6.1 item 7 self-check; `diff = lineDiff(render(doc), render(afterDoc), 'ROADMAP.md (db)')`; store `payload = { source: 'db', kind, baseVersion: doc.version, ... }` with `commitSubject: null`, `fileHash: sha(render(doc))`, `afterHash: sha(render(afterDoc))`, `baseCommit: null` |
| Payload detail | milestone add: `{ milestoneId, title, goal, tasks: [{ title, description?, doneWhen, depends: [ids] }], commitSubject }`; drop: `{ milestoneId, reason, date }`; restore: `{ milestoneId }` | same shape; in db mode `depends` entries are **resolved before storage** (`+N` becomes the new milestone's `M<n>.<N>`, existing ids are validated by `validateDoc`), so a db payload never contains `+N`. The git proposer keeps its current raw payload (`+N` is resolved at render time), which is why the resolution lives in the db branch only |
| Confirm | base commit + file hash must match, commit to the base branch, `base-busy` on a dirty main tree | inside the slot: `record.roadmapSource === 'db'` (else `stale`), `doc.version === payload.baseVersion` (else `stale`), `sha(render(doc)) === fileHash` (else `stale`), recompute `afterDoc` and require `afterHash`, write it, close `applied` with `resultVersion = doc.version + 1`, `resultHash`, `commit: null` (§1.4), then publish. **A dirty main tree never blocks a db Confirm (`base-busy` is not thrown in db mode).** Message: `[Roadmap master] Confirmed: <summary> — applied (roadmap v<resultVersion>).` |
| Mode switch | pending git proposals apply as today | Confirm in db mode of a `payload.source !== 'db'` proposal → `stale` (`Project roadmap source changed since this proposal was drafted.`); the reverse in git mode likewise |
| Recovery | existing `alreadyApplied` by commit | §1.4: `doc.version === baseVersion + 1` and `sha(render(doc)) === afterHash` → close `applied` without writing again |

`master:schema.mjs` adds optional `resultVersion`/`resultHash` (older rows validate unchanged), and `apply.mjs` builds the db message from the closed proposal, not from a value it has to re-derive.

### 7.3 M7.4 project agents and Codex / Claude Code sync (`src/features/agents/`, M12.4)

The `definitions` document becomes authoritative for board agents and for the M7.3 delegation path (`roadmap_delegate`, merged into `main`); the filesystem stays the contract with the CLIs.

1. **Bootstrap (write-only).** Reads never write (§1.3). When `definitions.get(projectId)` is `undefined`, `directory(projectId)` answers the derived projection at `version: 0`: `.agent/agents/*.md` parsed when a main working tree exists (valid files with their `fileHash`, `invalid: [{ name, error }]` for the rest), or `[]` for a bare repository. The **first mutating call** (create/update/remove/import/export) materializes that projection and its change in one `put` at `version: 1` with `importedAt: now()`, leaving invalid files untouched (never imported, never deleted). `invalid` is always derived by scanning the directory, never stored (zod would strip an undeclared field anyway). A bare repository works for list/create/update instead of `not-a-project`; only import/export/link actions require a working tree (`409 no-working-tree`).
2. **CRUD with `baseVersion`.** `POST`/`PUT`/`POST …/remove` take `baseVersion` (0 before the first write), mutate `AgentDirectoryDoc` inside the slot, validate fields with `src/core/agent-fields.mjs`, bump `version`, bump `agentsRevision`, and `republishShown`. A stale `baseVersion` is `409 agent-conflict` with `{ version, agents }`. Editing no longer dirties the main working tree, so M10.4 agent proposals no longer cause `base-busy`; they send `baseAgentVersion` (from `agents.directory(projectId).version`) at draft time and Confirm verifies it (`proposal-stale` on mismatch).
3. **`AgentView` and `GET /agents`.** The canonical field list is §2.4's `AgentView` = `{ name, description, body, extra, model, status, error, version, fileHash }` plus the existing optional `route`/`reason` (SPEC §10.7), sorted by name; the answer is `{ version, agents, invalid, syncStatus, warning? }` where `syncStatus` is `'synced' | 'unsynced' | 'no-worktree'` (compares each `fileHash`/text with `.agent/agents/<name>.md` when a tree exists) and `invalid` lists on-disk files that cannot be imported. M7.1's rule "an invalid file is listed with its error and left unchanged" is preserved through `invalid`; `client/640-agents.js` shows it and disables edit/remove for those names.
4. **Outside edits are never silently overwritten.** Export compares each file with two known texts: the document's `fileHash` and the **text this export would write** for that agent. A file matching either is exportable (the second case is the crash-recovery case: a previous export wrote the bytes but died before the document `put`, so re-running is idempotent and finally records the hash). A file matching neither was edited outside and is `409 agent-file-conflict` with `{ files }` unless the human passes `force: true` after seeing the warning. Import records the new hashes. This replaces M7.1's per-save hash check (writes are DB-first now) and is documented in SPEC §10.7 during M12.4.
5. **Model assignment is DB-based.** `PUT …/agents/:name/model` reads the entry from `directory(projectId)` — the never-writing read, which answers the derived `.agent` projection at `version: 0` before the first write, so a mapping can be assigned on an un-migrated project — never from `readAgent`/`root()`. It writes only the `mappings` row (not `definitions`), bumps `agentsRevision`, republishes. An unknown name is `agent-not-found`, an invalid entry `agent-invalid`. `GET …/models` requires a known project, not a working tree.
6. **Filesystem sync.** `POST …/agents/export` `{ force?: boolean }`: write each agent through `serializeAgent` + `atomicWrite` into `.agent/agents/<name>.md` (preserving `extra`). Export never deletes an **agent Markdown file** under `.agent/agents` — not an `invalid` file, not a hand-written file, not an agent removed from the document (removing one stays a human/git action, so no provenance tracking is needed). The Codex sync after it may still remove **generated** `.agent/targets/codex/agents/*.toml` files, exactly as M7.4 defines. It then runs `syncCodexAgents(root)` to regenerate `.agent/targets/codex/agents/<name>.toml` (hand-written TOML files without `GENERATED_HEADER` are kept and reported as `warning`, exactly as M7.4 specifies), then record `exportedAt`/`fileHash`/`version + 1`. `POST …/agents/import` `{ baseVersion, mode?: 'merge' | 'replace' }` — `listAgents(root)`; any invalid file is `422 agent-invalid` naming it; then one `put` with `version + 1`, `importedAt`, the new `fileHash`es, and `syncCodexAgents(root)`; the answer is `{ version, agents, invalid, syncStatus, counts: { added, updated, removed, kept }, warning? }` (`warning` carries the Codex-copy note the agents service already returns). The two modes are defined exactly:
   - **`'merge'` (default):** every disk agent is upserted by name into the document (same name → the file wins, `updated`; new name → `added`). Document agents with no file are **kept** (`kept`) — a hand-deleted file does not silently delete board work. Nothing is written to disk.
   - **`'replace'`:** the document becomes exactly the disk agents (valid ones): file entries are upserted, and every document agent with no file is **removed from the document** (`removed`). Files are never deleted.
   - **Write order and recovery for `replace`** (two tables, so not a transaction): (1) one `definitions` `put` with the new document, then (2) one idempotent `mappings.delete` per removed agent, then (3) the Codex sync. The document write is the commit point: if it fails, nothing else runs and the import is retried whole. If a mapping delete fails, the import still succeeds (the document is authoritative) and answers `warning`. The sweep is defined as **"delete every mapping whose agent is not in the new document"**, not only the ones removed by this call, so any orphan left by an earlier crash (or an out-of-band file removal) is cleaned by the next successful import; until then the row is ignored, because `list` maps only agents present in the document. This deliberately reverses M7.1's mapping-first order: a crash after the document write leaves at worst a harmless ignored row, never a listed agent that lost its model.
   - Both modes are one `definitions` `put` (plus idempotent mapping deletes and the Codex sync) inside the slot; a stale `baseVersion` is `409 agent-conflict` and writes nothing.
7. **Link action.** `POST /projects/:projectId/agent-links` exports the document first, then creates the four relative links (`.claude/agents → ../.agent/agents`, `.codex/agents → ../.agent/targets/codex/agents`, `.agents/skills → ../.agent/skills`, `.claude/skills → ../.agent/skills`), stopping with `409 link-conflict` before changing any link if a path conflicts. Committed links keep M7.4 discovery working in fresh clones and worktrees; the docs never claim the board commits them.

---

## 8. HTTP API, agent tools, error codes, and client contract

### 8.1 Routes (`src/features/roadmap-store/routes.mjs`, M12.2)

The board's toolbar **Add** button creates milestones and tasks without the Master: [quick-create.md](quick-create.md).

JSON only (`content-type: application/json`, including `{}` and `DELETE` bodies) behind the Host auth guard. **Every mutating roadmap-document route answers the published `BoardView` at the top level with an extra `roadmap` key** (the new `RoadmapDoc`), and the create/delete routes add `milestone`/`task`/`removed`. `POST /roadmap/export-file` is the one exception (it is a file/commit action): it answers `{ path, bytes, commit, view }` and is not passed to `mutate()`. That is deliberate: the board's `mutate()` passes the whole answer to `applyView()` (`client/400-store.js`), so a wrapper like `{ version, roadmap, view }` would replace the board with a payload that has no `project` or `milestones`; top-level views keep the stream/revision guard working unchanged, and `view.project.roadmapVersion` carries the version. Every route is registered with the non-overlapping `order/...` paths (§1.3):

| Method | Path | Body / query | Answer |
|---|---|---|---|
| GET | `/projects/:projectId/roadmap` | — | `{ source, version, roadmap: RoadmapDoc \| null }` (`version: 0` when `null`); read-only, never given to `mutate()` |
| POST | `/projects/:projectId/roadmap/source` | `{ source, baseConfigVersion, mode?, baseVersion?, allowOverwrite?, exportToFile?, commitToBase? }` | `BoardView & { roadmap }` (the source and `configVersion` are in `view.project`; no-op returns the current view and writes nothing) |
| POST | `/projects/:projectId/roadmap/import` | `{ baseVersion, from?: 'git'\|'worktree'\|'markdown', markdown? }` | `BoardView & { roadmap }`. `from` defaults to `'git'`; `'worktree'` reads `<mainRoot>/<roadmapPath>`; `'markdown'` parses the body. `importedFrom` is set as `{ commit: <base head>, path, fileHash, at }` for `'git'`, `{ commit: null, path, fileHash, at }` for `'worktree'`, and `null` for `'markdown'` (a request body is not a repository file); `baseVersion` 0 only when no document exists |
| GET | `/projects/:projectId/roadmap/export` | `?source=db\|git` | `{ markdown, version: number\|null, filename }` |
| POST | `/projects/:projectId/roadmap/export-file` | `{ commitToBase?: boolean }` | `{ path, bytes, commit: string\|null, view }` (not a `mutate()` answer; the board uses `POST /reload`). Same order and codes as §5.3 step 2: with `commitToBase` commit first via `commitFileToBase` (`busy`/`moved` → `409 base-busy`), otherwise `atomicWriteFile`; `409 no-working-tree`, `422 roadmap-invalid` on an escaping path |
| PUT | `/projects/:projectId/roadmap/meta` | `{ baseVersion, title: string\|null, preamble? }` | `BoardView & { roadmap }` |
| POST | `/projects/:projectId/roadmap/milestones` | `{ baseVersion, id?, title, description?, afterMilestoneId?: string\|null }` | `201 BoardView & { roadmap, milestone }` (`id` optional; appends when `afterMilestoneId` is omitted, prepends when `null`) |
| PUT | `/projects/:projectId/roadmap/order/milestones` | `{ baseVersion, milestoneIds }` | `BoardView & { roadmap }` (exact permutation) |
| PUT | `/projects/:projectId/roadmap/milestones/:milestoneId` | `{ baseVersion, title?, description?, dropped?: { date?, reason } \| null }` | `BoardView & { roadmap, milestone }` (`dropped: null` restores; a drop date defaults to the host local day) |
| DELETE | `/projects/:projectId/roadmap/milestones/:milestoneId` | `{ baseVersion }` | `BoardView & { roadmap, removed }` |
| POST | `/projects/:projectId/roadmap/milestones/:milestoneId/tasks` | `{ baseVersion, id?, title, description?, doneWhen?: string\|null, depends?, afterTaskId?: string\|null }` | `201 BoardView & { roadmap, task }` (`id` optional; auto-allocates the next free `M<m>.<k>`) |
| PUT | `/projects/:projectId/roadmap/order/milestones/:milestoneId/tasks` | `{ baseVersion, taskIds }` | `BoardView & { roadmap }` (exact permutation of that milestone's tasks) |
| PUT | `/projects/:projectId/roadmap/tasks/:taskId` | `{ baseVersion, title?, description?, doneWhen?: string\|null, depends? }` | `BoardView & { roadmap, task }` |
| DELETE | `/projects/:projectId/roadmap/tasks/:taskId` | `{ baseVersion }` | `BoardView & { roadmap, removed }` |

Mode guard: `/roadmap/meta`, `/milestones*`, `/order/*`, and `/tasks*` answer `409 roadmap-source-git` while the project is on `'git'`; import and export work in both modes so a document can be staged before cutover.

Settings and agents (M12.4): `PUT /projects/:projectId/settings` accepts optional `baseConfigVersion` (mismatch → `409 config-version-conflict`) and always increments `configVersion` (M12.2 changes `src/core/routes.mjs` and `setProjectSettings`; the board UI starts sending `baseConfigVersion` in M12.3/M12.4); `/agents/import` and `/agents/export` as in §7.3; `GET /agents` and the agent CRUD bodies as in §2.4/§7.3.

### 8.2 Agent tools (`src/features/roadmap-store/tools.mjs`, M12.2)

Task workers keep their existing tools and still cannot edit roadmap definitions; the Master keeps `master_propose_*` + human Confirm. One read-only tool is added:

| Tool | Parameters | Result text |
|---|---|---|
| `roadmap_export_markdown` | `milestone_id?` | Canonical Markdown of the active roadmap (db document in db mode, `<baseBranch>:<roadmapPath>` in git mode), optionally one milestone. It is a **bounded preview**: `toolResultMaxChars` (default 6,000) truncates it, so the lossless export is `GET …/roadmap/export` / `export-file`, not this tool. |

`src/core/tools.mjs` `renderStatus` uses `view.project.roadmapSource`: in db mode the first line becomes `Roadmap: <title> — <repoName> · database (v<roadmapVersion>)` and the base-commit line becomes `Source: database, version <roadmapVersion>`; git mode is unchanged.

### 8.3 Error codes

`STATUS_BY_CODE` (core) gains the codes two or more owners throw, per `ARCHITECTURE.md`: `roadmap-store-unavailable` (503, thrown by `src/core/store.mjs`), `config-version-conflict` (409, core settings route and the feature), `unknown-milestone` (404, moved from `milestone-feedback/errors.mjs` because `roadmap-store` and `milestone-feedback` both throw it), and `base-busy` (409, moved from `master/errors.mjs`: `master` and `roadmap-store` both throw it, and the core settings/export routes may too). Adding `base-busy` to a feature's `defineErrors` while it is a core code throws at startup (`defineErrors` asserts uniqueness), so `src/features/master/errors.mjs` must drop it in the same change. The feature's `errors.mjs` defines the rest:

| Code | HTTP | When |
|---|---|---|
| `roadmap-version-conflict` | 409 | `baseVersion` ≠ the document version; body `{ version, roadmap }` |
| `roadmap-source-git` | 409 | Roadmap CRUD while the project is on `'git'` |
| `roadmap-empty` | 409 | `mode: 'existing'`, `mode: 'empty'` with an existing document and no `allowOverwrite`, or an export with no document |
| `invalid-roadmap-edit` | 400 | Bad field/ID/permutation/oversized value, or a self-check failure |
| `duplicate-roadmap-id` | 409 | An explicit id already in the document, the ledger, or a feedback reservation |
| `task-has-dependents` | 409 | A delete with dependents; body `{ dependents }` |
| `task-active` | 409 | A delete of a task whose state is `in_progress`, `blocked`, or `review` (an active merge is `integration-running`, checked first) |

Reused: `unknown-project`, `unknown-task`, `unknown-milestone`, `roadmap-invalid`, `roadmap-missing`, `no-working-tree`, `integration-running`, `base-busy` (now core), `agent-conflict`, `agent-invalid`, `agent-file-conflict` (409, new in `agents`), `link-conflict`.

### 8.4 Client contract (`client/670-roadmap-store.js`, `client/100-copy.js`)

- **Source badge and switch:** `Git · <baseBranch>` or `Database · v<roadmapVersion>`; actions **Switch to database (import ROADMAP.md)**, **Switch back to Git** (the §5.3 confirmation), **Import ROADMAP.md**, **Export** (copy text, or write to `<roadmapPath>`).
- **Editor (db mode only):** new/edit/delete/reorder milestones and tasks, drop/restore, edit the title and preamble. Each form captures `view.project.roadmapVersion` as `baseVersion`. When a mutation's answer is replaced by a newer SSE frame, `mutate()` returns that frame (no `roadmap` key); the title/preamble form — the only one that needs the full document — then re-reads `GET /roadmap` before saving, so it always edits on a known version. On `409 roadmap-version-conflict` it keeps the draft, refreshes from **`error.details.roadmap` / `error.details.version`** (`BoardError.details` holds the whole body, as `410-milestone-feedback-store.js` already does for `details.feedback`), marks what changed, and offers **Apply on latest** or **Discard**.
- **Agents (M12.4):** `client/640-agents.js` moves from `hash` to the `version` returned by `GET /agents`: create, edit, and remove send the `version` returned by the last `GET /agents` — `0` until the first write (no stored document yet), then the stored version; `agent-conflict` re-reads the list and offers the current content; `invalid` entries are listed with their error and no edit/remove, as today.
- **Copy (`client/100-copy.js`, English only):** `roadmapStore.*` (`source.git`, `source.db`, `switchToDb`, `switchToGit`, `import`, `export`, `exportFile`, `rollback.title`, `rollback.body`, `rollback.export`, `rollback.commit`, `rollback.confirm`, `milestone.new/edit/delete`, `task.new/edit/delete`, `order.up/down`, `conflict.banner`, `conflict.reapply`, `agents.import`, `agents.export`) plus `error.roadmap-store-unavailable`, `error.roadmap-version-conflict`, `error.config-version-conflict`, `error.roadmap-source-git`, `error.roadmap-empty`, `error.invalid-roadmap-edit`, `error.duplicate-roadmap-id`, `error.task-has-dependents`, `error.task-active`, `error.agent-file-conflict`.

---

## 9. Implementation matrix and verification

| Task | Scope | Required tests |
|---|---|---|
| M12.2 | core `roadmap-doc` / `roadmap-markdown` / `view` extraction + `atomic-write`; `ROADMAPS_DOMAIN_SPEC`; `ProjectRecord` fields; feature `roadmap-store`; Kernel port; db reader, `missingMessage`, `roadmapVersion`, `mergeable` fix; timer suppression; `delete` router; `unknown-milestone`/`config-version-conflict`/`roadmap-store-unavailable`/`base-busy` in core; `service.mjs` cap lowered | `tests/unit/roadmap-doc.test.mjs`, `tests/unit/roadmap-markdown.test.mjs` (fixture + this repo's ROADMAP.md, duplicate `Done when` and preamble-heading rejection, lost-content rejection, preamble round-trip, idempotence), `tests/unit/view.test.mjs`, `tests/unit/domain-schema.test.mjs` (+max values reopen), `tests/host/roadmap-store-api.test.mjs` (CRUD, cycles, `409` stale `baseVersion` per resource, delete guards, restart durability, two-client SSE, cutover/rollback, `mergeable` after approval, crash compensation for both flows, no timer and no `git.baseHead` after a db subscriber opens) |
| M12.3 | `client/670-roadmap-store.js` + copy, `client/610-milestone-feedback-ui.js`/`client/410-milestone-feedback-store.js` (linked-in-place answer), db-mode feedback conversion, db-mode Master proposals/Confirm with `resultVersion`/`resultHash` | `tests/unit/roadmap-store-client.test.mjs` (draft kept on 409 via `error.details`; answers applied as top-level views), `tests/host/feedback-roadmap-db.test.mjs` (conversion; reconcile-on-list on the project slot; crash compensation; and failure injection for each §1.4 rule: duplicate `feedbackId` → `duplicate-marker`, marker on another task or milestone → `misplaced-marker`, destination milestone removed, unrelated task at the reserved id → `collision`, cancel after the document write → linked), `tests/host/master-roadmap-db.test.mjs` (`+N`, version pinning, dirty tree ignored, compensation, `resultVersion`, and an `agent-upsert` plus a `model-map` Confirm that completes without hanging), live GUI: two tabs in sync, 409 recovery, Master Confirm, feedback follow-up, rollback with export |
| M12.4 | `definitions` table + `agents/schema.mjs`; `baseVersion` CRUD with unlocked methods, `agentsRevision`; `.agent` import/export, Codex TOML, links; model routes on the document; `master/agent-proposals.mjs` `baseAgentVersion`; memory fallback and the file-first test rewrites | `tests/unit/agents-store.test.mjs`, `tests/host/agents-store-sync.test.mjs` (restart persistence, SSE across clients, `409` stale `baseVersion`, outside-edit refusal, import `merge` vs `replace` counts and mapping cleanup, export-crash-then-rerun without a conflict, model assignment before the first write, model-map bump, exported `.agent/agents/*.md` + TOML discovered by the M7.4 CLI check), plus the updated `boot`/`api`/`agent-service`/`master-agents`/`store` tests |

---

## 10. M12.2 implementation notes

- **Facade methods** (`src/features/roadmap-store/service.mjs`): `roadmapDocument`, `roadmapSetSource`, `roadmapImport`, `roadmapExport`, `roadmapExportFile`, `roadmapSetMeta`, `roadmapAddMilestone`, `roadmapUpdateMilestone`, `roadmapRemoveMilestone`, `roadmapOrderMilestones`, `roadmapAddTask`, `roadmapUpdateTask`, `roadmapRemoveTask`, `roadmapOrderTasks`. Every write runs `validateDoc` with `markdownCompat: false` (free Markdown plus structure, dependency, and count caps) and the `DOC_BYTES_MAX` byte cap before `writeRoadmapDoc`. Dependency errors (`unknown-dependency`, `dependency-cycle`) answer `400 invalid-roadmap-edit` with the detailed list in `errors`.
- **Extra core module** `src/core/roadmap-text.mjs`: text normalization and the "free text cannot forge structure" checks, split out so `roadmap-doc.mjs` stays under 600 lines.
- **Git-source export** (`GET …/roadmap/export?source=git`, and `roadmap_export_markdown` in git mode) answers the base-branch file text as stored, not a re-render.
- **Import strictness beyond §6.1:** stray `roadmap-dropped` markers (inside a task, or a second one on a milestone) are refused instead of ignored, and text above the H1 is kept as preamble.
- **`git.unmergedBranches`** is asked only when the fold holds a `done` task on its own branch, in both modes; `persist` asks again after a write that creates such a task, so an approval answers `mergeable` correctly.
- **Deferred to M12.3:** `applyMasterProposal`, client UI, db-mode Master/feedback flows.
- **Parse before put:** `createRoadmapService` takes `parseRoadmapDoc` (built by `roadmapDocParser()` in `src/domain.mjs`, passed by `index.mjs`); core never loads zod itself. Without it (unit tests) the kernel writes the `validateDoc`-checked document as is.
- **Export answers** carry `warnings` when `commitToBase` committed but could not update the main checkout.
- **Known limits (deferred):** `POST …/roadmap/import` with `from: 'markdown'` is bounded by the 64 KiB request body limit (larger files import `from: 'git'` or `'worktree'`); db-mode `refresh` publishes on every call (no throttle); `atomicWrite` does not keep the previous file mode, and a plain export overwrites uncommitted local edits of `ROADMAP.md`; the core pure model throws the feature codes `invalid-roadmap-edit`, `duplicate-roadmap-id`, `task-active`, `task-has-dependents` with their statuses, to move to core `STATUS_BY_CODE` when M12.3 shares them.

---

## 11. M12.3 implementation notes

- **Board editor** (`client/670-roadmap-store.js`): a toolbar button (document glyph; full board only) opens a modal with the source badge, **Switch to database (import ROADMAP.md)**, **Switch back to Git** (the §5.3 confirmation: export checked, commit unchecked), **Import ROADMAP.md** (two-click, replaces the stored document from `<baseBranch>:<roadmapPath>`), **Copy Markdown**, **Write `<roadmapPath>`**, and in db mode the editor: title/introduction, new/edit/drop/restore/delete/reorder milestones, new/edit/delete/reorder tasks. The open panel re-reads `GET /roadmap` whenever `view.project.roadmapVersion` changes (an SSE frame from any tab), so every tab converges. Forms capture the document version at open; on `409 roadmap-version-conflict` the draft stays, the panel adopts `error.details.roadmap`, names the fields that changed (or that the item was removed), and offers **Apply on latest** (resends with `details.version`) or **Discard**. Escape inside a form closes only that form. The Kanban header shows `Database · v<n>` instead of `<base> @ <commit>` in db mode.
- **Master** (`src/features/master/db-roadmap.mjs`): `applyMasterProposal(doc, kind, payload)` lives in the master feature (not core) because only Master uses it. db drafts store `{ source: 'db', baseVersion, milestoneId, … }` with `+N` resolved, `fileHash`/`afterHash` over the rendered Markdown, and a diff labelled `ROADMAP.md (db)`. Confirm checks source, version and hash, writes through `kernel.writeRoadmapDoc`, and closes with `resultVersion`/`resultHash` (optional fields in `masterProposalSchema`); the card shows `Applied to the database roadmap (v<n>)`. A proposal drafted in the other mode is `stale`.
- **Feedback** (`src/features/milestone-feedback/stored.mjs`): `createFeedbackService` takes optional `serialize` (the kernel slot) and `roadmaps: { read, write, publish }`; `index.mjs` passes both. In db mode Prepare verifies the inserted document first, then saves the draft, writes the task, and links (answer `{ state: 'linked', feedback, task, feedbackVersion, roadmapVersion }`); Regenerate and a retried Prepare finish the same way. The inbox shows "Added M<n>.<k> to the roadmap" and the db wording on the convert form.

---

## 12. M12.4 implementation notes

- **Files:** `src/features/agents/schema.mjs` (zod builders, wired as table `definitions` in `roadmapAgentsDomainSpec` plus `agentDirectoryParser()` in `src/domain.mjs`), `directory-doc.mjs` (pure model: derived directory, next version, sync status, `merge`/`replace`), `sync.mjs` (export, import, links on the write slot), `service.mjs` (CRUD, models, delegation over the stored document). `src/core/store.mjs` `agentTables`/`lazyAgentTables` gain `getDirectory`/`putDirectory` (key `projectId`); `index.mjs` passes `serialize`, `revision`, `republish`, `parseDirectory` and the memory `definitions` table.
- **Per-project config** stays on `ProjectRecord` (`baseBranch`, `roadmapPath`, `verifyCommand`, `roadmapSource`, `configVersion`, M12.2). M12.4 adds the client side: the settings form sends the `configVersion` it was opened at as `baseConfigVersion`, and on `409 config-version-conflict` resets to the current settings (from the stream) and pins the new version. The route keeps `baseConfigVersion` optional for older clients.
- **`list()` vs `GET /agents`:** `list()` keeps returning one array (stored agents plus invalid on-disk files as `status: 'invalid'` rows, which the Master's `master_list_agents` and the roster filter read); `GET /agents` returns that array as `agents` plus `version`, `invalid`, `syncStatus`.
- **`syncStatus`** compares content, not bytes: `synced` when every stored agent has a valid file with the same description, body and extra lines, and there is no other valid file. Invalid files never count.
- **Export decision per agent:** a file that already says what the entry says is kept and its hash recorded (no rewrite of a hand-formatted file); a missing file, or one whose hash equals the recorded `fileHash` or the export's own target text, is written; anything else is an outside edit (`agent-file-conflict`, nothing written) unless `force`.
- **Bare repositories:** reads, CRUD and model mapping work (derived directory `[]`, `syncStatus: 'no-worktree'`); import, export and links answer `409 no-working-tree` (was `not-a-project` 400).
- **Master (M10.4):** drafts pin `baseAgentVersion` from `agents.directory()`; Confirm applies through `createUnlocked`/`updateUnlocked`/`removeUnlocked`/`setModelUnlocked` on the kernel slot, and `agent-conflict` makes the proposal stale. A pending proposal drafted before M12.4 (hash payload) is stale on Confirm. Master-role model changes bump `agentsRevision`.
- **Client:** `client/640-agents.js` sends `baseVersion`, refreshes on `agent-conflict` from `details.agents`, re-reads when `view.agentsRevision` moves, and adds the **Files in .agent/agents** section (status, Import, Export, Overwrite on conflict).
- **Behaviour change (cutover note):** creating or editing an agent on the board no longer writes `.agent/agents`; run **Export** (or **Create links**, which exports first) to update the files the CLIs read. Existing files are picked up automatically as the derived directory until the first board write materializes them. A file with more than 50 unmanaged frontmatter lines, or one longer than 1024 characters, is now listed as invalid (the stored directory cannot hold it), so the next Codex sync drops its generated TOML until the file is trimmed.
- **Deferred (review minors):** an export or link action bumps `version` even when no file changed (pending Master agent proposals go stale); model catalog checks run while holding the project write slot; a `.agent`/`.agent/agents` that is a link makes reads fail with `agent-invalid` (pre-existing).
- **Tests:** `tests/unit/agents-store.test.mjs`, `tests/unit/agents-store-client.test.mjs`, `tests/host/agents-store-sync.test.mjs`, plus the rewritten `agent-service`, `delegate-agents`, `master-agents` (unit and host), `boot`, `api` and `domain-schema` tests.
