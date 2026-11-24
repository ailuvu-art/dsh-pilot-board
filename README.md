# dsh-roadmap-board

One board for the phases and plans of a project. Agents in any git worktree claim, note, and submit plans; you watch progress live in the right sidebar and approve or send feedback.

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
- **Only a human marks a plan done.** Agents can claim, note, block, unblock, and submit; the tools enforce it.

## ROADMAP.md format

```markdown
# Roadmap: Project name

## P1: Foundation
Goal: optional phase text.

### P1.1: CI setup
Optional description (Markdown).
- Done when: pipeline green on PR
- Depends: —

### P1.2: Database schema
- Depends: P1.1
```

Phase IDs are `P<n>`, plan IDs `P<n>.<m>` under their phase. Errors (duplicate ID, plan outside its phase, unknown dependency, cycle, status for a removed plan) show at the top of the board with line numbers.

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
- A claim is released automatically when its session's turn ends with an error, when the session is archived, or when feedback cannot be delivered. A plan in `review` is never auto-released.
- Feedback arrives in the claimant session as an ordinary user message; the agent fixes and calls `roadmap_submit` again.

## Agent tools

| Tool | Purpose |
|---|---|
| `roadmap_status` | Phases with %, plans with status/claimant, what you can claim |
| `roadmap_claim(plan_id)` | Take a plan; returns description, done criteria, earlier feedback |
| `roadmap_note(plan_id, text)` | Progress note on the timeline |
| `roadmap_submit(plan_id, summary)` | Hand in for review |
| `roadmap_block(plan_id, reason)` / `roadmap_unblock(plan_id, text?)` | Report a blocker |

The project is resolved from the session's working directory, so start each agent session inside a worktree of the repository.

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

## Development

```bash
npm run check   # syntax
npm test        # node --test tests/unit tests/host
```

Design: [SPEC.md](SPEC.md) · module contracts: [CONTRACTS.md](CONTRACTS.md) · verified DSH APIs: [docs/DSH-API.md](docs/DSH-API.md).

## License

MIT
