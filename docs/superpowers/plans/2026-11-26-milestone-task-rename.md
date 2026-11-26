# P3.1 Milestone/Task Rename Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the phase/plan model with Milestone (`## M1:`) and Task (`### M1.1:`) everywhere in the plugin, and give this repository a fresh board.

**Architecture:**
- A one-off script does a case-preserving mechanical rename (`phase`→`milestone`, `plan`→`task`) across code, tests, and the `en` locale in one pass, so names stay consistent across all layers.
- Focused TDD tasks then add the behaviour changes: `M` IDs, the `legacy-id` error, and new storage domain names.
- Manual passes fix wording (`vi` locale, tool descriptions, docs).
- A gate test keeps the old terms from returning.

**Tech Stack:** Node ESM (`.mjs`), `node:test`, zod storage schemas via `@deepseek-ai/dsh-storage-domain`, a plain-JS client (`client.js`).

**Spec:** `docs/superpowers/specs/2026-11-26-milestone-task-start-design.md` §1.

## Global Constraints

- Terms: **Milestone** (`## M<digits>: <title>`) and **Task** (`### M<n>.<digits>: <title>`). Never "phase" or "plan" in the shipped plugin surface.
- Tool parameters: `roadmap_status(milestone_id?)`, `task_id` on `roadmap_claim`, `roadmap_note`, `roadmap_block`, `roadmap_unblock`, `roadmap_submit`. The tool names stay unchanged.
- Error codes: `task-outside-milestone` replaces `plan-outside-phase`. New code `legacy-id` reports old `P` headings with the hint "use M-ids".
- Storage: domain names `dsh_roadmap_board_v2` and `dsh_roadmap_board_archive_v2`. The old domains are never opened, migrated, or deleted.
- No migration code and no dual syntax.
- `vi` terms: Milestone = "Cột mốc", Task = "Nhiệm vụ" (lower case mid-sentence: "cột mốc", "nhiệm vụ").
- Work in worktree `../dsh-roadmap-board-worktrees/p3-1` on branch `task/p3-1-milestone-task-rename`. **Do not edit `main` directly**: the installed plugin is a link to this checkout.
- Baseline: `npm test` → 266 pass, 0 fail.

---

### Task 1: Worktree and mechanical rename

**Files:**
- Create (temporary, not committed): `/tmp/rename-terms.mjs`
- Modify: `src/*.mjs`, `index.mjs`, `client.js`, `locale/en.json`, `cordis.patch.yml`, `package.json` (description only), `tests/unit/*.mjs`, `tests/host/*.mjs`, `tests/fixtures/ROADMAP.md`
- Modify: `src/parser.mjs`, the two heading regexes

**Interfaces:**
- Produces names that later tasks rely on:
  - Parser: `parseRoadmap(text) → { title, milestones: [{ id, title, line, description, tasks: [...] }], errors }` and `taskIndex(parsed) → Map<id, task>`.
  - Ledger events: `{ seq, taskId, kind, actor, … }`.
  - Store: `archives.readTask(projectId, taskId, through)`.
  - Service methods take `{ taskId }` or `{ milestoneId }`.
  - HTTP route: `POST /tasks/:id/(approve|feedback|release|reopen)`.
  - Locale keys: `milestones.*`, `task.*`, `header.milestones`.

- [ ] **Step 1: Create the worktree and confirm the baseline**

```bash
git -C /Users/namnh/Documents/03.CODE/agentic/dsh-roadmap-board worktree add -b task/p3-1-milestone-task-rename ../dsh-roadmap-board-worktrees/p3-1 main
cd ../dsh-roadmap-board-worktrees/p3-1 && npm test 2>&1 | tail -6
```
Expected: `pass 266`, `fail 0`.

- [ ] **Step 2: Write the rename script**

```js
// /tmp/rename-terms.mjs — one-off. Case-preserving phase→milestone, plan→task.
// --ids also maps P-ids (P1, P1.2) to M-ids; use it on tests and fixtures only.
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const ids = args[0] === '--ids'
const files = ids ? args.slice(1) : args
const terms = [['PHASE', 'MILESTONE'], ['Phase', 'Milestone'], ['phase', 'milestone'],
  ['PLAN', 'TASK'], ['Plan', 'Task'], ['plan', 'task']]
for (const file of files) {
  let text = readFileSync(file, 'utf8')
  const before = text
  for (const [from, to] of terms) text = text.replace(new RegExp(`(?<!ex)${from}`, 'g'), to)
  if (ids) text = text.replace(/\bP(\d+(?:\.\d+)?)\b/g, 'M$1')
  if (text !== before) { writeFileSync(file, text); console.log('updated', file) }
}
```

The survey found no words such as "explain" or "planned" in these files, so substring replacement is safe. The `(?<!ex)` guard protects against such words appearing later.

- [ ] **Step 3: Run the script**

```bash
node /tmp/rename-terms.mjs src/*.mjs index.mjs client.js locale/en.json cordis.patch.yml package.json
node /tmp/rename-terms.mjs --ids tests/unit/*.mjs tests/host/*.mjs tests/fixtures/ROADMAP.md
```

- Source files keep historical comment references such as `(P2.2)`. These refer to old roadmap items and do not count as a phase/plan term.
- `package.json` must change only in `description`. Check with `git diff package.json`.

- [ ] **Step 4: Switch the parser to `M` IDs**

In `src/parser.mjs`, replace the two regexes (now named `MILESTONE_HEADING` and `TASK_HEADING`):

```js
const MILESTONE_HEADING = /^(M\d+)\s*:\s*(.*)$/
const TASK_HEADING = /^(M\d+\.\d+)\s*:\s*(.*)$/
```

- [ ] **Step 5: Rename any test files whose names contain the old terms**

Run: `ls tests/*/ | grep -iE "phase|plan"`. Expected: no output. If any file is listed, rename it with `git mv`.

- [ ] **Step 6: Run checks and tests**

Run: `npm run check && npm test 2>&1 | tail -6`
Expected: `pass 266`, `fail 0`.

If a test fails, the usual cause is a P-id that the script missed, such as an ID built from parts like `` `P${n}` ``. Fix it by hand with `M`. Never weaken an assertion.

- [ ] **Step 7: Read the diff for grammar and false hits**

Run: `git diff --stat && git diff src/tools.mjs locale/en.json | head -200`

Fix English that reads wrongly after the rename. For example, "an task" becomes "a task". The noun "milestone" must not end up attached to the wrong article.

- [ ] **Step 8: Commit**

```bash
git add -A && git commit -m "Rename phase/plan to milestone/task across code, tests, and en locale"
```

---

### Task 2: `legacy-id` parse error

**Files:**
- Modify: `src/parser.mjs` (the error-code typedef near line 9; the level-2 and level-3 heading branches)
- Test: `tests/unit/parser.test.mjs`

**Interfaces:**
- Consumes: `parseRoadmap`, `MILESTONE_HEADING`, and `TASK_HEADING` from Task 1.
- Produces: error `{ code: 'legacy-id', message, line }`.

- [ ] **Step 1: Write the failing tests**

Append to `tests/unit/parser.test.mjs`:

```js
test('legacy P headings report legacy-id and are skipped', () => {
  const parsed = parseRoadmap([
    '# Old',
    '## P1: Foundation',
    '### P1.1: CI setup',
    '## M1: New',
    '### M1.1: Kept',
  ].join('\n'))
  assert.deepEqual(codes(parsed), ['legacy-id', 'legacy-id'])
  assert.deepEqual(parsed.errors.map((error) => error.line), [2, 3])
  assert.match(parsed.errors[0].message, /use M-ids/)
  assert.deepEqual(parsed.milestones.map((milestone) => milestone.id), ['M1'])
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1'])
})

test('a legacy task heading under an M milestone is not added to it', () => {
  const parsed = parseRoadmap('## M1: New\n### P1.1: Old task\n### M1.1: Kept')
  assert.deepEqual(codes(parsed), ['legacy-id'])
  assert.deepEqual(parsed.milestones[0].tasks.map((task) => task.id), ['M1.1'])
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `node --test tests/unit/parser.test.mjs 2>&1 | grep -E "^not ok|legacy"`
Expected: both new tests fail, because `codes` is `[]` and the `P1.1` heading becomes description content.

- [ ] **Step 3: Implement**

In `src/parser.mjs`, next to the heading regexes, add:

```js
/** Old `P` headings (before the Milestone/Task rename). */
const LEGACY_MILESTONE_HEADING = /^P\d+\s*:/
const LEGACY_TASK_HEADING = /^P\d+\.\d+\s*:/
```

Extend the error-code typedef union with `|'legacy-id'`.

In the level-2 branch, inside `if (!milestoneHeading) {`, before `currentMilestone = null`:

```js
        if (LEGACY_MILESTONE_HEADING.test(headingText)) {
          errors.push({ code: 'legacy-id', message: `Milestone heading "${headingText}" uses an old P-id; use M-ids such as "M1: Title".`, line: lineNo })
        }
```

In the level-3 branch, replace the `if (!taskHeading) {` block with:

```js
      if (!taskHeading) {
        if (LEGACY_TASK_HEADING.test(headingText)) {
          errors.push({ code: 'legacy-id', message: `Task heading "${headingText}" uses an old P-id; use M-ids such as "M1.1: Title".`, line: lineNo })
          target = null
          continue
        }
        // A descriptive subheading stays part of the surrounding description.
        addContent(line)
        continue
      }
```

- [ ] **Step 4: Run the tests**

Run: `npm test 2>&1 | tail -6`
Expected: `pass 268`, `fail 0`.

- [ ] **Step 5: Show the new code on the board**

Run: `grep -n "duplicate-id\|unknown-dependency" client.js locale/*.json`

- If the client maps error codes to locale keys, add `legacy-id` to `en` as "Old P-id heading; use M-ids" and to `vi` as "Tiêu đề dùng mã P cũ; hãy dùng mã M".
- If it renders `error.message` directly, nothing is needed.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Report legacy P headings as legacy-id"
```

---

### Task 3: Fresh storage domains (board reset)

**Files:**
- Modify: `src/store.mjs:17-20`
- Test: `tests/unit/store.test.mjs`, `tests/host/boot.test.mjs:159-181`

**Interfaces:**
- Produces: `DOMAIN_SPEC = { name: 'dsh_roadmap_board_v2', version: 1 }` and `ARCHIVE_DOMAIN_SPEC = { name: 'dsh_roadmap_board_archive_v2', version: 1 }`.

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/store.test.mjs`. Add `DOMAIN_SPEC, ARCHIVE_DOMAIN_SPEC` to its import from `../../src/store.mjs` if they are not already imported.

```js
test('Milestone/Task schema uses fresh v2 domains so old planId records are never opened', () => {
  assert.equal(DOMAIN_SPEC.name, 'dsh_roadmap_board_v2')
  assert.equal(ARCHIVE_DOMAIN_SPEC.name, 'dsh_roadmap_board_archive_v2')
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/unit/store.test.mjs 2>&1 | grep -E "^not ok"`
Expected: one failure, `'dsh_roadmap_board' !== 'dsh_roadmap_board_v2'`.

- [ ] **Step 3: Implement**

Replace lines 17–20 of `src/store.mjs`:

```js
/**
 * Active domain identity. `_v2` since the Milestone/Task rename (P3.1): records
 * now store `taskId`, so the old `dsh_roadmap_board` domain (with `planId`) is
 * left untouched and never opened. A new name, not a version bump: no migration.
 */
export const DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_v2', version: 1 })
/** Archive domain identity (P2.2); `_v2` for the same reason. */
export const ARCHIVE_DOMAIN_SPEC = Object.freeze({ name: 'dsh_roadmap_board_archive_v2', version: 1 })
```

In `tests/host/boot.test.mjs` (around lines 159–181) and `tests/unit/store.test.mjs:26`, replace the string literals `'dsh_roadmap_board'` and `'dsh_roadmap_board_archive'` with `` `${DOMAIN_SPEC.name}` `` and `` `${ARCHIVE_DOMAIN_SPEC.name}` ``. This includes the `'dsh_roadmap_board/projects'` load strings, which become `` `${DOMAIN_SPEC.name}/projects` ``. Import the constants where they are missing.

- [ ] **Step 4: Run the tests**

Run: `npm test 2>&1 | tail -6`
Expected: `pass 269`, `fail 0`.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Use fresh v2 storage domains for the Milestone/Task schema"
```

---

### Task 4: Agent-facing wording and the `vi` locale

**Files:**
- Modify: `src/tools.mjs` (tool descriptions, parameter descriptions, output text), `locale/vi.json`, the `vi` strings inside `client.js`
- Test: `tests/unit/tools.test.mjs`

- [ ] **Step 1: Write the failing test**

Append to `tests/unit/tools.test.mjs`. It uses the file's own `setup()` helper (around line 47), which builds `tools` with `createTools({ service, config, cwdOf })`.

```js
test('tool schemas use milestone_id / task_id with M-id examples', () => {
  const table = memoryTable()
  const config = resolveConfig({})
  const service = createRoadmapService({ table, config, git: fakeGit() })
  const tools = createTools({ service, config, cwdOf: () => WT_A })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  const props = (name) => byName.get(name).parameters.properties
  assert.deepEqual(Object.keys(props('roadmap_status')), ['milestone_id'])
  for (const name of ['roadmap_claim', 'roadmap_note', 'roadmap_block', 'roadmap_unblock', 'roadmap_submit']) {
    assert.ok(props(name).task_id, `${name} has task_id`)
    assert.deepEqual(byName.get(name).parameters.required[0], 'task_id')
  }
  assert.match(props('roadmap_status').milestone_id.description, /"M1"/)
  assert.match(props('roadmap_claim').task_id.description, /"M1\.2"/)
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/unit/tools.test.mjs 2>&1 | grep -E "^not ok"`
Expected: the test fails because the descriptions still contain `"P1"` and `"P1.2"`. Task 1 renamed the property names but not the examples.

- [ ] **Step 3: Fix the examples and wording**

In `src/tools.mjs`:

```js
            description: 'Optional milestone id such as "M1" to show one milestone only. Omit for the whole board.',
```

```js
          task_id: { type: 'string', description: 'Task id from roadmap_status, such as "M1.2".' },
```

Then read every string in `src/tools.mjs` (`grep -n "'[A-Z][^']*'" src/tools.mjs`) and fix grammar. The tool guidance text must say "milestone" and "task" consistently. Do not change the tool names.

- [ ] **Step 4: Translate the `vi` terms**

In `locale/vi.json` and the `vi` block of `client.js`:

| Before | After |
|---|---|
| `pha` / `Pha` | `cột mốc` / `Cột mốc` |
| `kế hoạch` / `Kế hoạch` | `nhiệm vụ` / `Nhiệm vụ` |
| `Lọc theo pha` | `Lọc theo cột mốc` |
| `Tất cả các pha` | `Tất cả cột mốc` |
| `Kế hoạch đã gỡ` | `Nhiệm vụ đã gỡ` |

Confirm there are no leftovers:

Run: `grep -n -i "kế hoạch\|\bpha\b" locale/vi.json client.js`
Expected: no output.

- [ ] **Step 5: Run the tests**

Run: `npm test 2>&1 | tail -6`
Expected: `pass 270`, `fail 0`.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Milestone/Task wording in tool text and vi locale"
```

---

### Task 5: Docs and the term gate

**Files:**
- Create: `tests/unit/terms.test.mjs`
- Modify: `SPEC.md`, `CONTRACTS.md`, `README.md`

- [ ] **Step 1: Write the gate test**

```js
// tests/unit/terms.test.mjs — keeps the old phase/plan terms out of the plugin surface.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const files = [
  'index.mjs', 'client.js', 'cordis.patch.yml', 'README.md', 'SPEC.md', 'CONTRACTS.md',
  'locale/en.json', 'locale/vi.json',
  ...readdirSync(`${root}src`).map((name) => `src/${name}`),
]
const OLD = /phase|(?<!ex)plan|kế hoạch|\bpha\b/i

test('no phase/plan term in shipped code, locales, or docs', () => {
  const hits = []
  for (const file of files) {
    readFileSync(`${root}${file}`, 'utf8').split('\n').forEach((line, index) => {
      if (OLD.test(line)) hits.push(`${file}:${index + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(hits, [])
})

test('package description uses milestone/task', () => {
  const { description } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'))
  assert.doesNotMatch(description, /phase|plan/i)
})
```

- [ ] **Step 2: Run it to see it fail**

Run: `node --test tests/unit/terms.test.mjs 2>&1 | grep -c "SPEC.md\|CONTRACTS.md\|README.md"`
Expected: a count greater than 0. The docs are not renamed yet.

- [ ] **Step 3: Rename the docs**

```bash
node /tmp/rename-terms.mjs SPEC.md CONTRACTS.md README.md
```

Then edit by hand:

- In SPEC §4, change the format example and the rules table to `## M1:` / `### M1.1:` with "ID = `M` + digits". Add the `legacy-id` and `task-outside-milestone` bullets to the validation error list.
- Change the SPEC build-step table (the old `| P0 |`…`| P5 |` rows near line 307) to `| S0 |`…`| S5 |` under a "Step" column. Also change "All verified in P0" to "All verified in S0".
- In SPEC §9 storage, use the domain names `dsh_roadmap_board_v2` and `dsh_roadmap_board_archive_v2`.
- In README and CONTRACTS, change every ID example (`P1`, `P1.2`, `P2.1`) to `M…`. Find them with `grep -nE "\bP[0-9]" SPEC.md CONTRACTS.md README.md`.
- Re-read each changed paragraph for grammar.

- [ ] **Step 4: Run the full suite**

Run: `npm run check && npm test 2>&1 | tail -6`
Expected: `pass 272`, `fail 0`.

If the gate lists lines in `src/*.mjs`, they are leftovers the script missed (for example Vietnamese in comments). Fix them. Do not add an allowlist.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Milestone/Task docs and a gate test against old terms"
```

---

### Task 6: Cutover ROADMAP, review, and live verification

**Files:**
- Modify: `ROADMAP.md` (on the task branch)

The installed plugin is a link to the main checkout. Merging this branch therefore switches the live board.

- [ ] **Step 1: Rewrite `ROADMAP.md` on the branch in `M` format, with only the remaining work**

```markdown
# Roadmap: dsh-roadmap-board

MVP and hardening are done (history: git log and docs/). This roadmap tracks what is left.

## M1: v2 features
Design: docs/superpowers/specs/2026-11-26-milestone-task-start-design.md

### M1.1: Start a task from the board
A "Start ▾" button on a claimable todo task: "New session" creates a git worktree (branch `task/<id>-<slug>`, path `<repo>-worktrees/<id>`) and a session in it; "This session" uses the sidebar session. Both claim the task and send a kickoff message so the agent starts working. Nothing is deleted on failure.
- Done when: both Start options work in the live GUI with the task claimed and the agent working; unit tests cover success, not-claimable, conflict, and post-worktree failure
- Depends: —

### M1.2: Publish package
- Done when: README screenshots added and the package installs from npm into a clean profile
- Depends: M1.1
```

- [ ] **Step 2: Validate it with the new parser**

Run: `node -e "import('./src/parser.mjs').then(m=>{const r=m.parseRoadmap(require('fs').readFileSync('ROADMAP.md','utf8'));console.log(JSON.stringify(r.errors), r.milestones.map(x=>x.id+':'+x.tasks.map(t=>t.id).join(',')))})"`
Expected: `[] [ 'M1:M1.1,M1.2' ]`

- [ ] **Step 3: Commit, run the final checks, and request code review**

```bash
git add ROADMAP.md && git commit -m "Rewrite ROADMAP.md in Milestone/Task format"
npm run check && npm test 2>&1 | tail -6
```

Then use superpowers:requesting-code-review on `main..task/p3-1-milestone-task-rename`.

- [ ] **Step 4: Submit P3.1 on the current, old board before the cutover**

After the cutover the new board no longer has a P3.1. Call `roadmap_submit(P3.1)` with:
- a summary of the change
- the test count
- the branch name
- a note that the cutover (merge plus page refresh) follows the human's approval

- [ ] **Step 5: Cutover, after the human approves**

```bash
git -C /Users/namnh/Documents/03.CODE/agentic/dsh-roadmap-board merge --no-ff task/p3-1-milestone-task-rename -m "Merge P3.1 Milestone/Task rename"
```

Then reload the plugin so the Host picks up the new code. Ask the human to restart `dsh web`, or to toggle the plugin off and on in plugin settings; that needs their approval. Then refresh http://127.0.0.1:3080.

- [ ] **Step 6: Verify live**

Open the Roadmap tab on this repository and check:

1. The header says milestones and tasks. `M1` shows `M1.1` as todo and claimable, and `M1.2` as todo.
2. No ledger history appears, which confirms the fresh v2 domain.
3. There are no parse errors and no console errors.
4. In a session, `roadmap_status` returns milestone/task wording and `roadmap_claim` takes `task_id`.

Record the result in the final report.
