# SPEC — `dsh-roadmap-board` v1 (MVP)

One board that shows the progress of a project's milestones and tasks while several agents work on them from different git worktrees. A human reviews submitted tasks and approves them or sends feedback.

## 1. Goals and non-goals

**Goals**

- See the progress of every milestone and task of a project on one board, whichever worktree the agent works in.
- Prevent two agents from working on the same task at the same time (claim).
- Keep a timeline of who did what and when.
- Approve a submitted task, or send feedback that reaches the agent working on it.

**Non-goals (v2 or later)**

- Writing status back into `ROADMAP.md` (for example ticking checkboxes).
- Gantt charts, estimates, GitHub Issues sync.

## 2. Core decision: structure in git, status on the Host

| Concern | Where it lives | Who writes it |
|---|---|---|
| Milestones, tasks, descriptions, done criteria, dependencies | `ROADMAP.md`, read from the **base branch** | Human or agent, through normal git commits |
| Status, claims, timeline | Host ledger (plugin storage, outside the repo) | `roadmap_*` agent tools and board actions |

Reasons: if each worktree edited status inside `ROADMAP.md`, every branch would carry a different status and merges would conflict. A ledger outside the repo is shared by all worktrees.

```mermaid
flowchart LR
  RM["ROADMAP.md<br/>(base branch)"] -->|git show base:path| H
  subgraph H[Host plugin]
    P[Parser] --> S[RoadmapService]
    S <--> L[(Ledger<br/>keyed by project id)]
  end
  A1[Agent @ worktree A] -->|roadmap_* tools| S
  A2[Agent @ worktree B] -->|roadmap_* tools| S
  S -->|SSE| UI[Board tab<br/>right sidebar]
  UI -->|approve / feedback / release| S
  S -->|feedback as follow-up| A1
```

## 3. Project identity

- **Project id** = SHA-256 (first 16 hex) of the realpath of `git rev-parse --path-format=absolute --git-common-dir`. All worktrees of one repository share it.
- **Base branch**: config `baseBranch` per project, default `main`. The board shows an error when the branch does not exist.
- **Roadmap path**: config `roadmapPath`, default `ROADMAP.md`, relative to the repository root.
- The roadmap is read with `git show <baseBranch>:<roadmapPath>` from any worktree of the project, so uncommitted edits and edits on feature branches are not shown until merged into the base branch. The board shows the base commit hash it parsed.
- Re-read triggers: board open, the "Reload" button, any `roadmap_*` tool call, and when the base branch head changes (checked at most every `pollIntervalMs`).

## 4. `ROADMAP.md` format

```markdown
# Roadmap: Project name

## M1: Foundation
Goal: free text for the milestone (optional).

### M1.1: CI setup
Free text description (optional, any Markdown).
- Done when: pipeline green on PR
- Depends: —

### M1.2: Database schema
- Depends: M1.1

## M2: Core features
### M2.1: Login
- Depends: M1.2, M1.1
```

Rules:

| Element | Syntax | Notes |
|---|---|---|
| Title | first `# ` heading | optional; `Roadmap: ` prefix stripped |
| Milestone | `## <ID>: <title>`, ID = `M` + digits | order in file = display order |
| Task | `### <ID>: <title>`, ID = `<milestone ID>.<digits>` | must sit under its milestone |
| Done criteria | bullet `- Done when: <text>` | optional, one per task; following lines indented past the bullet marker (no blank line between) continue the criteria |
| Dependencies | bullet `- Depends: <ID>[, <ID>…]` or `—` / `-` / empty | IDs of tasks in any milestone |
| Description | any other content under a task or milestone | shown as Markdown on the card |
| Feedback marker | `<!-- roadmap-feedback:<feedbackId> -->` on its own line (≤ 3 leading spaces, outside code blocks) | links a published follow-up task to its milestone feedback item (§10.2); recorded by the parser, never part of a description or criteria |

IDs are the stable keys: renaming a title keeps the status. Content outside these rules is ignored, not an error.

**Validation errors** (shown on the board, project stays readable):

- `duplicate-id` — the same milestone or task ID appears twice (the error also carries that `id`).
- `task-outside-milestone` — a task ID does not start with the enclosing milestone ID.
- `unknown-dependency` — `Depends` names an ID that does not exist.
- `dependency-cycle` — dependencies form a cycle.
- `legacy-id` — a milestone or task heading uses an old `P` ID (for example `## P1:`); the message hints "use M-ids".
- `orphan-state` — the ledger has status for a task ID no longer in the file. The status and its timeline are kept and listed under "Removed tasks".

## 5. Status model

States: `todo`, `in_progress`, `blocked`, `review`, `done`.

```mermaid
stateDiagram-v2
  [*] --> todo
  todo --> in_progress: claim (agent)
  in_progress --> review: submit (agent)
  in_progress --> blocked: block (agent)
  blocked --> in_progress: unblock (agent)
  review --> done: approve (human)
  review --> in_progress: feedback (human)
  in_progress --> todo: release (human) / auto-release on error
  blocked --> todo: release (human) / auto-release on error
  review --> todo: release (human)
  done --> in_progress: reopen (human)
```

| Transition | Actor | Preconditions |
|---|---|---|
| `claim` | agent | task is `todo`; every `Depends` task is `done`; the calling session holds no other active claim (`in_progress`, `blocked`, or `review`) |
| `submit` | agent | caller holds the claim; `summary` is non-empty |
| `block` / `unblock` | agent | caller holds the claim; `block` needs a `reason` and takes an optional `needsHumanInput` (`needs_human_input` on the tool, boolean); `true` marks the block as waiting for the human until the next block, unblock or release |
| `note` | agent | caller holds the claim (any active state) |
| `approve` | human | task is `review`; clears the claim |
| `feedback` | human | task is `review`; text non-empty; claim kept |
| `release` | human | task is `in_progress`, `blocked`, or `review` |
| `reopen` | human | task is `done`; reassigned to the last claimant's session when it still exists, otherwise moved to `todo`. The fold accepts a reopen with a `sessionId` only when it is that last claimant, ignores one with an empty `sessionId`, and never changes `lastClaimant` |
| `integrate` | human | task is `review` or `done`; records one merge attempt (`outcome` `merged` \| `conflict` \| `check-failed` \| `blocked`, `text`, `commit?`, `detail?`); status unchanged (§10.6) |

Rules enforced inside the service, not only in prompts:

- An agent can never move a task to `done`.
- One session holds at most one active claim (answer 2: no multi-claim).
- A claim belongs to a session id. Tool calls from any other session on that task fail with `not-claim-holder`.

### Auto-release on error (answer 1)

A claim is released automatically and the task goes back to `todo` when the claiming session:

- ends a turn with reason `error` (an LLM or runtime failure that stopped the turn), or
- is archived (`workspace/session-archived`), or
- is found gone when the service tries to reach it (`sessionController.resolveAgent` → `session/not-found`). DSH has no session-deletion event, so "deleted" means "unresumable".

A user cancel (`aborted` with cause `user`), any other `aborted`, `interrupted`, `forked`, or a normal turn end does **not** release. Auto-release writes a `release` event with `actor: "system"` and the cause, so the board shows why the task returned to `todo`. A task in `review` is never auto-released, because the work is already submitted.

## 6. Agent tools (Host)

All tools resolve the project from the calling session's working directory. They fail with `not-a-project` when the directory is not inside a git repository whose base branch contains the roadmap.

| Tool | Parameters | Result text |
|---|---|---|
| `roadmap_status` | `milestone_id?` | Roadmap title and base commit, each milestone with its percentage, each task with status and claimant; marks tasks the caller can claim now and the caller's own claim |
| `roadmap_claim` | `task_id` | Task title, description, done criteria, and any earlier feedback on this task |
| `roadmap_note` | `task_id`, `text` | Confirmation |
| `roadmap_submit` | `task_id`, `summary` | Confirmation; tells the agent to wait for review |
| `roadmap_block` | `task_id`, `reason`, optional `needs_human_input` (boolean) | Confirmation |
| `roadmap_unblock` | `task_id`, `text?` | Confirmation |
| `roadmap_submit_revision` | `type` (`spec`\|`plan`), `content` | New revision ID, type, task, author, content length and its read route; never the content |
| `roadmap_attach_artifact` | `revision_id`, `kind` (`html`\|`mermaid`), `title`, `content` | New artifact ID, the revision it is on, kind, title, length and its read route; never the content (§10.8) |

- Revisions (M3.1) are append-only rows in their own `revisions` table, outside the compactable ledger. The caller must hold the task `in_progress`; author and task come from that claim. Content is stored exactly. Read one with `GET /projects/:projectId/revisions/:revisionId` (lowercase canonical UUID). Since M3.3 a new row also stores `number` (v1, v2 … per task and type, assigned in the project write slot) and `at` (submission ms); M3.1 rows without them stay valid and sort first. The tool result names the version. Codes: `invalid-revision` (400, bad type or blank content), `invalid-revision-id` (400), `unknown-revision` (404, also for another project's revision), `revision-id-collision` (500), `unavailable` (503, no revision storage).

- The claim records `sessionId`, worktree path (repository toplevel of the caller), branch (`git branch --show-current`, or `HEAD@<sha7>` when detached), and time.
- Results are plain text, bounded to `toolResultMaxChars` (config, default 6000), never raw JSON.
- Errors use stable codes: `not-a-project`, `roadmap-invalid`, `unknown-task`, `already-claimed`, `dependencies-open`, `session-has-claim`, `not-claim-holder`, `invalid-transition`, `milestone-dropped` (409: the task's milestone is dropped, restore it first; see [docs/features/dropped-milestones.md](docs/features/dropped-milestones.md)).
- Start a task (§10.1) adds these codes (`STATUS_BY_CODE` in `src/core/errors.mjs`):

  | Code | HTTP | When |
  |---|---|---|
  | `worktree-exists` | 409 | The task branch, the worktree path, a registered worktree at that path, or a broken symlink there already exists; nothing was created |
  | `session-busy` | 409 | Mode `current`: the session is running a turn |
  | `session-archived` | 409 | Mode `current`: the session is archived |
  | `start-unavailable` | 503 | The Host has no `sessionController` (`create` + `resolveAgent`) or no `workingDirectory.set` |
  | `unknown-session` | 404 | Mode `current`: no working directory for the session |
  | `start-failed` | 500 | An unexpected failure after the worktree exists |
  | `no-working-tree` | 409 | Opening a session from feedback in a project without a main working tree (bare repository) |

- Milestone feedback (§10.2, HTTP only) adds these codes:

  | Code | HTTP | When |
  |---|---|---|
  | `unknown-milestone` | 404 | Adding feedback to, or preparing a follow-up task in, a milestone that is not in the roadmap |
  | `invalid-feedback` | 400 | Blank text, unknown category, a source task outside the milestone or not `done`, or a resolve without exactly one of an existing `targetTaskId` and a nonblank `reason`, or a non-integer `version`; for a conversion: a blank or multi-line title, blank criteria, marker-like text (`<!--`, `-->`, `roadmap-feedback:`), a non-boolean `regenerate` or `cancel`, both `cancel` and `regenerate`, or a title/criteria whose Markdown would not read back as the same task |
  | `unknown-feedback` | 404 | No feedback item with that id in the project |
  | `feedback-conflict` | 409 | The item is no longer `pending` or its `version` changed; link/close while a conversion is prepared; a second, different conversion; a regeneration without a task id collision; a reconcile or cancel with nothing prepared; a cancel while the item's marker is on the base branch in the wrong place. The body also carries the latest `feedback` record |
  | `feedback-unavailable` | 503 | The feedback storage domain cannot be opened or used; retryable |
  | `roadmap-missing` | 503 | Adding feedback, linking a task, preparing, reconciling or cancelling a conversion while the base-branch roadmap cannot be read; retryable |

## 7. Feedback delivery

When the human sends feedback:

1. The ledger records a `feedback` event, and the task goes to `in_progress`.
2. The service delivers this message to the claimant session as an ordinary follow-up turn (`agent.followup`), resuming the session if it is not live:

   ```text
   [Roadmap review] Feedback on M1.2 "Database schema":
   <feedback text>
   Address it, then call roadmap_submit again.
   ```

3. If the session no longer exists or cannot be resumed, the task is released to `todo` with the feedback kept in the timeline. The next claimant receives it in the `roadmap_claim` result.

The follow-up is a user message in the session log, so it is reconstructable from the log as DSH requires.

## 8. Board UI (right sidebar tab)

- **Header**: project picker (projects the ledger knows, plus the current session's project), roadmap title, base branch and commit, overall progress bar, and an icon toolbar: **Search** (reveals the search field; `/` focuses it), **Filter** (a popover of milestone chips; its badge counts the active filters and the board shows "Showing N of M tasks" with Clear filters), **Reload**, then **Subagent configuration** on the full board only (opens the project agents modal, M7.2) or **Open full board** in the compact sidebar only. Every toolbar button has an accessible name and a matching tooltip.
- **Milestone rows** (expandable): title, progress bar = done tasks ÷ all tasks, counts of `in_progress`, `review`, `blocked`.
- **Task cards**: ID and title, status badge, branch/worktree, claimant session link (opens the session), "updated N minutes ago", dependency chips (grey until done).
- **Review cards**: summary from `submit`, **Approve** and **Feedback** (text box) buttons.
- **Actions menu** per card: Release, Reopen (when allowed).
- **Embedded task chat** (docs/superpowers/specs/2026-11-30-embedded-task-chat-design.md): a Kanban card whose task has linked sessions (`chatSessionIds`) shows a **Chat** action. On the full board the chat opens as a right pane beside the board, with Close (below 900 px wide it covers the board); in the compact sidebar it replaces the board, with **Back**. The pane header shows the task id, title and status, and a session selector when more than one session is linked (latest first, the default). The body is the native DSH conversation of the selected session. A failed or unavailable chat shows a localized error with **Retry** (retains the session again) and **Open in DSH** (opens the session in DSH). Closing the chat returns to the board: the drawer selection and filters survive; the scroll is restored only when the pane hid the board. While the task is in review, the pane header offers **Approve & Merge** (the task has its own branch) or **Approve** (it does not), named with the task id. It uses the drawer's approval flow (§10.6/§10.7): Approve & Merge first shows the same confirmation (branch, base, check command, worktree removal, branch deletion) between the header and the conversation, and Confirm sends the shown `integrationToken` as `confirmation`; Approve without a branch of its own approves at once, as the drawer does. Cancel or Escape inside the confirmation closes only the confirmation and returns focus to the button. The button is unavailable (`aria-disabled`) while any integration runs or the request is in flight, and disappears when the task leaves review. The running step, the last integration outcome and a failed request show in the pane; the conversation stays mounted. Chat text never approves or merges, and the feedback box and revisions stay in the drawer.
- **Needs your input**: a task blocked with `needs_human_input` shows a "Needs your input" text badge on its card, in the attention strip and in its drawer; the badge opens that task's chat, or says there is no chat when none is linked. The badge is never inferred from the blocker text.
- **Timeline**: per task inside the card, and a project-wide view (newest first, filter by milestone).
- **Feedback inbox** (§10.2): every milestone row has an inbox entry with its pending count (one `GET /projects/:projectId/feedback` per board view); a `done` task card offers Give feedback with the task pre-filled. Pending/History views, link, close with a reason, create follow-up (prepare, publication instructions, Check publication, Regenerate on collision, Cancel draft). A link forces `POST /reload`. Multi-line done criteria render one line per criterion.
- **Errors**: validation errors from §4 at the top, with line numbers.
- **Live update**: the board subscribes to an SSE stream; every mutation pushes a new view. No client polling.
- Strings come from the `roadmapBoard` locale namespace (`en`, `vi`); colours only from `--dsw-alias-*` tokens.

## 9. Data model

Storage domains `dsh_roadmap_board_v2` (active ledger), `dsh_roadmap_board_archive_v2` (archived events), `dsh_roadmap_board_feedback_v1` (milestone feedback, §10.2), and `dsh_roadmap_board_agents_v1` (project agents, §10.7), version 1. The agents domain has tables `mappings` (by project and agent name) and `delegations` (reserved for delegation records). They start fresh at the Milestone/Task rename: the old `dsh_roadmap_board` and `dsh_roadmap_board_archive` domains are left untouched and never read, and rolling back to a pre-rename release reopens them as they were at the rename without the work recorded in v2.

```ts
interface ProjectRecord {          // table: projects, key = projectId
  projectId: string
  commonDir: string                // realpath of the git common dir
  repoName: string                 // basename of the main worktree
  baseBranch: string
  roadmapPath: string
  events: LedgerEvent[]            // append-only; capped by maxEventsPerProject (oldest notes dropped first)
  updatedAt: number
}

interface LedgerEvent {
  seq: number                      // monotonic per project
  taskId: string
  kind: 'claim' | 'note' | 'submit' | 'block' | 'unblock'
      | 'approve' | 'feedback' | 'release' | 'reopen' | 'integrate'
  actor: 'agent' | 'human' | 'system'
  sessionId?: string               // claimant for agent events
  worktree?: string
  branch?: string
  text?: string                    // note, summary, reason, feedback, or integration summary
  outcome?: 'merged' | 'conflict' | 'check-failed' | 'blocked'   // integrate only
  commit?: string                  // integrate: full sha of the merge (or base head when already merged)
  detail?: string                  // integrate: conflicts, check output or cleanup notes, ≤ 4000 chars (end kept)
  needsHumanInput?: true           // block only: the agent set needs_human_input; absent otherwise
  at: number                       // epoch ms
}
```

```ts
// Active domain dsh_roadmap_board_v2 also holds:
//   table revisions, key = revision UUID: Revision (§6), immutable
//   table decisions, key = revision UUID: { revisionId, projectId, taskId, entries: DecisionEntry[] } (§10.3)
//   table artifacts, key = artifact UUID: Artifact (§10.8), immutable
//   table revision_feedback, key = feedback UUID: RevisionFeedback (§10.8), append-only
interface FeedbackRecord {         // domain dsh_roadmap_board_feedback_v1, table feedback, key = encoding of [projectId, id]
  id: string
  projectId: string
  milestoneId: string
  sourceTaskId: string | null      // a done task of that milestone
  text: string                     // the original feedback, never rewritten
  category: 'bug' | 'addition' | 'change' | null
  actor: string                    // board actor ('human')
  createdAt: number
  version: number                  // 1 when added; +1 on resolution, conversion preparation, regeneration or cancel
  retiredTaskIds?: string[]        // task ids of cancelled drafts; never allocated again
  sessions?: { sessionId: string, at: number }[]  // agent sessions opened from this item (M6.4), oldest first
  status: 'pending' | 'linked' | 'closed'
  resolution: { actor: string; at: number; targetTaskId?: string; reason?: string } | null
  conversion?: {                   // optional (absent on items never converted, null after a cancel): the prepared follow-up task
    destinationMilestoneId: string
    title: string
    criteria: string               // normalized: lines trimmed, blank lines dropped
    taskId: string                 // reserved id, e.g. 'M2.3'
    baseCommit: string | null      // base-branch head when the draft was (re)generated
    actor: string
    createdAt: number
  } | null
}
```

The feedback domain opens lazily on the first feedback request and is never part of the task ledger: feedback does not change task status or milestone progress.

Task status and claims are **derived** by folding `events` in order; the fold is the only place that knows the state machine. The ledger never stores a separate status field that could disagree with the timeline.

```ts
interface BoardView {              // the one payload for REST and SSE
  v: 1
  project: { projectId, repoName, baseBranch, roadmapPath, baseCommit: string | null,
             verifyCommand: string }   // check run before a merge; '' = none
  title: string | null
  errors: { code: string; message: string; line?: number }[]
  milestones: { id; title; description; progress: { done: number; total: number };
                dropped: { date: string; reason: string } | null;   // roadmap-dropped marker
                tasks: TaskView[] }[]
  removedTasks: TaskView[]
  updatedAt: number
  integrating: { taskId: string; step: 'preflight' | 'rebase' | 'check' | 'merge' | 'cleanup' } | null   // in memory only
}

interface TaskView {
  id; title; description; doneWhen: string | null; depends: string[]
  status: 'todo' | 'in_progress' | 'blocked' | 'review' | 'done' | 'dropped'   // dropped: todo in a dropped milestone
  claim: { sessionId; worktree; branch; at } | null
  chatSessionIds: string[]         // the active claimant first, then earlier claimants by most recent claim, no duplicates; [] when never claimed
  lastSummary: string | null
  blockerReason: string | null     // the current block's reason, only while blocked
  needsHumanInput: boolean         // only while blocked by a block marked needs_human_input; never inferred from text
  timeline: LedgerEvent[]          // newest last, bounded
  target: { branch; worktree: string | null } | null   // the (last) claim's branch; null when none or detached
  integration: { outcome; text; at; commit?; detail? } | null   // the last integrate event
  mergeable: boolean               // done, has a target, and its branch is not in the base branch
  activity?: Activity | null       // REST/SSE only (§10.5): the claimant's agent tree on in_progress/blocked/review, else null
}

interface Activity {
  sessionId: string
  name: string                     // 'main' for the claimant, else the sub-agent's descriptor label (or a short id)
  provider?: string; model?: string; effort?: string; preset?: string
  state: 'working' | 'idle'
  children: Activity[]
}
```

## 10. HTTP API (web composition)

Base path `/api/roadmap-board`. Every route first applies `ctx.connection.requestRejection`.

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/projects` | — | `{ projects: { projectId, repoName }[] }` |
| GET | `/view` | `?projectId=` or `?sessionId=` | `BoardView` |
| GET | `/stream` | `?projectId=` | SSE of `BoardView` |
| POST | `/reload` | `{ projectId }` | `BoardView` |
| POST | `/tasks/:taskId/approve` | `{ projectId, merge?, confirmation? }` | `BoardView`; 202 + `BoardView` for a confirmed own-branch approval (§10.6); `merge: false` (boolean) approves without merging |
| POST | `/tasks/:taskId/merge` | `{ projectId, confirmation }` | 202 + `BoardView` (§10.6) |
| PUT | `/projects/:projectId/settings` | `{ baseBranch?, roadmapPath?, verifyCommand? }` | `BoardView` |
| POST | `/tasks/:taskId/feedback` | `{ projectId, text }` | `BoardView` |
| POST | `/tasks/:taskId/release` | `{ projectId, reason? }` | `BoardView` |
| POST | `/tasks/:taskId/reopen` | `{ projectId }` | `BoardView` |
| GET | `/capabilities` | — | `{ start: boolean }` |
| POST | `/tasks/:taskId/start` | `{ projectId, mode: 'new' \| 'current', sessionId? }` | `{ sessionId, worktree?, branch?, kickoff: { ok, code? } }` |
| GET | `/projects/:projectId/feedback` | — | `{ counts: { [milestoneId]: { pending, linked, closed, prepared } } }` |
| GET | `/projects/:projectId/milestones/:milestoneId/feedback` | — | `{ feedback: FeedbackItem[] }` |
| POST | `/projects/:projectId/milestones/:milestoneId/feedback` | `{ text, sourceTaskId?, category?, openSession? }` | 201 `{ feedback: FeedbackRecord, session?: FeedbackSession }` |
| POST | `/projects/:projectId/feedback/:id/session` | `{}` | `{ feedback: FeedbackItem \| null, session: { sessionId, kickoff: { ok, code? } } }` |
| POST | `/projects/:projectId/feedback/:id/resolve` | `{ version, targetTaskId?, reason? }` | `{ feedback: FeedbackItem }` |
| POST | `/projects/:projectId/feedback/:id/conversion` | `{ version, title, criteria, destinationMilestoneId?, regenerate? }` or `{ version, cancel: true }` | `{ feedback: FeedbackItem, preview: { taskId, baseCommit, markdown, destinationMilestoneId } }`; with `cancel`: `{ state: 'cancelled' \| 'linked', feedback: FeedbackItem }` |
| POST | `/projects/:projectId/feedback/:id/reconcile` | `{}` | `{ state: 'linked' \| 'awaiting-publication' \| 'conflict', feedback: FeedbackItem, conflict?: { kind, message, marker?, likelySame? } }` |
| GET | `/projects/:projectId/revisions[?taskId=]` | — | `{ revisions: RevisionSummary[] }` (§10.4) |
| GET | `/projects/:projectId/revisions/:revisionId` | — | `Revision` (§6) |
| GET | `/projects/:projectId/revisions/:revisionId/decision` | — | `DecisionView` (§10.3) |
| POST | `/projects/:projectId/revisions/:revisionId/decision` | `{ decision: 'approve' \| 'request-changes', reason?, expectedVersion }` | `DecisionView` (§10.3) |
| GET | `/projects/:projectId/models` | — | `{ models }` (§10.7) |
| PUT | `/projects/:projectId/agents/:name/model` | `{ selection }` | `{ agent: AgentView }` (§10.7) |
| GET | `/projects/:projectId/revisions/:revisionId/feedback` | — | `{ feedback: RevisionFeedback[] }` (§10.8) |
| POST | `/projects/:projectId/revisions/:revisionId/feedback` | `{ text, artifactId? }` | 201 `{ feedback: RevisionFeedback }` (§10.8) |
| GET | `/projects/:projectId/artifacts/:artifactId` | — | `Artifact` (§10.8) |

Errors: `{ code, message }` with the codes from §6 plus `unknown-project` (404), `integration-running` (409, another task of the project is being merged), `integration-confirmation-required` (409, missing or stale snapshot token), and `not-integrable` (409, merge of a task without its own branch, or no integrator on the Host). An error may carry extra fields (`feedback-conflict` adds `feedback`).

### 10.2 Milestone feedback

Post-acceptance feedback (docs/superpowers/specs/2026-11-28-milestone-feedback-design.md) is a human board action only: no agent tool reads or writes it. The actor is the board actor `human`, never a payload field.

- **Add** needs nonblank `text` and a milestone in the current roadmap. `sourceTaskId`, if given, must be a `done` task of that milestone.
- **Open a session** (M6.4). `openSession: true` on Add saves the item first, then opens a new agent session in the project's main working tree (the session controller of `/capabilities` `start`) and sends its first prompt: the feedback id, text, category and source task (title, status, done criteria), the milestone goal and every task of the milestone with its status, and an instruction to reproduce and report without changing code, the roadmap or the item. No task is claimed. The answer's `session` (`FeedbackSession`) is `{ sessionId, kickoff: { ok, code? } }`, or `{ error: { code, message, status } }` when the session could not open; the item is saved either way. `/session` opens another session for a `pending` item (the retry) and answers failures as HTTP errors: `start-unavailable` (503), `feedback-conflict` (409, not pending, or a follow-up task is prepared; a non-pending item comes back as `feedback`), `roadmap-missing` (503), `unknown-milestone` (404), `no-working-tree` (409, bare repository). Each opened session is appended to the item's `sessions: [{ sessionId, at }]` without changing `status` or `version`; if that record fails, the session is kept and `feedback` is `null` (Add answers the saved item instead).
- **Counts** (`GET /projects/:projectId/feedback`) answers each milestone's item counts by status for the whole project in one request, read from feedback storage only (no Git read), so the board shows every inbox count without one list per milestone. `pending` includes items with a prepared follow-up task (also counted in `prepared`); a draft that was published stays `pending` until its inbox is listed or reconciled. Milestones without feedback are absent. An unknown project is `unknown-project` (404).
- **List** returns the milestone's items oldest first. An unknown or removed milestone answers 200 with its stored history (empty when none), not 404, so feedback stays readable after a milestone is renamed or removed. A `FeedbackItem` is a `FeedbackRecord` (§9); a `linked` item adds `targetAvailable: boolean | null` and `target: { taskId, title, status, milestoneId } | null`, read from the current roadmap. A target that left the roadmap keeps `resolution.targetTaskId` with `targetAvailable: false`. While the roadmap cannot be read (`roadmap-missing`), the target is unknown: `targetAvailable: null` and `target: null`, never `false`.
- **Resolve** needs the item's current `version` and exactly one of `targetTaskId` (any task in the roadmap: link) or a nonblank `reason` (close). Mutations of one project are serialized, so of two resolutions with the same version exactly one wins; the other gets `feedback-conflict`.
- **Follow-up task (conversion).** The plugin never writes the repository; the human publishes the task through the project's normal Git process.
  - **Prepare** (`/conversion`) needs a `pending` item, its current `version`, a nonblank single-line `title` and nonblank `criteria` (one or more lines). `destinationMilestoneId` defaults to the item's milestone and may be any milestone in the roadmap. Under the project queue it reserves the next numeric task id in the destination after every roadmap task, every removed task with ledger state every other draft's id and every id retired by a cancel (`M2.3` after `M2.2`), persists `conversion` (version +1), then answers the preview. The Markdown is `### <id>: <title>`, `- Done when: <first criteria line>` with further lines indented two spaces, `- Depends: —`, and `<!-- roadmap-feedback:<feedbackId> -->` on its own line inside the task; it is verified to parse back as exactly that task. A draft changes no task state, count or progress.
  - **Repeat** prepare with the same destination, title and criteria returns the same draft (any version); different input is `feedback-conflict`. While a conversion is prepared, link/close are `feedback-conflict`.
  - **Reconcile** (`/reconcile`, and automatically for each prepared item when its inbox is listed) reads the latest committed base-branch roadmap. Exactly one marker for the item, inside the reserved task under the destination milestone → the item is `linked` to that task (version +1, `resolution.actor` = the preparing actor); a retry on a linked item answers `linked` again. No marker and no task with the reserved id → `awaiting-publication`, draft kept. Otherwise `conflict`, never resolved: `collision` (the reserved id is on the base branch without the marker; the conflict carries the exact `marker` line and `likelySame: true` when that task's title equals the draft's. If that task is this follow-up, add the marker line inside it and reconcile; otherwise regenerate), `duplicate-marker`, `misplaced-marker` (wrong task or milestone, outside a task, or under a duplicate heading of a task id, which the roadmap ignores; the message gives the recovery), `duplicate-task` (the reserved id appears twice, matched on the `duplicate-id` error's `id`). Feature branches and uncommitted edits are never read.
  - **Regenerate** (`/conversion` with `{ version, regenerate: true }`, current version) is allowed only while reconciliation reports `collision`: it re-allocates the id against the latest base, keeps title and criteria, and records the new `baseCommit` (version +1).
  - **Cancel** (`/conversion` with `{ version, cancel: true }`, current version) re-reads the base branch first. If the item's marker is already published correctly, the item is linked instead (`state: 'linked'`). If a marker is on the base branch but misplaced or duplicated, it is `feedback-conflict` (fix the roadmap first). Otherwise (not yet published, a collision, or the destination milestone removed) `conversion` becomes `null` and its task id is appended to `retiredTaskIds` (version +1, `state: 'cancelled'`): link, close and a new preparation are possible again. A retired id is never allocated again, to any item. A task block still only on an unmerged branch is not tracked after a cancel: merging it later adds an ordinary task, and if the item was prepared again its stale marker sits in the retired id, so reconciliation reports `misplaced-marker` instead of linking.
  - A prepared `FeedbackItem` adds `preview` and `publication: { state: 'awaiting-publication' | 'published' | 'conflict' | 'error', conflict?, error?: { code, message } }`. Listing never fails because of one item: an unreadable roadmap or a failed write is that item's `error` state, and the next list or reconcile retries. After a restart the persisted draft is reused; a second draft is never created.
- **Retries are not idempotent (deferred).** A `feedback-unavailable` 503 after a storage `unknown-state` during **add** may follow a write that was saved, so a retry can create a duplicate item; the human closes the duplicate with a reason.

### 10.1 Start a task

`start` in `/capabilities` is true only when `sessionController` (`create` + `resolveAgent`) and `workingDirectory.set` are available. `POST /tasks/:taskId/start` (`src/features/start/service.mjs`) runs these steps in order:

| Mode | Steps |
|---|---|
| `new` | check the task is claimable → create the worktree → create a session in the workspace of the repository root → move it into the worktree (`workingDirectory.set`) → claim → send the kickoff |
| `current` (needs `sessionId`) | check archived / busy → read the session's working directory → check it is in the same project (`not-a-project` otherwise) → check the task is claimable → claim → send the kickoff |

- **Naming** (`worktreeTarget` in `src/core/git.mjs`): branch `task/<id>-<slug>` from the base branch; path `<parent of main worktree>/<repoName>-worktrees/<id>`.
- **Kickoff** (`kickoffMessage`): task id and title, description, done criteria, and the AGENTS.md gate. When the task has earlier review feedback, which `claim` returns, the kickoff lists every item, as `roadmap_claim` does.
- **Never deletes.** A failure after the worktree exists keeps the worktree, and the session when one was created, and names them in the error message. A failed kickoff keeps the claim and returns `kickoff: { ok: false, code }`.
- **Busy** comes from a best-effort turn tracker (`turn/start` / `turn/end`): a turn still running across a Host restart counts as idle.
- **Board**: a `todo` task whose dependencies are done shows **Start** (primary) and **Claim here** (link). Claim here appears only for the sidebar session's own project and is disabled while that session holds a claim. After a Start the board opens the new session, with up to 5 attempts.

### 10.3 Decisions on revisions

A human decision (M3.2, docs/superpowers/specs/2026-11-28-revision-decisions-design.md) names one exact revision ID; nothing resolves "the latest revision", so approving v1 never approves v2. Decisions live in their own `decisions` table keyed by revision ID; the revision row stays immutable. The actor is the board actor `human`, never a payload field.

- `decision` is `approve` or `request-changes`. `request-changes` needs a nonblank `reason` (stored exactly); `approve` takes an optional one (blank → `null`). A reason is at most 10,000 characters.
- `expectedVersion` is required: the decision version the caller's view showed (0 when undecided). It is compared under the project write slot; a mismatch is `stale-decision` (409, body adds `currentVersion`) and writes nothing. Of two decisions on the same version exactly one wins.
- A newer decision appends to the history. `DecisionView` = `{ revisionId, projectId, taskId, version, current: { version, decision, reason, actor, at } | null, history }`; an undecided revision is version 0 with `current: null`.
- Codes: `invalid-revision-id` (400), `unknown-revision` (404, also another project's revision), `invalid-decision` (400, bad `decision`, `expectedVersion` or reason type/length), `decision-reason-required` (400), `stale-decision` (409), `unavailable` (503, no decision storage). Other methods → 405 `Allow: GET, POST`.

### 10.4 Reviewing revisions on the board

M3.3 (docs/superpowers/specs/2026-11-28-revision-review-board-design.md). `RevisionSummary` = the revision without `content`, plus `version` (its 1-based position among the task's revisions of that type, ordered by `number`, `at`, ID), `length` (characters) and `decision` (the `DecisionView`, or `null` without decision storage). The list is sorted by task, then type (the order of the `roadmap_submit_revision` type enum), then version. Codes: `unknown-project` (404), `unavailable` (503, no revision storage); other methods 405 `Allow: GET`.

- Storing a revision or recording a decision republishes the project's current BoardView, so an open board re-reads the list.
- A task card with revisions shows a collapsed section with the count and how many await a decision. Each revision shows its type and version, full ID, author, time and current decision; opened, its content (plain text), its decision history (newest first, with reasons) and the decision form: one reason box, Approve (reason optional) and Request changes (needs a reason). A decision carries the version the row showed; `stale-decision` shows a notice, keeps the reason draft and re-reads the list.
- Compare: for a type with two or more revisions, pick two (default previous → latest) for a line diff; very large inputs show a notice instead.

### 10.5 Agent activity on task cards

Every claimed task (`in_progress`, `blocked`, `review`) carries `activity`: the claimant session (`main`) and every sub-agent below it at any depth (`origin: 'subagent'` and a `parentSession` chain that reaches the claimant). Archived sessions are hidden. Clicking a row opens that session.

- **Live** (`src/features/activity/service.mjs`, `createActivityTracker`): the global `session/event` feed. `turn/start` → working, `turn/end` → idle; `request/header` (the route a request used; an adapter-defaulted effort is dropped) and `model/selection` (latest wins) give the model (+effort); `agent-preset/selected` the preset; the session's own `subagent/descriptor` label the name (never an inherited one of a fork). A sub-agent first seen live is filled in from its log once.
- **Rebuild**: on the first view of a claimant (after a restart, too), `sessionQuery.filterSessions([])` lists the sessions; the claimant's subtree is folded from each session's log (`inspectSession`, else `readSession`). An open turn in the log counts as working only for a live session. Live facts win over the log. A failed rebuild is logged and retried after 30 s.
- **Storage**: none. The tracker is in memory; the ledger and the storage schema are unchanged. The agent tools (`roadmap_status`) do not carry `activity`.
- **Push**: an activity change re-sends the project's view on the existing SSE stream, at most once per second per project, and only when some task's `activity` changed.

### 10.6 Merge on approval

Design: `docs/superpowers/specs/2026-11-28-integrate-on-approval-design.md`; code: `src/features/integration/service.mjs`.

- **Approve** of a `review` task with an own branch and **Merge** of a `done` task with an own branch require the `confirmation` copied from that task's `integrationToken`. It binds the displayed task, checkout, base branch and verification command. The dialog keeps the snapshot it opened with. Missing or stale confirmation is rejected before integration Git with `integration-confirmation-required` (409); reopen the confirmation on the latest view. Accepted requests return 202. An approval with no own branch, or an explicit `merge: false`, returns 200 without integrating. Missing integration support cannot silently approve an own-branch task.
- One integration per project (`integration-running`); `BoardView.integrating` shows its step. An in-memory `viewRevision` orders publications within the Host; a late HTTP answer cannot replace a newer SSE view.
- Preflight verifies the clean base checkout and the task worktree's registration, common directory and full branch. The run pins the base commit, rebases the task onto it, and pins the resulting task commit. A configured `verifyCommand` runs in the task worktree when rebase changes the tip; the obligation is persisted across interrupted, blocked or failed attempts and checked even when the next rebase is a no-op. Clearing the configured command explicitly disables the check.
- Before merge the run revalidates the task target, checkout identities and exact tips, then merges the pinned task commit with `--no-ff`. Cleanup revalidates the checkout and proves the exact task tip is in the base; worktree removal never uses force, and branch deletion compares the expected task and base refs before deleting. A stopped Git operation reports `conflict` only if safely aborted. Unexpected errors (including abort failure) are recorded as `blocked`; a cleanup error preserves and annotates an already-proven merge.
- `merged` then approves in approve mode. If approval fails, the task stays in `review`; a retry finding the branch gone and the recorded commit in the base branch only approves.
- The board never pushes. The check runs with the Host's environment. A Host restart mid-run can leave a rebase or merge in progress; the next attempt reports it as `blocked`. macOS/Linux only.

### 10.7 Project agents

M7.1 (docs/superpowers/specs/2026-11-28-agent-directory-design.md §2–§3). Files live in `.agent/agents/<name>.md` of the project's main working tree; every directory on the way must be a real directory (never a link). `AgentView` = `{ name, description, body, hash, error, model: Selection | null, status: 'not-assigned'|'invalid'|'ready'|'model-unavailable', route?, reason? }`; `hash` is the sha256 of the file text (`null` for an entry that is not a regular file or is larger than 64 KB: the board cannot edit or remove it), `error` is why the file is invalid or `null`.

- `GET /projects/:projectId/agents` → `{ agents: AgentView[] }`, sorted by name; `[]` without the directory. Invalid files are listed with `error` and `status: 'invalid'`.
- `POST /projects/:projectId/agents` `{ name, description, body }` → 201 `{ agent }`. Creates the file; an existing name is `agent-conflict`.
- `PUT /projects/:projectId/agents/:name` `{ description, body, hash }` → `{ agent }`. `hash` is the file the editor saw; frontmatter lines other than `name`/`description` are kept.
- `POST /projects/:projectId/agents/:name/remove` `{ hash }` → `{ removed: name }`. Deletes the file only when `hash` matches.
- Codes: `invalid-agent` (400, bad name, description, body or missing hash), `agent-not-found` (404), `agent-invalid` (422, `.agent` or `.agent/agents` is not a real directory), `agent-conflict` (409, body adds `agent`: the file as it is now), `agents-unavailable` (503), `unknown-project` (404), `not-a-project` (400, bare repository). Other methods → 405.
- `GET /projects/:projectId/models` → `{ models: { default, choices, failures } }`, using the live DSH catalog. `default` is the configured route or `null`; choices include provider/model IDs and display names and their advertised reasoning efforts.
- `PUT /projects/:projectId/agents/:name/model` `{ selection }` → `{ agent: AgentView }`. `Selection` is `{ kind: 'default' }` (follow DSH default) or `{ kind: 'route', provider, model, reasoningEffort? }`. `selection: null` clears the mapping via the API. The board dropdown offers only live catalog entries and DSH default; unassigned and retired routes are disabled displays, not selectable choices.
- Model codes: `invalid-model` (400, invalid selection), `model-unavailable` (409, explicit route cannot run), `models-unavailable` (503, catalog cannot be read). A stored mapping that no longer resolves remains visible with `status: 'model-unavailable'` and a `reason`. No fallback model is used.
- Writes are atomic (temporary file + rename) and serialised per project. The board never commits.

**M7.4 CLI links:** `LinkState` = `{ path, target, state: 'missing'|'linked'|'conflict', detail? }`.

- `GET /projects/:projectId/agent-links` → `{ links: LinkState[] }`, a read-only preview of the four relative links into `.agent/`.
- `POST /projects/:projectId/agent-links` `{}` → `{ links: LinkState[], warning? }`. Ensures real directories for the targets and link parents, refreshes generated Codex TOML, and creates missing links without replacing existing paths. `warning` names hand-written files in `.agent/targets/codex/agents` that were kept instead of regenerated; the board shows it.
- Agent create, update and remove answers may also carry `warning` when the Codex copy could not be updated; the Markdown save itself succeeded.
- `link-conflict` (409, body adds `links`) reports conflicting paths. Conflicts found before setup leave the project unchanged; a path that changes during setup also stops with `link-conflict`. `agents-unavailable` (503); other methods → 405 (`Allow: GET, POST`).

### 10.8 Artifacts and feedback on a revision

M4.1 (docs/superpowers/specs/2026-11-29-revision-artifacts-design.md). Both name exactly one revision ID; publishing a newer revision never moves, copies or hides them.

- `Artifact` = `{ id, projectId, taskId, revisionId, kind: 'html'|'mermaid', title, content, author, at }`, attached with `roadmap_attach_artifact` by the session holding that revision's task `in_progress`. Title: one nonblank line ≤ 200 characters; content: nonblank, ≤ 200,000 characters. Immutable. Codes: `invalid-artifact` (400), `invalid-revision-id` (400), `unknown-revision` (404), `not-claim-holder` (403, no in-progress claim or another task's revision), `unavailable` (503).
- `RevisionFeedback` = `{ id, projectId, taskId, revisionId, artifactId: string|null, text, actor, at }`, posted by the board (actor `human`, never a payload field). Text nonblank ≤ 10,000 characters; `artifactId` must be an artifact of the same revision. Append-only. Codes: `invalid-feedback` (400), `invalid-artifact-id` (400), `unknown-artifact` (404, also an artifact of another revision), `unknown-revision` (404), `unavailable` (503). Other methods 405 `Allow: GET, POST`.
- `GET /artifacts/:artifactId`: `invalid-artifact-id` (400), `unknown-artifact` (404, also another project's), `unavailable` (503); other methods 405 `Allow: GET`.
- `RevisionSummary` (§10.4) also carries `artifacts` (each without `content`, plus `length`) and `feedback`, each oldest first; `[]` without their storage. Attaching or posting feedback republishes the BoardView.
- Board: an opened revision lists its artifacts (kind, title, full ID, author, time; **Show source** as plain text — previews are M4.2/M4.3) and its feedback (newest first, with the artifact it is about) and a feedback form with a target select (the revision or one of its artifacts). The collapsed row shows the artifact and feedback counts.

### 10.9 QA reports per criterion and tested commit

See [docs/features/qa-reports.md](docs/features/qa-reports.md) (M5.1: `roadmap_report_qa`, `GET /projects/:projectId/qa-reports`, `/qa-evidence/:evidenceId`).

### 10.10 Master agent

See [docs/features/master.md](docs/features/master.md) (M10.2: one Master session per project, `master_*` read tools, `/projects/:projectId/master` routes).

## 11. Configuration (`cordis.patch.yml`)

| Key | Default | Meaning |
|---|---|---|
| `baseBranch` | `main` | Branch the roadmap is read from |
| `roadmapPath` | `ROADMAP.md` | Path relative to the repo root |
| `pollIntervalMs` | `5000` | Minimum interval between base-branch head checks while a board is open |
| `gitTimeoutMs` | `5000` | Timeout of each git command |
| `maxEventsPerProject` | `5000` | Ledger cap |
| `toolResultMaxChars` | `6000` | Bound of every tool result |
| `autoReleaseOnError` | `true` | §5 auto-release |
| `verifyTimeoutMs` | `600000` | Timeout of the check command before a merge (§10.6); min 1000 |

Per-project overrides of `baseBranch` and `roadmapPath`, and the project's `verifyCommand` (one line, ≤ 1000 chars, blank clears it), are stored on the `ProjectRecord` and editable from the board.

## 12. DSH integration points

Verified in the installed DSH source (0.2.2-rc.5) or in the working `dsh-working-note` plugin:

- Storage: `ctx.storageDomain.open(spec)` → `domain.table(name)` with `get/put/entries`.
- Tools: `ctx.tools.register({ name, description, parameters, output, presentCall, execute(args, exec) })`; the session from `exec.agent.session.header.id`.
- HTTP: `ctx.webServer` + `ctx.connection.requestRejection`.
- Follow-up turn: `agent.followup(createUserMessage({ content: [{type:'text', text}], source: {kind:'user'} }))`; returns void.
- Resume a non-live session: `ctx.sessionController.resolveAgent(sessionId)` → `{agent} | {error}` (web composition only; skip archived ids via `ctx.workspaceRegistry.archivedSessionIds`).
- Session cwd: `ctx.workingDirectory.get(exec.agent.session)`.
- Turn end: `ctx.on('session/event', (session, event) => …, { global: true })`, `event.type === 'turn/end'`, `event.data.reason.kind`.
- Archive: `workspace/session-archived` event.
- Right sidebar: `sidebar.right.pane.tab` slot + `ctx.sidebarRightTabs.register`.
- Embedded task chat (Client):
  - Each board entry declares one session-scoped child slot: `roadmap.task.conversation` on the `main` panel, `roadmap.task.conversation.sidebar` on `sidebar.right.pane.tab` (`children: { [slot]: { kind: 'single', scope: 'session' } }`; a slot has exactly one declarer). The renderer injects `SessionProvider` and `renderSlot`; the pane wraps the slot in `SessionProvider` for the selected session, never the surrounding one.
  - The child slot body renders DSH's `conversation.content` factory (`variant: 'embedded'`) with its `views` slot fixed to the chat view.
  - The target session is held with `ctx.sessions.retain(sessionId, { source: 'roadmap-task-chat', signal })` and released on switch, close and unmount.
  - `sessions` is resolved lazily per open through `ctx.get('sessions')` and is **not** in the Client `inject` list: this Cordis has no optional inject, so a required one would hold the whole board in a shell without it. A missing service is an explicit error in the pane.

All verified in S0; evidence in `docs/DSH-API.md`. Still to check in a browser: `ctx.uiWorkspace.openSession(sessionId)` for the claimant link.

## 13. Package layout

Plain ESM, no dependencies. Code is split into a **core** (kernel) and **feature modules**; see [ARCHITECTURE.md](ARCHITECTURE.md) for the rules every change follows.

```text
index.mjs                    Host entry: name, inject, Config, apply (wiring)
src/core/                    kernel: never imports a feature
  config, errors, ledger, parser, git, store, lifecycle
  service.mjs                kernel RoadmapService: projects, views, ledger, task lifecycle, Kernel port
  http.mjs, routes.mjs, sse.mjs     router + request helpers, core routes, live stream
  tool-kit.mjs, tools.mjs           tool helpers, core roadmap_* tools
src/features/<id>/           one folder per feature: index.mjs descriptor (+ routes, tools, service, errors)
  activity, agents, integration, milestone-feedback, questions, revisions, start
src/features/index.mjs       feature registry (sorted)
src/service.mjs, api.mjs, tools.mjs, domain.mjs   composition roots
client/NNN-*.js              board client fragments, concatenated in name order
locale/src/<lang>/*.json     copy fragments
client.js, locale/<lang>.json   GENERATED by `npm run build`; never edit by hand
scripts/build.mjs            the build and its `--check`
cordis.patch.yml, package.json, icon.svg, README.md
tests/unit, tests/host       node --test; tests/unit/architecture.test.mjs guards the structure
```

## 14. Build steps

| Step | Content | Exit check |
|---|---|---|
| S0 | Verify the open APIs in §12, scaffold package, install as a link into the web profile | plugin loads with no errors |
| S1 | Parser + ledger fold + unit tests | all transitions and validation errors tested |
| S2 | Service + store + `roadmap_*` tools | an agent in two worktrees can claim different tasks; a second claim on the same task fails |
| S3 | HTTP/SSE + board tab | progress and timeline update live while an agent works |
| S4 | Review flow: approve, feedback delivery, release, reopen, auto-release | feedback reaches the agent session; an errored turn releases its claim |
| S5 | README, `vi` locale, packaging | install from a clean profile works |

## 15. Decisions log

| # | Question | Decision |
|---|---|---|
| 1 | Release a claim from a dead or idle session | Auto-release only when a turn ends with `error`, the session is archived, or it is unresumable (no delete event in DSH) |
| 2 | One session, several tasks | No: at most one active claim per session |
| 3 | Where the roadmap is read | Base branch through git |
| 4 | Name | `dsh-roadmap-board` |
| — | Source of milestones/tasks | `ROADMAP.md` in the repo; format defined here |
| — | States | todo → in_progress → review → done, plus blocked |
| — | Feedback | Sent to the claimant session and moves the task back to in_progress |
| — | `reopen` fold rule (embedded task chat) | Stricter: a reopen with a `sessionId` is accepted only for the task's last claimant, a reopen with an empty `sessionId` is ignored, and reopen no longer sets `lastClaimant` (only a claim does), so a reopen cannot add a session to `chatSessionIds` (§5) |
