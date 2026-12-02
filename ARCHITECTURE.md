# ARCHITECTURE — how this code base is organised, and the rules for changing it

**Binding for every human and agent.** `tests/unit/architecture.test.mjs` enforces the rules marked 🔒; reviewers enforce the rest.

## Why this structure

Before this structure, every feature edited the same few shared files: one HTTP `if/else` chain (`src/api.mjs`), one 1,700-line service closure, one 6,000-line `client.js`, one error list, and the copy in four places. Every pair of parallel task branches collided in those files. The structure below makes a new feature **add files** instead of editing shared ones.

```mermaid
flowchart TD
  subgraph roots["Composition roots (wiring only)"]
    IDX[index.mjs]
    API[src/api.mjs]
    TOOLS[src/tools.mjs]
    SVC[src/service.mjs]
    DOM[src/domain.mjs]
  end
  REG[src/features/index.mjs<br/>feature registry]
  subgraph features["src/features/&lt;id&gt;/"]
    F1[integration]
    F2[qa-reports]
    F3[master]
    F4[...]
  end
  subgraph core["src/core/ (kernel)"]
    K[service.mjs: Kernel]
    H[http.mjs router · tool-kit.mjs · errors.mjs]
    L[ledger · parser · git · store]
  end
  roots --> REG --> features
  roots --> core
  features --> core
```

## Layers 🔒

| Layer | Path | May import |
|---|---|---|
| Kernel | `src/core/**` | only `src/core/**` |
| Feature | `src/features/<id>/**` | `src/core/**` and its own folder |
| Composition roots | `index.mjs`, `src/api.mjs`, `src/tools.mjs`, `src/service.mjs`, `src/domain.mjs`, `src/features/index.mjs` | anything |

- A feature **never** imports another feature. To share behaviour, put it in core (when the kernel needs it) or pass it in through the deps a composition root hands over.
- Core **never** imports a feature. When the kernel needs feature behaviour, the feature extends the kernel (see below), not the other way round.
- JSDoc `import('…')` types are allowed in any direction; only runtime imports count.

## The kernel (`src/core/`)

- `service.mjs` owns projects, the ledger fold, views, the project write chain, and the task lifecycle (claim, note, submit, block, approve, feedback, release, reopen, integration state). It exposes a frozen **`Kernel`** port to features: `requireRecord`, `serialize`, `commit`, `readRoadmap`, `viewOf`, `publish`, `republishShown`, `projectForCwd`, `ownTaskOf`, `findTask`, `refresh`, `table`, `config`, `now`, `logger`, and (M12.2) `readRoadmapDoc`, `writeRoadmapDoc`, `assertNotIntegrating`, `assertConfigVersion`, `setWatchEnabled`, `bumpAgentsRevision`, `feedbackReservations`. View derivation lives in `view.mjs`; the pure roadmap document model in `roadmap-doc.mjs`, `roadmap-text.mjs` and `roadmap-markdown.mjs`.
- Features **write only inside `kernel.serialize(projectId, …)`**, so a project's writes stay ordered. A feature that appends ledger events uses `kernel.commit(projectId, commands, beforePersist)`: one serialized validation, the feature's own roadmap guard, then the write (`src/features/manual-completion/`).
- `http.mjs` is the router plus request helpers (`readBody`, `requiredString`, `optionalString`, `requiredQuery`, `required`, `BOARD_ACTOR`). `routes.mjs` holds the core routes. `sse.mjs` holds the live stream.
- `tool-kit.mjs` is the shared tool wrapper (`run`, `requireString`, `output`, `clampText`, `renderError`). `tools.mjs` holds the core `roadmap_*` tools.
- `errors.mjs` defines `RoadmapError`, `STATUS_BY_CODE` (only codes the kernel throws or that more than one feature shares), and `defineErrors`.

## Feature modules (`src/features/<id>/`)

A feature folder is named by its kebab-case id. Its `index.mjs` is the **descriptor**, and every hook is optional:

```js
// src/features/<id>/index.mjs
export const id = '<id>'                              // 🔒 equals the folder name
export { routes } from './routes.mjs'                 // (router, deps) => void
export { tools } from './tools.mjs'                   // (kit) => ToolDefinition[]
export { extendService } from './service.mjs'         // (kernel, deps) => { ...methods, close? }
export { errors } from './errors.mjs'                 // { 'code': httpStatus }
```

| Hook | Who calls it | Rule |
|---|---|---|
| `routes(router, deps)` | `src/api.mjs` | `router.get/post/put('/path/:param', handler)`. Never add a branch to a dispatch chain. 🔒 one owner per method + path |
| `tools(kit)` | `src/tools.mjs` | Return tool definitions built with `kit.run`, `kit.requireString`, `kit.output`. 🔒 unique names |
| `extendService(kernel, deps)` | `src/service.mjs` | Return the methods this feature adds to the `RoadmapService` facade. `deps` is the options object, so read only the tables you own. Return `close()` to drain work on unload. Duplicate method names fail at startup |
| `errors` | architecture test, `fail` | `export const fail = defineErrors({ 'my-code': 409 })`. Throw this `fail` inside the feature. 🔒 codes are unique across core and features |

Route path parameters decode lazily: a malformed `%` escape fails (400) when the handler first reads `params.x`, so read them where that failure belongs relative to your other checks (availability, body).

Conventional file names inside a feature: `model.mjs` (pure domain logic, no I/O), `service.mjs`, `routes.mjs`, `tools.mjs`, `errors.mjs`. Add more files freely (for example `sessions.mjs` or `directory.mjs`).

The registry `src/features/index.mjs` 🔒 lists every feature folder exactly once, **sorted by id**, so parallel branches insert on different lines.

## Client (`client/`) and copy (`client/100-copy.js`)

- `client.js` is **generated** 🔒. Never edit it by hand. Run `npm run build`, which concatenates `client/*.js` into `client.js`.
- `client/NNN-name.js` fragments are concatenated in file-name order inside one factory closure, so a function or `const` is visible to every later fragment. Leave numbering gaps (`610`, `620`, …).
  - New UI for a feature goes in **a new fragment** (for example `client/650-<feature>.js`) placed before `900-registration.js`. Wire it into existing components with as small an edit as possible.
- The board is English-only. All copy lives in the `COPY` table of `client/100-copy.js` and is read with `t(key, params)` (`{name}` placeholders). There is no other language and no locale package; `locale/en.json` holds only plugin display metadata (title, description) for DSH, and UI copy lives in `client/100-copy.js`.
  - A new feature adds its keys (including `error.<code>` texts) to `COPY`, grouped together.
  - Prefer the feature id as the key prefix.

## Documentation

- `SPEC.md`, `CONTRACTS.md`, and `README.md` were the most frequent merge conflicts. **New feature specs and contracts go in `docs/features/<feature-id>.md`.** Add at most one link line to the shared docs. Edit an existing SPEC/CONTRACTS section only when you change that exact behaviour.
- Keep `ARCHITECTURE.md` (this file) in step with any change to the rules above.

## Size ratchet 🔒

No file in `src/`, `client/`, or `index.mjs` may exceed **600 lines**. The legacy files listed in `LEGACY_CAPS` (in the architecture test) may only shrink: when you split one, lower its cap in the same commit, and never raise one. A file nearing the limit means a feature is hiding in it, so extract it.

## Adding a feature: checklist

1. `src/features/<id>/index.mjs` with `export const id = '<id>'` and only the hooks you need.
2. Register it in `src/features/index.mjs` (one import and one array entry, in sorted position).
3. Error codes go in `errors.mjs` with `defineErrors`. Routes go in `routes.mjs`. Tools go in `tools.mjs`. Service methods go in `service.mjs` (`extendService`), using only the `Kernel`.
4. Persistence: a new table belongs in a storage domain spec in `src/domain.mjs` / `src/core/store.mjs`. Keep that edit to one block, and prefer a separate domain for the feature.
5. Host wiring (`index.mjs`): only when the feature needs a DSH service. Keep it to one block, and pass the result into `ApiDeps`.
6. UI goes in a new `client/NNN-<id>.js`. Copy goes in `COPY` in `client/100-copy.js`. Run `npm run build`.
7. Tests go in `tests/unit/<id>*.test.mjs` and/or `tests/host/<id>*.test.mjs`, never appended to a shared giant test file.
8. Write the spec in `docs/features/<id>.md`.
9. Run `npm run check` and `npm test`. Both must pass, including `architecture.test.mjs`.

## Merging and branches

- Merge `main` into your task branch (or rebase it) **before** `roadmap_submit`, so review and QA see the merged result.
- Enable conflict memory once per clone: `git config rerere.enabled true`.
- Conflict in `client.js`: resolve the conflicts in `client/` only, run `npm run build`, then stage the rebuilt file. `npm run check` fails while they are stale.
- Keep branches short-lived: one roadmap task per branch.

## Not yet migrated (next refactors; follow the rules above when you touch them)

| Area | Today | Target |
|---|---|---|
| `index.mjs` host wiring | Builds each feature service by hand | A per-feature `setup(host)` hook in the descriptor |
| `src/core/service.mjs` (1,225 lines; view derivation moved to `view.mjs` in M12.2) | Integration consent and the human ops still live in the kernel | Move integration state into `features/integration` behind a kernel hook |
| Client components | `600-components.js`, `630-task-chat.js`, and `610-milestone-feedback-ui.js` are large | UI slot registry (card actions, panels) so features register UI the way they register routes |
| Big test files | `tests/unit/client.test.mjs`, `tests/host/api.test.mjs` | One test file per feature |
| SPEC / CONTRACTS | One file each | Existing sections moved into `docs/features/<id>.md` over time |
