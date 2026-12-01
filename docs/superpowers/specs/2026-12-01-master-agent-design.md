# Master agent for board management

One project-level **Master** chat on the board. The human asks it about board status, has it draft or drop milestones, and has it manage project agents, their models and running sub-agents. The master only **proposes** changes; a human click on the board applies them.

Roadmap: milestone **M10** (§8). Every task follows AGENTS.md: code → code review → QA loop → human review.

## 1. Decisions

| Topic | Decision |
|---|---|
| Where | A project-level Master chat pane on the board (full and compact), embedded like the task chat. |
| Status updates | On demand only. The master answers from live board data; it never posts on its own. |
| Drop a milestone | Archive with a reason: a `roadmap-dropped` marker under the heading. Restorable. |
| Add a milestone | The master drafts the whole milestone (title, goal, tasks with Done when and Depends). |
| Agents | Create, edit and remove `.agent/agents` agents (M7.1) and map their models (M7.2). |
| Supervision | See running agents and sub-agents (M1.2 activity tree); message or stop one only when the human asks. |
| Session | One persistent session per project; "New conversation" starts a fresh one. |
| Master model | Built-in `master` role in the M7.2 mapping; default "DSH default". |
| Who applies a change | The board, after the human clicks Confirm on a proposal card. Roadmap changes are committed to the base branch with the M8 safety checks. Chat text never applies a change. |
| Out of scope | Event alerts and digests; starting tasks; a session picker; editing tasks inside an existing milestone. |

Like Approve & Merge (M8), a confirmed proposal is the human's approval for exactly the commit its card shows.

## 2. Architecture

A new feature folder `src/features/master/` (ARCHITECTURE.md). It imports only core and its own folder; `agents`, `activity` and session access are wired in through the composition roots.

| Unit | Purpose |
|---|---|
| `index.mjs` | Feature descriptor: `id`, `routes`, `tools`, `extendService`, `errors`. |
| `session.mjs` | Create or reuse the project's Master session; store its id in board storage; "New conversation". |
| `tools.mjs` | `master_*` tools built with the ToolKit. Each checks the caller is the project's registered Master session. |
| `proposals.mjs` | Pending proposal store and state machine. |
| `roadmap-edit.mjs` | Pure functions: render add / drop / restore as a `ROADMAP.md` diff and validate it by re-parsing. |
| `routes.mjs` | Human HTTP routes for the session and for proposals. |
| `errors.mjs` | Feature error codes (§6). |
| `client/NNN-master.js` | Master pane and proposal cards. Strings in `locale/src/{en,vi}/master.json`. |

The only core change is the `roadmap-dropped` marker in `src/core/parser.mjs` and its effect on status, claims and progress (§4).

## 3. Tools

All tools are refused with `not-master` unless the caller is the registered Master session of the project.

| Group | Tool | Effect |
|---|---|---|
| Read | `master_board_status` | Milestones, progress, tasks with status and claimant, open questions, blocked tasks, dropped milestones. |
| Read | `master_activity` | The activity tree: claimant sessions and sub-agents with name, model (+effort), preset, working/idle. |
| Read | `master_list_agents` | Project agents with description, mapped model, readiness, and invalid files with their error. |
| Propose | `master_propose_milestone_add` | Draft a new milestone with tasks. |
| Propose | `master_propose_milestone_drop` | Archive a milestone with a reason. |
| Propose | `master_propose_milestone_restore` | Remove the dropped marker. |
| Propose | `master_propose_agent_upsert` | Create or edit an agent file. |
| Propose | `master_propose_agent_remove` | Remove an agent file. |
| Propose | `master_propose_model_map` | Map an agent (or the `master` role) to a model. |
| Supervise | `master_message_session` | Send a message to a session in the activity tree. |
| Supervise | `master_stop_session` | Stop a working session in the activity tree. |

Propose tools return the proposal id and status; they never apply anything. Supervise tools act immediately because they do not change the repository or board records; they accept only sessions the activity tree currently lists, and the system prompt limits them to explicit human requests.

## 4. Data flow

```mermaid
sequenceDiagram
  participant You
  participant Master as Master session
  participant Board as Board service
  participant Git
  You->>Master: "drop M4, out of scope"
  Master->>Board: master_propose_milestone_drop(M4, reason)
  Board->>Board: render diff on base commit X, validate by re-parsing
  Board-->>You: proposal card (diff + Confirm/Reject)
  You->>Board: Confirm
  Board->>Git: base still X? tree clean? → commit "roadmap: drop M4 — reason"
  Board-->>Master: result (applied, commit id)
```

**Proposal record:** id, project, master session id, kind, payload, rendered diff, base commit and file hash it was drafted on, warnings, status (`pending`, `applied`, `rejected`, `stale`), reject reason, timestamps. Stored in board storage; survives a restart.

**Validation before a card appears:**
- The resulting `ROADMAP.md` parses without new errors.
- A new milestone gets the next free `M<n>`; task ids are `M<n>.1…`; ids are unique across milestones and tasks.
- Every Depends names an existing task or a task in the same draft.
- Agent proposals pass M7.1 validation; model proposals name a route in the live catalog or "DSH default".
- A failure returns `proposal-invalid` to the master with the reason; no card is created.

**Confirm** (`POST /proposals/:id/confirm`, human route only; no tool can call it):
- Roadmap proposals: the base commit and file hash still match the draft, the main tree is clean and no merge is running (M8 checks); then write `ROADMAP.md` and commit `roadmap: <add|drop|restore> M<n> — <title or reason>` to the base branch. Otherwise refuse with `proposal-stale` or `base-busy` and change nothing.
- Agent and model proposals: call the M7.1 / M7.2 services; their conflict errors (for example `agent-conflict`) mark the proposal `stale`.
- The result (applied with commit id, or the refusal) is delivered to the Master session.

**Reject** (`POST /proposals/:id/reject`, optional reason): the proposal becomes `rejected` and the reason is delivered to the Master session.

**Dropped marker:**

```markdown
## M4: Review visual design artifacts
<!-- roadmap-dropped: 2026-12-01 | Out of scope after kanban redesign -->
```

- The milestone stays in place, so the diff is one line and task ids and ledger history stay stable.
- Its `todo` tasks have status `dropped`; claimed, in-review and done tasks keep their status so running work is never broken. A claim of a dropped task is refused with `milestone-dropped`. The milestone is excluded from overall progress and has no Kanban chip; its `dropped` tasks have no card, while its claimed, in-review and done tasks keep their cards (and the session keeps its claim) until they finish.
- Tasks elsewhere that depend on a dropped task show a warning.
- The board shows dropped milestones collapsed in a "Dropped" group with date and reason.
- A drop proposal for a milestone with claimed or in-review tasks carries a warning listing the tasks and sessions. Claims are not released; the human decides.

## 5. Master pane and session

**Pane**
- A **Master** toolbar button on the full board (right pane) and the compact board (sidebar region with Back), using the embedded `conversation.content` factory as in the task chat.
- Header: project name, the master's model, **New conversation**.
- Proposal cards are rendered from the proposal store, not from chat text: kind, diff or agent/mapping summary, warnings, **Confirm** / **Reject** (optional reason). They survive a reload. A stale or closed proposal shows its state and has no actions.

**Session**
- First open creates the session: working directory = project root, model = `master` role, and a system prompt with the master's rules (answer from board data; propose, never apply; message or stop a session only when asked).
- The session id is stored per project. If it is archived, deleted or unreachable, the pane shows an error with **Retry** and **Start new**; it never creates a session silently.
- **New conversation** creates a new session and makes it the project's Master session. Pending proposals of the old session become `stale`.
- `master` is a built-in, non-removable row in the M7.2 mapping UI. Its selection is stored by the master feature (not in `.agent/`, since there is no agent file) and validated against the live catalog like any mapping. A change applies to the next new session; the header then shows "applies after New conversation".
- The rules are delivered as the session's first message (DSH creates sessions without a custom system prompt). The Master keeps the default DSH tools, so "propose, never apply" is a rule given to the agent, not a sandbox: only board changes are enforced (a proposal needs a human Confirm; the `master_*` tool gate admits only the Master). A stray file edit leaves the main tree dirty, and then Confirm answers `base-busy`. A read-only agent preset (`sessionController.create` accepts `agentPreset`) could enforce it; future work.

## 6. Errors

Defined in `src/features/master/errors.mjs` with `defineErrors`, except `milestone-dropped`, which the kernel throws on claim and therefore goes in core.

| Code | When |
|---|---|
| `not-master` | A non-Master session calls a `master_*` tool |
| `proposal-invalid` | The draft fails to parse or validate; no card |
| `proposal-stale` | Base, file or agent changed since the draft; nothing written |
| `proposal-closed` | Confirm or reject on an applied, rejected or stale proposal |
| `base-busy` | Dirty main tree or a merge in progress |
| `milestone-dropped` | Claim of a task in a dropped milestone |
| `session-not-supervisable` | Message or stop targets a session not in the activity tree |

## 7. Testing

New files only: `tests/unit/master*.test.mjs`, `tests/host/master*.test.mjs`.

| Layer | Covers |
|---|---|
| Unit | `roadmap-edit` add/drop/restore diffs, id allocation, Depends validation, parser round trip; the dropped marker (status, progress, claim refusal); proposal state machine; tool gate. |
| Host / real Git | Confirm commits exactly the shown diff; stale base, dirty tree and running merge refuse with nothing changed; proposals survive a restart; agent and model proposals go through the M7 services; New conversation stales old proposals. |
| GUI (QA) | Ask status; add and confirm a milestone; drop one and see it collapsed with its reason; restore it; edit an agent and remap its model; stop a working sub-agent on request; reload keeps everything. Full and compact boards, en and vi, light and dark. |

## 8. Roadmap: M10 Master agent

| Task | Done when | Depends |
|---|---|---|
| **M10.1** Dropped milestones | The parser records the marker; tasks show `dropped`; claim is refused with `milestone-dropped`; progress excludes them; the board shows a collapsed Dropped group with date and reason. Evidence: unit tests and GUI captures. | — |
| **M10.2** Master session and read tools | A persistent Master session per project with Retry / Start new on failure; the `master` role in the model mapping; the three read tools work and other sessions get `not-master`. Evidence: host tests with session ids. | M7.2 |
| **M10.3** Roadmap proposals and confirmed commit | Add, drop and restore proposals are validated; Confirm commits exactly the shown diff with the M8 checks; stale, dirty and busy cases refuse with nothing changed; proposals survive a restart. Evidence: real-Git fixture tests and commit ids. | M10.1, M10.2, M8.1 |
| **M10.4** Agent and model proposals and supervision | Agent upsert/remove and model mapping apply through the M7 services only after Confirm; message and stop work only on sessions in the activity tree. Evidence: host tests and file contents before and after. | M10.2, M1.2 |
| **M10.5** Master pane on the board | The pane on full and compact boards with header, New conversation, proposal cards and error states; independent QA runs the full GUI flow (§7). Evidence: recording with proposal, commit and session ids. | M10.3, M10.4 |
