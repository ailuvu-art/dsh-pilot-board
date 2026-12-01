# Lean roadmap board — feature pruning, unified Kanban, and lazy QA in M8.2

Status: direction and HTML mockup approved by the human on 2026-12-01.
Mockup: `docs/superpowers/mockups/2026-12-01-lean-board.html`.

## 1. Problem

After introducing the Kanban board (M9), Embedded Task Chat (`2026-11-30-embedded-task-chat-design.md`), Approve & Merge (M8), QA Reports (M5.1), and the Master Agent (M10), the board carries three kinds of drag:

1. **Superseded workflows still active in code and agent tools.** `M3` (revisions/decisions) and `M4` (revision artifacts/feedback) were dropped on the roadmap (`9a0a5a3`), and `M2` (`roadmap_ask` / `roadmap_acknowledge`) was superseded by `roadmap_block(needs_human_input: true)` plus Embedded Task Chat, yet both feature modules (`src/features/revisions/`, `src/features/questions/`) still expose 4 agent tools, 10 HTTP routes, Kanban flags, and drawer forms.
2. **Duplicate board UI.** The right sidebar still renders a "Project tools" toggle that mounts the legacy vertical `RoadmapBoard` (`client/610-milestone-feedback-ui.js`), solely because `SettingsForm` (`verifyCommand`) and per-milestone `FeedbackInbox` triggers were never placed on `KanbanBoard`.
3. **Unnecessary network chatter on every SSE frame.** Whenever an agent or sub-agent flips `working`/`idle`, the Host pushes a `BoardView` frame; on every frame the client fires `GET /questions`, `GET /projects/:id/revisions`, `GET /projects/:id/qa-reports`, and `GET /projects`, on top of a 5-second `setInterval` poll on `/questions`.
4. **Multi-locale (`en`/`vi`) overhead across 60 JSON files and `@deepseek-ai/dsh-client-locale`.** Every UI change requires synchronized edits across `locale/src/{en,vi}/*.json`, generated `locale/*.json`, duplicate-key build checks, HMR namespace-collision workarounds, and dual-locale test loops, even though the board only needs English right now.

## 2. Decisions

| Area | Decision |
|---|---|
| `M3` + `M4.1` (`revisions`) | Remove `src/features/revisions/`, its routes, its tools (`roadmap_submit_revision`, `roadmap_attach_artifact`), `client/420-revisions-store.js`, Kanban revision flags, and drawer revision/compare/artifact UI. |
| `M2` (`questions`) | Mark `M2` `roadmap-dropped` in `ROADMAP.md`. Remove `src/features/questions/`, its routes, its tools (`roadmap_ask`, `roadmap_acknowledge`), its 5s polling loop, and question reply forms. Keep `roadmap_block(..., needs_human_input: true)` → "Needs your input" → Embedded Task Chat as the single human-input path. |
| `M5.2` → merged into `M8.2` | Remove `M5.2` from `ROADMAP.md` (leaving `M5` 100% done via `M5.1`, matching `d304562`). Surface the latest `M5.1` QA report summary and commit-match check directly inside the `M8.2` Review / `IntegrationConfirmation` flow (both in the task drawer and in `TaskChatPane`'s header confirmation), while `ReviewBox`'s existing feedback action handles fix/retest requests. |
| Single Kanban UI | Remove the legacy vertical `RoadmapBoard` and the sidebar's "Project tools" toggle. Move `SettingsForm` (`verifyCommand`) to a compact gear control on `KanbanBoard`'s toolbar, and add per-milestone `FeedbackInbox` (M6) entry triggers inside `KanbanBoard`'s milestone filter popover (opening the chosen milestone's inbox in a lightweight drawer/panel on Kanban). |
| English-only (remove l10n/i18n) | Delete the entire `locale/` directory (`locale/*.json`, `locale/src/{en,vi}/**`), remove `@deepseek-ai/dsh-client-locale` and `./locale/*.json` from `package.json` (export `"./package.json": "./package.json"` so DSH reads package display metadata directly), drop `'locale'` from `face.inject` and `locale: NS` from slot registrations, keep one English `COPY` map + tiny `{param}` `t(key, params)` helper in `client/100-copy.js`, and simplify `scripts/build.mjs` to pure `client/*.js` → `client.js` concatenation. |
| Storage compatibility | Do **not** delete on-disk records or bump storage domain versions. Keep passive Zod schemas for `questions` (on `projects`) and the `revisions`, `decisions`, `artifacts`, `revision_feedback` tables inside `src/domain.mjs` so existing profiles open cleanly without migration. |
| Responsiveness | Zero background polling on Kanban (`0` `setInterval` HTTP timers; `0` extra HTTP GETs on pure SSE `BoardView` activity updates). Load QA reports lazily per task (`GET /projects/:id/qa-reports?taskId=<id>`) only when a task drawer or `TaskChatPane` merge confirmation opens, refreshing only if that task's `updatedAt` or `status` changes while open. |

## 3. Architecture & Module Boundaries

All changes obey `ARCHITECTURE.md` and `tests/unit/architecture.test.mjs`:

1. **Removed feature folders:** Delete `src/features/questions/` and `src/features/revisions/`, and remove both entries from `src/features/index.mjs` and `index.mjs` / `src/tools.mjs` composition roots.
2. **Core cleanup (`src/core/`):**
   - Remove `Question` / `QuestionDelivery` JSDoc/helper coupling from `src/core/service.mjs`, `src/core/lifecycle.mjs`, and `src/core/store.mjs` (`upsertQuestion` and unused revision/decision/artifact table handles on the store port, while keeping `src/domain.mjs` table definitions intact so `@deepseek-ai/dsh-storage-domain` validates existing on-disk stores).
   - Keep `needsHumanInput` and `blockerReason` on `block` events untouched.
3. **Master read status (`src/features/master/`):**
   - `master_board_status` (`src/features/master/read.mjs`, `service.mjs`, `tools.mjs`) stops reading `questionsOf` and reports tasks waiting for human input (`status === 'blocked' && needsHumanInput === true`) alongside technical blockers, active claims, progress, and dropped milestones.
4. **QA report head-check (`src/features/qa-reports/`):**
   - Keep `qa.list({ projectId, taskId })` synchronous (`{ reports }`) so existing unit callers stay unchanged, and add an async `taskBranchHead({ projectId, taskId })` helper on the `qa-reports` service that resolves `refs/heads/<task.target.branch>` via `git.resolveCommit` in the project's `commonDir` (`null` when the task has no distinct target branch or the ref is absent).
   - In `GET /projects/:projectId/qa-reports`, when `taskId` is provided, return `{ reports, branchHead }`; project-wide `GET /projects/:projectId/qa-reports` (no `taskId`) stays `{ reports }` without running Git commands.

## 4. Client Components & Data Flow

```mermaid
flowchart LR
  SSE["SSE GET /stream (BoardView)"] --> KB["KanbanBoard (Full & Compact)"]
  KB -->|"Open card drawer or Approve confirm"| QA["Lazy GET /projects/:id/qa-reports?taskId=T"]
  QA --> M8["ReviewBox & IntegrationConfirmation (Drawer + TaskChatPane)"]
  KB -->|"Toolbar Gear"| SET["Settings popover/form (verifyCommand)"]
  KB -->|"Filter popover → Milestone Inbox"| FB["Milestone FeedbackInbox drawer (M6)"]
```

1. **Toolbar (`client/630-task-chat.js` & `client/620-kanban.js`):**
   - Controls in order: `Search`, `Filter` (milestone filter chips + per-milestone `Inbox` button with pending count from `loadFeedbackCounts`), `Reload`, `Settings` (gear glyph toggling `SettingsForm` for `verifyCommand`), `Subagents` (full board only), `Master` chat toggle, and `Open full board` (compact sidebar only).
   - Remove the `.rb-kb-sidebar-tools` wrapper and `RoadmapBoard` switch from `CompactRoadmap` (`client/610-milestone-feedback-ui.js`): the right sidebar renders `KanbanBoard` directly.
   - `loadFeedbackCounts(projectId)` runs when `projectId` changes, when the Filter popover opens, or after a feedback mutation — never on every SSE activity frame.
   - `loadProjects()` runs on mount, project switch, and manual reload — not on every `view.updatedAt` SSE frame.
2. **Attention strip & cards (`client/620-kanban.js`, `client/600-components.js`):**
   - `KanbanCard` drops `flags.questions` and `flags.revisions`. It shows live agent activity, `"Needs your input"` (for `blocked` + `needsHumanInput`), `"Blocked"` (technical blocker), and `"Waiting for <dep>"` (Locked).
   - `KanbanAttention` (header strip) and `AttentionContent` (inside drawer) list only tasks in `blocked` state, with a direct `Chat` button when `needsHumanInput` is set and a linked session exists.
3. **Unified QA + Approve & Merge (`client/650-qa-reports.js`, `client/600-components.js`, `client/630-task-chat.js`):**
   - Replace project-wide `useQaReports(projectId, view)` with task-scoped `useTaskQaReports(projectId, taskId, refreshKey)` where `refreshKey` tracks `${task?.status ?? ''}:${task?.lastSummary ?? ''}` (ignoring `task.activity` changes).
   - Inside `IntegrationConfirmation` (rendered in `ReviewBox`, `MergeBox`, and `TaskChatPane`'s header Approve flow) and `TaskCard`:
     - Show a compact **QA status banner** for the latest report:
       - **Pass & matches HEAD:** green badge (`QA Pass · X/Y`), short commit SHA, optional build label.
       - **Fail or Not-checked:** red/amber badge (`QA Fail` / `QA Incomplete`) with result counts.
       - **Stale commit (`branchHead !== null && latest.commit !== branchHead`):** amber warning noting the report tested `<reportSha>` while the branch is now at `<branchHead>`.
       - **No QA report (`reports.length === 0`):** neutral/amber caption noting no QA report is recorded for this task.
     - Human authority is preserved: the QA banner is informational evidence; it never locks out `Confirm Approve & Merge` or `Approve without merging`, and `ReviewBox`'s feedback input sends fix/retest instructions directly back to `in_progress`.
     - In the task drawer, the expandable `QaSection` remains available to open individual criterion text/image evidence on demand.

## 5. Error Handling & Edge Cases

- **Lazy QA fetch failure or in-flight state:** While `GET /projects/:id/qa-reports?taskId=...` is loading inside `IntegrationConfirmation`, show a non-blocking loading caption; if it fails, render `ErrorLine` inline with a Retry link without disabling `Cancel` or `Confirm`.
- **Deleted or already-merged task branch:** `branchHead` resolves to `null`; the banner displays the report's tested commit SHA without a false stale-commit warning.
- **Existing on-disk data from M2/M3/M4:** `src/domain.mjs` keeps passive schemas for `questions` and the four revision/artifact tables; opening an existing DSH profile succeeds with zero errors and leaves stored files untouched.
- **English-only copy & build simplicity:** Remove the entire `locale/` folder, `@deepseek-ai/dsh-client-locale` from `package.json`, `'locale'` from `face.inject`, and the locale parity test from `tests/unit/architecture.test.mjs`. Consolidate active English strings (excluding removed `revision.*`, `artifact.*`, `revisionFeedback.*`, and `attention.question*` keys) into `COPY` + `t(key, params)` in `client/100-copy.js` (under the 600-line cap), rebuild `client.js` via `npm run build`, and tighten legacy line-count caps in `tests/unit/architecture.test.mjs` where files shrink.

## 6. Roadmap & Documentation Updates

- Under `## M2: Run tasks on the board`, add:
  `<!-- roadmap-dropped: 2026-12-01 | Superseded by embedded task chat and Needs your input -->`
- Under `## M5: Verify QA and accept work with evidence`, remove `### M5.2: Request a fix, review a retest, and accept work` (merged into `M8.2` Approve & Merge + `M5.1` QA banner, matching how `M5.3` was retired in `d304562`).
- Update `AGENTS.md`, `ARCHITECTURE.md`, `SPEC.md`, `CONTRACTS.md`, and `README.md` so they reflect English-only client copy (`client/100-copy.js` → `client.js` via `npm run build`, no `locale/` directory) and no longer advertise removed `questions` or `revisions` routes/tools.

## 7. Verification Criteria

1. `npm run build`, `npm run check`, and `npm test` pass cleanly, including `tests/unit/architecture.test.mjs` (layer rules, route/tool uniqueness, no stale `client.js`, all source files under 600 lines, and zero `locale/` files remaining).
2. `face.inject` is `['slots', 'sidebarRightTabs', 'layout']` (no `'locale'` dependency), `package.json` exports `"./package.json"` with no `./locale/*.json` or `@deepseek-ai/dsh-client-locale`, and every board string renders in English without raw key echoes.
3. Tool registry exposes neither `roadmap_ask`, `roadmap_acknowledge`, `roadmap_submit_revision`, nor `roadmap_attach_artifact`; HTTP router returns `404` for `/questions*`, `/projects/:id/revisions*`, and `/projects/:id/artifacts*`.
4. Opening an existing storage fixture containing `questions`, `revisions`, `decisions`, `artifacts`, and `revision_feedback` records succeeds without error and preserves on-disk data.
5. Network/store unit tests confirm that pushing SSE `BoardView` activity updates triggers **0** background HTTP requests on an open Kanban board, and opening a task drawer / `Approve & Merge` confirmation triggers exactly one `GET /projects/:id/qa-reports?taskId=<id>` returning `{ reports, branchHead }`.
6. Live GUI & QA verification (light and dark, full panel and 380px compact sidebar): English-only single Kanban surface (no "Project tools" toggle), working toolbar `Settings` (`verifyCommand`) and per-milestone `FeedbackInbox`, and `IntegrationConfirmation` displaying `QA Pass` vs stale-commit warning accurately.
