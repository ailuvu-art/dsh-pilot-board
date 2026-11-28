# Start a task and agent activity on the board

Two roadmap tasks, delivered in this order:

1. **M1.1: Start a task from the board.** Adds a primary **Start** button and a secondary **Claim here** link.
2. **M1.2: Agent activity on task cards.** Shows a live tree of the agents working on a task: the claimant agent and its nested sub-agents, each with its state and model.

This spec replaces §2 of `2026-11-26-milestone-task-start-design.md`.

Both tasks follow the AGENTS.md gate: code → code review → QA loop → human review.

## 1. M1.1: Start a task from the board

The buttons appear on a **todo** task whose dependencies are all done:

| Control | Style | Action |
|---|---|---|
| **Start** | primary button | Creates a worktree and a new session, claims the task for that session, sends the kickoff message, and opens the session |
| **Claim here** | secondary link | Claims the task for the session the board sidebar is attached to and sends the kickoff message. No worktree is created. |

```mermaid
sequenceDiagram
  participant U as Human (board)
  participant P as Plugin
  participant G as git
  participant S as Session
  U->>P: Start
  P->>P: check the task is claimable
  P->>G: worktree add -b task/<id>-<slug> <repo>-worktrees/<id> <base>
  P->>S: sessionController.createSession({ cwd: worktree })
  P->>P: claim the task for the new session
  P->>S: kickoff message
  P-->>U: open the new session
```

**Start**

- The plugin runs `git worktree add` itself, by extending `src/git.mjs`. It does not depend on the experimental DSH worktree service.
- **Branch:** `task/<id>-<slug>`, for example `task/m1-1-start-a-task-from-the-board`.
  - `<id>` is the task ID in lower case, with `.` replaced by `-`.
  - `<slug>` is the title in lower case. Each run of characters other than `a-z` and `0-9` becomes a single `-`. Leading and trailing `-` are trimmed, and the slug is cut to at most 40 characters.
- **Path:** `<parent of main worktree>/<repoName>-worktrees/<id>`, for example `…/dsh-roadmap-board-worktrees/m1-1`.
- **Base:** the project's base branch.

**Claim here**

- Hidden when the board has no session, for example a project picked without a session.
- Disabled, with a tooltip that gives the reason, when the sidebar session:
  - already holds a claim,
  - is archived, or
  - is busy, meaning a turn is running.

**Kickoff message**

The plugin delivers this message into the session, which starts the agent:

> Work on roadmap task `<id>: <title>` (claimed for this session).
> Description: … Done when: …
> Follow AGENTS.md: code → code review → QA loop; call `roadmap_submit` only after QA approves. Record each gate with `roadmap_note`.

Delivery uses the same path as feedback delivery: `sessionController.resolveAgent`, then `followup`.

**HTTP**

- Endpoint: `POST /tasks/:id/start`, body `{ mode: 'new' | 'current', sessionId? }`. `sessionId` is required when `mode` is `current`.
- Response: `{ sessionId, worktree?, branch? }`.
- Errors use the existing error envelope and codes. New codes:
  - `worktree-exists`
  - `session-busy`
  - `start-unavailable`, returned when `sessionController` is absent

**Errors and safety**

- Check that the task is claimable before any side effect. If it is not, report the reason and do nothing.
- If the branch or path already exists, return `worktree-exists`. Nothing is created.
- If session creation or the claim fails after the worktree was created, keep the worktree and report its path. The plugin never deletes worktrees, branches, or sessions automatically. Since M8 (`2026-11-28-integrate-on-approval-design.md`), a human-confirmed Approve or Merge removes the task's worktree and deletes its branch with git's safe commands; sessions are still kept.
- Send the kickoff message only after a successful claim. If the kickoff fails, the claim stays and the error is reported.
- When `sessionController` is unavailable, hide both controls.

## 2. M1.2: Agent activity on task cards

The tree appears on every task with a claim, that is in `in_progress`, `blocked`, or `review`:

```
 └ 🟢 main · claude (high) · preset: default        working
    ├ 🟢 impl-3 · claude                            working
    └ ⚪ review-2 · claude                          idle
```

```mermaid
flowchart LR
  E[session/event feed] --> T[activity tracker, in memory]
  Q[sessionQuery.filterSessions by parentSession] -->|rebuild after restart| T
  T --> V[task view JSON: activity]
  V -->|existing SSE| C[card tree]
```

**Row fields**

- **Name:** `main` for the claimant session, or the sub-agent's `subagent/descriptor` label.
- **Model:** provider and model, plus the reasoning effort when it is set.
- **Preset:** the agent preset.
- **State:** `working` between `turn/start` and `turn/end`, otherwise `idle`.
- **Link:** clicking a row opens that session.

**Sub-agents**

- Every session whose `parentSession` chain reaches the claimant session, at any depth.
- Archived sessions are hidden.

**Sources**

- **Live:** the `session/event` feed with `{ global: true }`, filtered to the kinds `turn/start`, `turn/end`, `model/selection`, `agent-preset/selected`, and `subagent/descriptor`, plus the session header (`parentSession`).
- **After a restart or on first view:** `sessionQuery.filterSessions` by `parentSession`, walked recursively. For each session, read the latest model, preset, and descriptor from that session's events.

**Storage and limits**

- Nothing new is stored. The tracker is in memory only, and the ledger and storage schema do not change.
- Updates are pushed over the existing SSE stream, throttled to at most one push per project per second.
- Out of scope: token and cost figures, and the tool each agent is currently running.

**View shape**

The board view adds this to each task with a claim:

```ts
activity: { sessionId; name; provider?; model?; effort?; preset?; state: 'working' | 'idle'; children: Activity[] } | null
```

## 3. Testing

**M1.1**

- `git.mjs`: worktree add, branch naming, and slug edge cases (unicode, long titles, an empty slug), tested with a real temp repo.
- Start service, using a fake controller:
  - success for `new` and for `current`
  - not claimable: no side effects
  - `worktree-exists`
  - claim fails after the worktree is created: worktree kept, no kickoff
  - kickoff fails: claim kept
- API: route validation.
- Client: the controls render, the disabled reasons, and both controls hidden without a controller.
- QA in the live GUI: Start opens a new session in a new worktree, with the task claimed and the agent working. Claim here does the same in the sidebar session.

**M1.2**

- Tracker: folding the event feed, the nested tree, idle and working transitions, rebuild from a fake `sessionQuery`, and archived sessions hidden.
- View: `activity` is present on claimed tasks.
- Client: the tree renders in en and vi.
- QA in the live GUI: while the agent runs sub-agents, the card shows them working and then idle.
