# CONTRACTS — module interfaces (binding for every agent)

Plain ESM (`.mjs`), Node ≥ 22, no dependencies, tests with `node --test` + `node:assert/strict`.
Errors: `import { fail, RoadmapError } from './errors.mjs'` → `throw fail('code', 'message')`.
SPEC.md is the source of truth for behaviour; this file fixes the function signatures.

## src/parser.mjs  (owner: agent `parser`)

```js
/** @param {string} text  ROADMAP.md content */
export function parseRoadmap(text) → {
  title: string | null,
  phases: Array<{ id, title, description: string, line: number,
                  plans: Array<{ id, title, description: string, doneWhen: string|null,
                                 depends: string[], line: number }> }>,
  errors: Array<{ code: 'duplicate-id'|'plan-outside-phase'|'unknown-dependency'|'dependency-cycle',
                  message: string, line?: number }>
}
export function planIndex(parsed) → Map<planId, plan & { phaseId }>
```
- Lines are 1-based. Description = trimmed Markdown under the heading excluding the `- Done when:` / `- Depends:` bullets.
- `Depends: —`, `-`, `none`, or empty → `[]`. IDs split on `,` and whitespace.
- Never throws on bad input; problems go into `errors`. `orphan-state` is NOT the parser's job.
- Tests: `tests/unit/parser.test.mjs` (fixture `tests/fixtures/ROADMAP.md` + inline strings).

## src/ledger.mjs  (owner: agent `ledger`)

Pure functions, no I/O, no clock (caller passes `at`).

```js
export const STATES = ['todo','in_progress','blocked','review','done']
/** Fold events (ordered by seq) into per-plan state. */
export function fold(events) → Map<planId, {
  status, claim: { sessionId, worktree, branch, at } | null,
  lastSummary: string|null, lastFeedback: string|null, lastClaimant: string|null,
  updatedAt: number, events: LedgerEvent[] }>
/** Validate one transition; returns the event to append (with seq = last+1) or throws fail(code). */
export function applyCommand(events, cmd, ctx) → LedgerEvent
//   cmd = { kind, planId, actor, sessionId?, worktree?, branch?, text?, at }
//   ctx = { planExists(planId): boolean, dependsOf(planId): string[], sessionExists?(sessionId): boolean }
/** Drop oldest `note` events first, then oldest of any kind, until length ≤ max. Never renumbers seq. */
export function capEvents(events, max) → LedgerEvent[]
/** Session's active claim (in_progress|blocked|review) or null. */
export function activeClaimOf(state, sessionId) → planId | null
```
- Transition table, preconditions, error codes: SPEC §5 exactly. Agents (`actor:'agent'`) may only claim/note/submit/block/unblock. Humans: approve/feedback/release/reopen. `system`: release only (auto-release; rejected if plan is `review`).
- `reopen`: if `ctx.sessionExists?.(lastClaimant)` and that session has no other active claim → plan goes `in_progress` with claim restored to lastClaimant; else `todo`. Encode the outcome in the event (`sessionId` set ⇒ reassigned).
- `fold` must be the ONLY place encoding the state machine; `applyCommand` checks by folding then comparing.
- Tests: `tests/unit/ledger.test.mjs` — every row of SPEC §5 table, every error code, cap behaviour.

## src/git.mjs  (owner: agent `git`)

All functions async, take `{ timeoutMs }`, use `child_process.execFile('git', …)` (never a shell).

```js
export async function resolveProject(cwd, opts) → { projectId, commonDir, repoName, toplevel } | null   // null = not a git repo
export async function readBaseFile(commonDirOrCwd, baseBranch, path, opts) → { commit: string, text: string } | null  // null = branch or file missing
export async function baseHead(cwdOrCommonDir, baseBranch, opts) → string | null
export async function currentBranch(cwd, opts) → string   // 'HEAD@<sha7>' when detached
```
- projectId = first 16 hex of sha256(realpath(git rev-parse --path-format=absolute --git-common-dir)).
- repoName = basename of the main worktree (dirname of commonDir when it ends in `.git`).
- Tests: `tests/host/git.test.mjs` create temp repos with `git init -b main`, a second worktree, detached HEAD.

## src/store.mjs  (lead)
`memoryTable()` and `fromDomain(domain)` like dsh-working-note; table `projects`, key projectId, value `ProjectRecord` (SPEC §9).

## src/service.mjs, tools.mjs, api.mjs, lifecycle.mjs, client.js
Built after P1 against the contracts above (see later briefs).
