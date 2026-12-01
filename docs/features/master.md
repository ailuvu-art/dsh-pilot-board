# master — Master agent session and read tools

Roadmap task: M10.2 · Code: src/features/master/ · Design: docs/superpowers/specs/2026-12-01-master-agent-design.md (§3 tools, §5 session)

The Master is one persistent DSH chat per project, opened from the board, that reads the whole board and (from M10.3) proposes roadmap and agent changes the human confirms. This task adds the session, its model selection and the read tools. Proposal tools and routes arrive in M10.3 (roadmap) and M10.4 (agents and supervision); the board pane arrives in M10.5.

## Session lifecycle

- **Open** (`POST …/master/open`): with no stored Master, creates a DSH session at the project's main working tree, pins the `master` model when it is a route, delivers the Master rules as the first message, stores the session id and republishes the board. A stored Master is reused; open never creates a second one.
- **Unavailable**: a stored session that is archived or no longer exists is reported as `state: 'unavailable'` with a `reason`, and kept. It is never replaced silently; the human starts **New conversation**.
- **New conversation** (`POST …/master/new`): creates a new session the same way, moves the old id to `previous`, and marks the old session's pending proposals `stale`. If creation fails, the old Master and its proposals stay.
- **Setup failure**: if the session is created but the model or rules step fails, nothing is stored and the error (`master-session-unavailable`) names the orphaned session so the human can archive it.
- **Model** (`PUT …/master/model`): `{ kind: 'default' }` or a route from the live model catalog (`{ kind: 'route', provider, model, reasoningEffort? }`; the effort must be one the catalog offers). It applies to new sessions only: while the running Master uses another model, `modelPending` is `true` until New conversation.
- DSH sessions are late-bound on the Host; until they are available, open and new answer `master-unavailable` (503).

## What the Master may change

The Master is an ordinary DSH session with the profile's default tools: it can technically edit files, run shell and git commands, and call `roadmap_*` tools like any agent. "Propose, never apply" is therefore a **rule given to the agent** in its first message, not a sandbox. The rules say: change the roadmap, agents or models only through `master_propose_*`; do not edit files, run git or shell commands that change the repository, or call `roadmap_*` tools (claim, submit, note …).

- **Enforced:** board changes. A proposal changes nothing until the human clicks Confirm, and Confirm applies exactly the shown diff with the M8 safety checks.
- **Not enforced:** anything the session does with its other tools. Because it runs in the main working tree, a stray edit leaves that tree dirty, and then every Confirm (and every Approve & Merge) answers `base-busy` until the human cleans it.
- **Future work:** a read-only agent preset would enforce this. DSH's `sessionController.create` already accepts `agentPreset` next to `workspaceId`/`cwd`, so `createSessionsPort().create` in src/core/lifecycle.mjs could pass one; it needs a preset with a read-only tool set to exist in the profile, which this plugin does not install.

## Read tools and the gate

All `master_*` tools answer only the project's registered Master session: the caller's working directory must resolve to a project whose stored Master `sessionId` is the caller's session. Anything else is `not-master` (403), including a working directory outside any project. Each tool takes no arguments and returns plain text.

| Tool | Answer |
|---|---|
| `master_board_status` | Live milestones with progress; tasks with status, claimant, needs-input and blocker reason; dropped milestones with date and reason, plus their tasks that are not `dropped` (running work keeps its status); **Waiting for you:** unanswered questions (no reply or a failed reply; task, short id, text on one line clipped to 200 characters) and blocked tasks that need input without a question; roadmap errors. |
| `master_activity` | For each claimed task (`in_progress`, `blocked`, `review`), its agent tree: session id, name, preset, `provider/model/effort` (`model?` when unknown), working or idle; sub-agents indented. |
| `master_list_agents` | Project agents in `.agent/agents`: name, description, mapped route (or DSH default / not assigned), readiness and reason; invalid files with their error. |

## HTTP routes

JSON-only like the rest of the API: POST and PUT need `content-type: application/json`, even with an empty body (`{}`); otherwise 415 `unsupported-media-type` and nothing happens.

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/projects/:projectId/master` | — | `MasterInfo` |
| POST | `/projects/:projectId/master/open` | `{}` | `MasterInfo` (creates the session only when none is stored) |
| POST | `/projects/:projectId/master/new` | `{}` | `MasterInfo` of the new session |
| PUT | `/projects/:projectId/master/model` | `{ selection }` | `MasterInfo` with the new `model` |

`MasterInfo` = `{ sessionId: string|null, previous: string[], state: 'none'|'ready'|'unavailable', reason: string|null, model: Selection, modelPending: boolean, proposals: MasterProposal[] }`. `proposals` is newest first: every `pending` proposal plus only the 10 most recent closed ones (applied, rejected or stale), which is what the pane shows. An unknown project is `unknown-project` (404).

## Error codes (src/features/master/errors.mjs)

| Code | Status | When |
|---|---|---|
| `not-master` | 403 | A `master_*` tool called by any session other than the project's Master |
| `invalid-master-model` | 400 | A model selection that is not `{ kind: 'default' }` or `{ kind: 'route', provider, model, reasoningEffort? }` |
| `master-model-unavailable` | 409 | A well-formed route that is not in the live catalog, an effort the catalog does not offer, or a route the models port refuses |
| `master-unavailable` | 503 | DSH sessions or the model catalog are not available on this Host yet, or the project has no main working tree |
| `master-session-unavailable` | 409 | A session was created but could not be set up; the message names it |
| `proposal-invalid` | 400 | An invalid proposal or roadmap edit (M10.3) |
| `proposal-stale` | 409 | The base commit, file or agent changed since the draft; nothing written (M10.3/M10.4) |
| `proposal-closed` | 409 | The proposal is already applied, rejected or stale |
| `unknown-proposal` | 404 | No such proposal in this project |
| `base-busy` | 409 | Dirty main tree or a merge in progress (M10.3) |
| `session-not-supervisable` | 403 | A message or stop targets a session not in a claimed task's activity tree (M10.4) |

## Storage

Two domain tables (src/features/master/schema.mjs):

- `master_sessions`, keyed by `projectId`: `{ projectId, sessionId: string|null, previous: string[], model: Selection, sessionModel: Selection|null, updatedAt }`. `sessionModel` is the selection the current session was created with; `modelPending` compares it with `model`.
- `master_proposals`, keyed by proposal `id` (UUID): `{ id, projectId, sessionId, kind: 'milestone-add'|'milestone-drop'|'milestone-restore'|'agent-upsert'|'agent-remove'|'model-map', payload (JSON text), summary, diff, baseCommit, fileHash, afterHash, warnings: string[], status: 'pending'|'applied'|'rejected'|'stale', reason, commit, createdAt, closedAt }`. A proposal moves one way: `pending` → `applied` | `rejected` | `stale`.
