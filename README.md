# dsh-roadmap-board

One board for the milestones and tasks of a project. Agents in any git worktree claim, note, and submit tasks; you watch progress live in the right sidebar and approve or send feedback.

```mermaid
flowchart LR
  RM["ROADMAP.md<br/>(base branch)"] --> H[Host: parser + ledger]
  A1[Agent @ worktree A] -->|roadmap_* tools| H
  A2[Agent @ worktree B] -->|roadmap_* tools| H
  H -->|SSE| UI[Board tab]
  UI -->|Approve / Feedback / Release / Reopen| H
  H -->|feedback as follow-up| A1
```

- **Structure lives in git.** `ROADMAP.md` is read from the base branch (`main` by default) with `git show`, so edits appear once merged.
- **Status lives on the Host.** An append-only ledger keyed by the repository's git common dir, shared by every worktree.
- **Only a human marks a task done.** Agents can claim, note, block, unblock, and submit; the tools enforce it.

## ROADMAP.md format

```markdown
# Roadmap: Project name

## M1: Foundation
Goal: optional milestone text.

### M1.1: CI setup
Optional description (Markdown).
- Done when: pipeline green on PR
- Depends: —

### M1.2: Database schema
- Depends: M1.1
```

Milestone IDs are `M<n>`, task IDs `M<n>.<m>` under their milestone. Errors (duplicate ID, task outside its milestone, unknown dependency, cycle, status for a removed task, an old `P` ID) show at the top of the board with line numbers.

## Status flow

```mermaid
stateDiagram-v2
  [*] --> todo
  todo --> in_progress: claim (agent)
  in_progress --> review: submit (agent)
  in_progress --> blocked: block (agent)
  blocked --> in_progress: unblock (agent)
  review --> done: approve (you)
  review --> in_progress: feedback (you)
  in_progress --> todo: release (you) / auto on error
  blocked --> todo: release (you) / auto on error
  review --> todo: release (you)
  done --> in_progress: reopen (you)
```

- One session holds at most one active claim (`in_progress`, `blocked`, or `review`).
- A claim is released automatically when its session's turn ends with an error, when the session is archived, or when feedback cannot be delivered. A task in `review` is never auto-released.
- Feedback arrives in the claimant session as an ordinary user message; the agent fixes and calls `roadmap_submit` again.

## Agent tools

| Tool | Purpose |
|---|---|
| `roadmap_status` | Milestones with %, tasks with status/claimant, what you can claim |
| `roadmap_claim(task_id)` | Take a task; returns description, done criteria, earlier feedback |
| `roadmap_note(task_id, text)` | Progress note on the timeline |
| `roadmap_submit(task_id, summary)` | Hand in for review |
| `roadmap_block(task_id, reason, needs_human_input?)` / `roadmap_unblock(task_id, text?)` | Report a blocker; `needs_human_input: true` marks the card "Needs your input", answered in the task chat and cleared by unblock |
| `roadmap_submit_revision(type, content)` | Store an immutable `spec` or `plan` revision on the task this session holds in progress; returns its ID and read route, never the content |
| `roadmap_attach_artifact(revision_id, kind, title, content)` | Attach an immutable `html` mockup or `mermaid` diagram to one exact revision of the task this session holds in progress; returns its ID and read route, never the content |

Revisions are append-only: each submission gets a new UUID, and nothing updates or deletes an earlier one. The author is the submitting session, never a tool argument. Read one by ID with `GET /api/roadmap-board/projects/<projectId>/revisions/<revisionId>` (400 for a malformed or non-lowercase ID, 404 for an unknown ID or another project's revision, 405 for any other method).

A human records a decision on one exact revision with `POST /api/roadmap-board/projects/<projectId>/revisions/<revisionId>/decision` and `{ "decision": "approve" | "request-changes", "reason"?: string, "expectedVersion": number }`; `GET` on the same path returns the current decision and its history. A decision applies only to the revision it names, so approving v1 never approves v2. Requesting changes needs a nonblank reason. `expectedVersion` is the decision version your view showed (0 when undecided); if the decision changed since, the request fails with `409 stale-decision` and nothing is written. See SPEC §10.3.

On the board, a task card with revisions has a revisions section: open a revision to read it with its full ID and decision history, approve it or request changes with a reason, and **Compare** two revisions of the same type as a line diff. `GET /api/roadmap-board/projects/<projectId>/revisions[?taskId=]` lists the summaries (version, author, time, current decision; no content). See SPEC §10.4.

Artifacts and feedback belong to one exact revision. An agent attaches an artifact with `roadmap_attach_artifact`; a human leaves feedback on an opened revision (optionally about one of its artifacts), stored with `POST /api/roadmap-board/projects/<projectId>/revisions/<revisionId>/feedback` and `{ "text": string, "artifactId"?: string }`. Publishing v2 leaves v1's artifacts and feedback on v1; v2 starts with none. Read an artifact's source with `GET /api/roadmap-board/projects/<projectId>/artifacts/<artifactId>`. See SPEC §10.8.

The project is resolved from the session's working directory, so start each agent session inside a worktree of the repository.

## Start a task

A `todo` task whose dependencies are done shows two controls:

- **Start** creates the worktree `../<repo>-worktrees/<id>` on a new branch `task/<id>-<slug>` from the base branch, opens a new session in it, claims the task, and sends the agent a kickoff message. The board then opens the new session.
- **Claim here** claims the task for the sidebar's current session and sends it the kickoff. It shows only for that session's own project and is disabled while the session already holds a claim.

Start never deletes anything: if the branch or path already exists it stops with `worktree-exists`, and a later failure keeps the worktree and session and names them in the error. Both controls need the DSH session controller and working-directory service; without them `GET /api/roadmap-board/capabilities` reports `start: false` and the controls are hidden.

## Project agents

Project agents live in `.agent/agents/<name>.md` of the project's **main working tree** (not a task worktree): YAML frontmatter with `name` (equal to the file name, `a-z`, `0-9` and single `-`, at most 64 characters) and `description` (the agent's purpose, one line, at most 1024 characters); the Markdown body is the agent's instructions (at most 16 KB). This is Claude Code's subagent format.

```markdown
---
name: reviewer
description: Reviews a diff for bugs and missing tests. Never edits code.
---
You are a code reviewer. …
```

In the left-sidebar **Roadmap Board**, choose a project and select **Subagent configuration** next to **Reload**. Close the panel (or press Escape) to return to the board. The right-sidebar **Roadmap** tab still offers the collapsible **Project agents** section. Both entry points list agents and let you create, edit, and remove them. The name is fixed after creation; other frontmatter fields are kept on save. An invalid file is listed with its error and is never rewritten unless a human saves a fix. A save or remove carries the hash of the file the form showed: if the file changed on disk meanwhile, it is refused with `agent-conflict` and the form shows the current file. The board never commits.

Use the **Model** dropdown on each valid agent to choose from DSH’s live model catalog (including advertised reasoning efforts) or **DSH default**, which follows DSH’s configured default. The board stores the mapping in `dsh_roadmap_board_agents_v1`, not in the repository. New agents start unassigned. An unassigned agent or one whose mapping no longer resolves cannot be delegated to; the board shows why an existing mapping is unavailable.

In **Project agents**, choose **Link for Codex and Claude Code** to preview the four relative links into `.agent/`, then **Create links** to create the missing ones:

| Link | Target |
|---|---|
| `.claude/agents` | `../.agent/agents` |
| `.codex/agents` | `../.agent/targets/codex/agents` |
| `.agents/skills` | `../.agent/skills` |
| `.claude/skills` | `../.agent/skills` |

Claude Code reads the original Markdown agents directly. Codex reads the generated TOML files; edit the Markdown or use the board, not the TOML. Both tools link the whole skills directory. MCP and hooks are not linked. Commit the links and their contents (including the generated TOML) to share them. Existing conflicts stop setup without changing anything. If Git checks out links as plain files (`core.symlinks=false`), enable symlink support and check those paths out again.

## Milestone feedback inbox

Feedback on accepted work (a bug, an addition, a change) goes to the milestone's **Feedback inbox**, not back into the accepted task. Accepted tasks stay `done`. Feedback isn't scheduled work until you create or link a task. Only humans use the inbox: there are no agent tools for it.

```mermaid
flowchart LR
  F[Pending feedback] -->|Link to task| L[Linked]
  F -->|Close + reason| C[Closed]
  F -->|Create follow-up| D[Draft: task id + Markdown]
  D -->|you merge it into the base branch| P[Check publication]
  P -->|marker found in the task| L
  P -->|not yet| D
  P -->|id collision| R[Regenerate] --> D
  D -->|Cancel draft| F
```

- **Collect.** Every milestone row, including a milestone at 100%, has a **Feedback inbox** button with its pending count. Inside the inbox, choose **Add feedback**. A `done` task card offers **Give feedback**, which pre-fills that task as the source. Only non-blank text is required. The category (bug, addition, or change) is optional.
- **Open a session with it.** When the Host can start sessions, the capture form has **Open an agent session with this feedback**, on by default. **Send and open session** saves the item and opens a new agent session in the project's main working tree in one step; the board switches to it. The session claims no task. Its first prompt names the feedback ID, recaps the milestone (goal, tasks and their status), and carries the feedback text, category and source task, asking the agent to reproduce and report before any change. The item stays pending and lists its sessions (they survive a reload); **Open a session** on a pending item opens another one, and is the retry when a session could not open (the item is saved either way).
- **Triage.** The inbox opens on **Pending**. **History** lists linked and closed items. For a pending item, you can:
  - **Link to task**: pick any task in the roadmap, for example when the work is already tracked.
  - **Close**: enter a reason. The reason is required.
  - **Create follow-up**: create a new task. See the next item.
- **Create a follow-up task.** Enter a one-line title and the done criteria, one per line.
  - The destination is the item's milestone by default. You can select any other milestone in the roadmap.
  - **Prepare task** reserves the next free task ID. The inbox then shows the ID, the base commit, and the exact Markdown block, including the line `<!-- roadmap-feedback:<id> -->`.
  - While a draft exists, you can't link or close the item.
- **Publish it yourself.** The plugin never writes to the repository.
  1. On a branch from the base branch, add the copied block under the destination milestone in `ROADMAP.md`. Keep the marker line exactly as it is.
  2. Merge the branch into the base branch through your normal Git process.
  3. Choose **Check publication**. The plugin links the item once the marker appears inside the reserved task on the base branch. The board then reloads, and the new `todo` task counts toward its milestone's progress.
  
  Opening an inbox also checks its drafts. A draft found published there is linked, and the board reloads as well. Feature branches and uncommitted edits are never read.
- **Conflicts.**
  - **Collision**: the reserved ID is already taken on the base branch. The inbox shows the server's message and the marker line. If that task has the same title, it's probably your follow-up: add the marker line inside it and check again. Otherwise, choose **Regenerate task id** to reserve a new ID against the latest base.
  - **Duplicate or misplaced marker**: the message explains how to fix the roadmap.
  - **Cancel draft** drops the draft so you can link, close, or prepare it again. A cancelled ID is never reused. If the marker is already published correctly, the item is linked instead.
- **Linked items** show the target task's ID, title, and current status from the board. If the target leaves the roadmap, the inbox reports that the task is no longer in the roadmap. If the roadmap can't be read, the inbox reports that the status is unknown.
- **Errors and retry.** Errors appear inline in the inbox, and your typed text is kept. Unsent text in an inbox form is also kept in page memory while the board cannot show the milestone, for example when the base branch is briefly unreadable. A note says so, and the inbox reopens with your text when the roadmap is back. Saving or choosing Cancel clears it; reloading the page drops it. If someone else changed the item first (409), the item shows its latest state, and your unsent text stays available to copy. If the Host can't reach feedback storage or the roadmap (503), choose **Try again** to resend the same request.
- Counts come from `GET /api/roadmap-board/projects/<projectId>/feedback`. This single request reads feedback storage, not Git. A published draft stays pending until you check publication or open its inbox.

## Agent activity

A claimed task (`in_progress`, `blocked`, `review`) shows a live **Agents** tree: the claimant session (`main`) and its sub-agents at any depth, each with its model (and reasoning effort), preset, and **working** or **idle**. Click a row to open that session. Archived sessions are hidden.

```
● main      anthropic/claude (high)  preset: default   working
  └ ● impl-3  anthropic/claude                          working
  └ ● review-2                                          idle
```

The tree is in memory only. It follows the Host's session events live and, after a restart, is rebuilt from the session store the first time the board shows the task. Changes reach the board over the existing stream, at most once per second per project.

## Approve merges the task

When a task in `review` has a branch of its own (the claim's branch, not the base branch), **Approve** answers `202` and merges it in the background, one task per project at a time:

1. **Preflight**: the main working tree must be on the base branch, clean, with no merge, rebase, or cherry-pick in progress; the task worktree likewise on its branch. Otherwise the attempt is `blocked` and nothing changes.
2. **Rebase** the task branch onto the base branch in its worktree. A stop is aborted (`conflict`).
3. **Check**: when the rebase changed the branch, run the project's check command (board settings, `verifyCommand`) with `/bin/sh -c` in the worktree, bounded by `verifyTimeoutMs`. A failure (`check-failed`) keeps the rebase and merges nothing.
4. **Merge** `--no-ff` into the base branch in the main working tree. A stop is aborted (`conflict`).
5. **Clean up** with git's safe commands: `git worktree remove` (no `--force`) and `git branch -d`. Whatever git refuses is kept and named. Sessions are kept.

Every attempt is an `integrate` event on the timeline; conflicts and failed checks show on the card with their detail, and the task stays in `review`. A task without its own branch is approved as before. A `done` task whose branch is still unmerged shows **Merge**, which runs the same steps without changing its status.

Limits: the check runs with the Host's environment; the board never pushes; a Host restart mid-run can leave a rebase or merge in progress, which the next attempt reports as `blocked`; macOS/Linux only (`/bin/sh`).

## Install (web profile)

```bash
dsh plugin --profile web add /absolute/path/to/dsh-roadmap-board
```

or the `plugin_manager` tool with `action: install_bundle`, `target: /absolute/path/to/dsh-roadmap-board`. Then refresh the page and open **Roadmap** in the right sidebar.

## Configuration (`cordis.patch.yml`)

| Key | Default | Meaning |
|---|---|---|
| `baseBranch` | `main` | Branch the roadmap is read from (also editable per project on the board) |
| `roadmapPath` | `ROADMAP.md` | Path relative to the repository root |
| `pollIntervalMs` | `5000` | Minimum interval between base-branch head checks |
| `gitTimeoutMs` | `5000` | Timeout per git command |
| `maxEventsPerProject` | `5000` | Soft ledger cap; only notes are trimmed |
| `toolResultMaxChars` | `6000` | Bound of every tool result |
| `autoReleaseOnError` | `true` | Release a claim when its turn ends with an error |
| `verifyTimeoutMs` | `600000` | Timeout of the check command before a merge (min 1000) |

## Ledger retention and rollback

On a ledger write, a completed task whose ledger holds more than 50 events keeps its latest 50 in the active record (`dsh_roadmap_board_v2`) and moves older events to `dsh_roadmap_board_archive_v2`. This is the maximum before the note cap: when `maxEventsPerProject` is below 50, the project-wide cap can trim notes from those 50 as well. A checkpoint preserves the state needed to replay the retained events plus only the last claimant's worktree and branch, which a later `reopen` reuses. Active tasks are not compacted; the separate `maxEventsPerProject` soft cap can still trim notes from the active ledger. Archived events have no automatic expiry or cleanup, and the board does not expose an archive browser.

Normal board loads open only the active domain and derive task status from its checkpoints and retained events. They don't open or read the archive. The archive is read only when a new claimant needs the task's earlier feedback: the events archived up to the checkpoint's high-water mark are scanned, in sequence order, and their feedback is appended to the retained window's.

Storage reset at the Milestone/Task rename: this release starts fresh in `dsh_roadmap_board_v2` and `dsh_roadmap_board_archive_v2`. The old `dsh_roadmap_board` and `dsh_roadmap_board_archive` domains are left untouched and are never read. Rolling back to a pre-rename release reopens the old domains as they were at the rename; work recorded in the v2 domains is not carried over. Per-project settings (`baseBranch`, `roadmapPath` overrides) live in the project record, so they also reset to the `cordis.patch.yml` defaults.

Rolling back past M8 (approve merges): older releases refuse a ledger record that contains an `integrate` event (unknown kind). Before starting such a release, remove the `integrate` events from the affected project records (in a backup copy, then restore it), or stay on M8 and fix forward.

Back up `dsh_roadmap_board_v2` and `dsh_roadmap_board_archive_v2` together before upgrading, plus `dsh_roadmap_board_feedback_v1` (milestone feedback; independent of the ledger, so it can be restored on its own). To roll back to a release that cannot read checkpoints, stop the Host and restore the pre-compaction backup before starting the older release. Restoring that snapshot loses later changes unless you migrate them separately. To preserve post-backup history, first reconstruct the full ledger offline from a copy of both domains: for each project, merge retained events with archived events for that project's checkpointed tasks up through each task's checkpoint sequence (ignoring any later rows left by interrupted writes), deduplicate by sequence, and sort by sequence. Verify status and history, then replace the active records with the reconstructed ledger without checkpoint or sequence-floor fields. Don't downgrade directly against compacted records: the old release won't replay the archived prefix, and removing the archive won't restore it.

## Development

```bash
npm run build   # regenerate client.js and locale/*.json from client/ and locale/src/
npm run check   # generated files up to date + syntax
npm test        # node --test tests/unit tests/host (includes the architecture contract)
```

`client.js` and `locale/*.json` are generated: edit `client/*.js` and `locale/src/<lang>/*.json`, then run `npm run build`. Code structure and the rules for new features: [ARCHITECTURE.md](ARCHITECTURE.md).

For a cold-load measurement on the real DSH JSON backend, make the DSH storage packages and Zod available to Node (for example, via the profile's `node_modules` on `NODE_PATH`), then run:

```bash
ROADMAP_BENCHMARK_DSH=1 NODE_PATH="$HOME/.dsh/profiles/node_modules" node --test tests/host/ledger-compaction.test.mjs
```

The test reports elapsed time without enforcing a CI timing threshold. Without `ROADMAP_BENCHMARK_DSH=1`, the test uses a dependency-free JSON adapter for correctness coverage, not a real DSH timing measurement.

Design: [SPEC.md](SPEC.md) · architecture: [ARCHITECTURE.md](ARCHITECTURE.md) · module contracts: [CONTRACTS.md](CONTRACTS.md) · verified DSH APIs: [docs/DSH-API.md](docs/DSH-API.md).

## License

MIT
