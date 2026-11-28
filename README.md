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
| `roadmap_block(task_id, reason)` / `roadmap_unblock(task_id, text?)` | Report a blocker |
| `roadmap_submit_revision(type, content)` | Store an immutable `spec` or `plan` revision on the task this session holds in progress; returns its ID and read route, never the content |

Revisions are append-only: each submission gets a new UUID, and nothing updates or deletes an earlier one. The author is the submitting session, never a tool argument. Read one by ID with `GET /api/roadmap-board/projects/<projectId>/revisions/<revisionId>` (400 for a malformed or non-lowercase ID, 404 for an unknown ID or another project's revision, 405 for any other method).

The project is resolved from the session's working directory, so start each agent session inside a worktree of the repository.

## Start a task

A `todo` task whose dependencies are done shows two controls:

- **Start** creates the worktree `../<repo>-worktrees/<id>` on a new branch `task/<id>-<slug>` from the base branch, opens a new session in it, claims the task, and sends the agent a kickoff message. The board then opens the new session.
- **Claim here** claims the task for the sidebar's current session and sends it the kickoff. It shows only for that session's own project and is disabled while the session already holds a claim.

Start never deletes anything: if the branch or path already exists it stops with `worktree-exists`, and a later failure keeps the worktree and session and names them in the error. Both controls need the DSH session controller and working-directory service; without them `GET /api/roadmap-board/capabilities` reports `start: false` and the controls are hidden.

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
npm run check   # syntax
npm test        # node --test tests/unit tests/host
```

For a cold-load measurement on the real DSH JSON backend, make the DSH storage packages and Zod available to Node (for example, via the profile's `node_modules` on `NODE_PATH`), then run:

```bash
ROADMAP_BENCHMARK_DSH=1 NODE_PATH="$HOME/.dsh/profiles/node_modules" node --test tests/host/ledger-compaction.test.mjs
```

The test reports elapsed time without enforcing a CI timing threshold. Without `ROADMAP_BENCHMARK_DSH=1`, the test uses a dependency-free JSON adapter for correctness coverage, not a real DSH timing measurement.

Design: [SPEC.md](SPEC.md) · module contracts: [CONTRACTS.md](CONTRACTS.md) · verified DSH APIs: [docs/DSH-API.md](docs/DSH-API.md).

## License

MIT
