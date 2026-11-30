# master — Master agent session and read tools

Roadmap tasks: M10.2 (session, read tools), M10.3 (roadmap proposals), M10.4 (agent and model proposals, supervision), M10.5 (board pane) · Code: src/features/master/ · Design: docs/superpowers/specs/2026-12-01-master-agent-design.md (§3 tools, §5 session)

The Master is one persistent DSH chat per project, opened from the board, that reads the whole board and (from M10.3) proposes roadmap and agent changes the human confirms. M10.2 added the session, its model selection and the read tools; M10.3 adds roadmap proposals (add, drop, restore a milestone) and the Confirm / Reject routes. M10.4 adds agent and model proposals, applied through the agents service on Confirm, and the message and stop tools for sessions working on this project's tasks. M10.5 adds the board pane (below).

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

All `master_*` tools answer only the project's registered Master session: the caller's working directory must resolve to a project whose stored Master `sessionId` is the caller's session. Anything else is `not-master` (403), including a working directory outside any project. The read tools take no arguments and return plain text; the proposal and supervise tools take the arguments below and answer plain text too.

| Tool | Answer |
|---|---|
| `master_board_status` | Live milestones with progress; tasks with status, claimant, needs-input and blocker reason; dropped milestones with date and reason, plus their tasks that are not `dropped` (running work keeps its status); **Waiting for you:** unanswered questions (no reply or a failed reply; task, short id, text on one line clipped to 200 characters) and blocked tasks that need input without a question; roadmap errors. |
| `master_activity` | For each claimed task (`in_progress`, `blocked`, `review`), its agent tree: session id, name, preset, `provider/model/effort` (`model?` when unknown), working or idle; sub-agents indented. |
| `master_list_agents` | Project agents in `.agent/agents`: name, description, mapped route (or DSH default / not assigned), readiness and reason; invalid files with their error. |

## Roadmap proposal tools (M10.3)

The Master is told never to write files or git (see What the Master may change above). It drafts a change with one of these tools; the service renders the exact edit of `ROADMAP.md` on the base branch, validates it, and stores a `pending` proposal. Nothing changes until the human confirms it on the board. Each tool answers the proposal as text: `Proposal <id> (pending): <summary>`, one `Warning:` line per warning, the unified diff, and a note that the result will be delivered. An invalid draft answers `Error proposal-invalid: …` and stores nothing.

| Tool | Arguments | Edit |
|---|---|---|
| `master_propose_milestone_add` | `title`, `goal?`, `tasks[1..30]` of `{ title, description?, done_when, depends? }` | Appends `## M<n>: <title>` with tasks `M<n>.1..n`. `M<n>` is after every milestone and task id in `ROADMAP.md` **and** after every task id that still has ledger history (removed tasks, `view.removedTasks`), so a new milestone never inherits an old status or timeline: with `M1`–`M3` in the file and history for `M4.1`, the new milestone is `M5`. The id is chosen at draft time and stored as `payload.milestoneId`, so Confirm renders exactly the same text. `depends` items are existing task ids or `+N` (the N-th task of this draft). The new milestone must read back exactly as rendered, with no new roadmap errors. |
| `master_propose_milestone_drop` | `milestone_id`, `reason` | Inserts `<!-- roadmap-dropped: YYYY-MM-DD \| <reason> -->` (today in the host's local time zone, not the UTC day) on the line right under the milestone heading. |
| `master_propose_milestone_restore` | `milestone_id` | Removes every dropped marker line in the milestone's own text (between its heading and its first task), then re-parses and requires the milestone to read as not dropped. |

A proposal is refused with `proposal-invalid` when: the kind is unknown; `ROADMAP.md` is missing on the base; the file has mixed CRLF/LF line endings or a lone CR ("normalize the file's line endings first"); the edit is invalid (unknown milestone, already dropped / not dropped, bad text, unknown dependency…); the result has new roadmap errors; or the diff is empty. The edit keeps the file's CRLF endings and BOM, and Confirm writes its text exactly as rendered.

**Drop warnings** (shown on the card, not blocking): each task of the milestone that is `in_progress`, `blocked` or `review` — `M1.1 is in_progress (session w1); its claim is not released.` — and each task of another milestone that depends on one of its tasks — `M2.1 depends on a task of M1.`

### Proposal lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: master_propose_* (valid draft)
  pending --> applied: Confirm, base unchanged, commit made
  pending --> stale: Confirm finds the base moved / file changed / Master replaced
  pending --> stale: New conversation
  pending --> rejected: Reject
  pending --> pending: Confirm refused with base-busy
```

- **pending** — stored with `baseCommit` (the base tip it was drafted on), `fileHash` (sha256 of `ROADMAP.md` there) and `afterHash` (sha256 of the exact text Confirm will write).
- **applied** — Confirm committed the change (roadmap kinds) or the agents service applied it (agent and model kinds, `commit: null`). `commit` is the new base commit for roadmap kinds; `reason` holds any post-commit warning (e.g. the main checkout could not be fast-forwarded). An agent file change is left uncommitted in the main working tree, as M7.1 designed (the board never commits agents), so an edited or removed (tracked) agent file leaves the main tree dirty until the human commits it, and the next roadmap Confirm or Approve answers `base-busy`; a newly created agent file is untracked and does not.
- **rejected** — the human rejected it; `reason` is the optional trimmed reason, or `null`.
- **stale** — closed without writing anything, with a `reason`: the proposal's session is no longer the project's Master ("A newer Master conversation replaced the one that drafted this."), the base branch or `ROADMAP.md` changed since the draft, the edit no longer applies or renders differently, or the branch moved during the commit. New conversation also marks the old session's pending proposals stale. The Master redrafts if the change is still wanted.

Confirm and Reject run on the project's write slot, so racing calls apply or close a proposal once; the loser gets `proposal-closed`. Propose (roadmap and agent proposals) also runs there and re-checks inside the slot that the caller is still the Master: if New conversation replaced it while the call waited, it answers `not-master` and stores nothing.

**Confirm** re-reads `ROADMAP.md` at the base tip, requires the same commit and file hash, recomputes the edit and requires the same `afterHash`, then commits that one file with git plumbing (a scratch index), moves the base branch by compare-and-swap from `baseCommit`, and fast-forwards the clean main checkout. A dirty main tree, a merge/rebase in progress, or a main checkout on another branch or commit refuses with `base-busy`; nothing is written and the proposal stays `pending`. After a commit the board refreshes and republishes.

If the base tip is already this exact change — its parent is `baseCommit` and its `ROADMAP.md` hashes to `afterHash` (a crash between the commit and closing the proposal) — Confirm closes the proposal as `applied` with that commit instead of marking it stale. A git failure while reading the base file (timeout, git missing, a broken repository path) is reported as `base-busy` with git's message, in Propose (no card is created) and in Confirm (the proposal stays `pending`).

**Commit message** (spec §4): `roadmap: <add|drop|restore> M<n> — <title or reason>` with an em dash — `roadmap: add M<new id> — <milestone title>`, `roadmap: drop M<n> — <reason>` or `roadmap: restore M<n> — <milestone title in the base file>`. It is computed when the proposal is drafted and stored as `payload.commitSubject`; Confirm uses exactly that subject. The human-readable `summary` (`Add milestone "<title>" with <n> task(s)`, `Drop <id>: <reason>`, `Restore <id>`) is what the card and the Master messages show. The commit's parent is `baseCommit`; it changes only `ROADMAP.md` (the configured `roadmapPath`).

**Results to the Master session** (delivered as a message; a failed delivery does not fail the action):

- `[Roadmap master] Confirmed: <summary> — applied as <sha7>.` (plus any warning)
- `[Roadmap master] Proposal <id> (<summary>) is stale: <reason> Redraft it if it is still wanted.`
- `[Roadmap master] Rejected: <summary> — reason: <reason>. Nothing was changed.` (without the reason part when none was given)

## Agent and model proposal tools (M10.4)

Like roadmap proposals, these only draft a `pending` proposal and answer it as text (same format); nothing is written until the human clicks Confirm. Drafting only reads the agents service (`list`, the live model catalog). An invalid draft answers `Error proposal-invalid: …` and stores nothing.

| Tool | Arguments | Proposal (`kind`) | Confirm does |
|---|---|---|---|
| `master_propose_agent_upsert` | `name`, `description`, `body` | `agent-upsert`: summary `Create agent <name>` or `Edit agent <name>`; diff of `.agent/agents/<name>.md` as the agents service writes it (the before side is rebuilt from the parsed file, without frontmatter extras); payload keeps the file's `hash` (`null` for a create) | `agents.create` (hash `null`) or `agents.update(name, { description, body, hash })` |
| `master_propose_agent_remove` | `name` | `agent-remove`: summary `Remove agent <name>`; the whole file as removed lines; payload keeps `hash`; warns when a model mapping is removed too | `agents.remove(name, { hash })` (removes the mapping, then the file) |
| `master_propose_model_map` | `agent` (a project agent or `master`), `selection` `{ kind: 'default' }` \| `{ kind: 'route', provider, model, reasoning_effort? }` \| `{ kind: 'none' }` (clear) | `model-map`: summary `Map <agent> to <label>`; diff `-<old label>` / `+<new label>` (`not assigned`, `DSH default`, `provider/model (effort)`); payload keeps `from`, the mapping when drafted. `master` warns `Applies to the next New conversation.` | Agent: `agents.setModel(name, { selection })` (`null` clears). `master`: writes the Master model selection (same as `PUT …/master/model`); the running session keeps its model until New conversation (`modelPending`) |

**Refused with `proposal-invalid`:** an unknown kind; a name, description or body the agents service would refuse (the shared rules in `src/core/agent-fields.mjs`: name `a-z0-9` with single `-`, ≤ 64; description one line, ≤ 1024; body nonblank, ≤ 16 KiB; name and description trimmed and body normalized first); an upsert that equals the current file (empty diff); a remove or model map of an unknown agent; a file the board cannot read (no hash); a model map of an invalid agent file; a selection that is malformed (a `route` without `provider` or `model`: `selection kind "route" needs "provider" and "model" (plus optional "reasoning_effort") …`), not in the live catalog, offers no such effort, or is refused by the models port; a mapping equal to the current one (no-op). `master` with `{ kind: 'none' }` means the DSH default.

**Stale on Confirm** (the outside change is kept, the Master gets the stale message, and for the agent and model kinds Confirm writes nothing except the one ordering limit below):

- agent upsert/remove — the agents service reports the file changed (`agent-conflict`: hash mismatch, or the file appeared for a create), vanished (`agent-not-found`) or became invalid (`agent-invalid`): `The agent file changed since this proposal was drafted.` A remove deletes the model mapping before unlinking the file (M7.1 order: an unassigned agent beats an orphan mapping), so an outside write landing in that window leaves the mapping gone while the file stays;
- model map — the agent is gone or invalid, the current mapping is no longer `from` (`The <agent> model mapping changed since this proposal was drafted.`), or the model is no longer available (`The model is unavailable now: …`);
- any kind — a newer Master conversation replaced the drafting session.
- agent upsert/remove/model map — the draft is no longer valid for the service (`invalid-agent`, `invalid-model`, or `invalid-master-model` for the `master` mapping, e.g. after its rules changed): `The change is no longer valid: <its message>`, so the card is never stuck `pending`.

Other agents-service failures (e.g. `agents-unavailable`, `models-unavailable`) fail Confirm and leave the proposal `pending`; drafting an agent proposal while the agents feature cannot read the model catalog answers `master-unavailable`. Known limit: model mappings have no hash, so an outside mapping change made between Confirm's check of `from` and its `setModel` call is not detected and is overwritten. A Codex-copy warning from the agents service is kept in the applied proposal's `reason`. Confirm runs on the project's write slot; the master mapping is written without re-entering it.

## Supervise tools (M10.4)

| Tool | Arguments | Answer |
|---|---|---|
| `master_message_session` | `session_id`, `text` | Delivers `[Roadmap master] <text>` (trimmed) to the session: `Delivered to <id>.` or `Not delivered to <id>: <code>.` |
| `master_stop_session` | `session_id` | Cancels the session's running turn (DSH `sessionController.cancel`): `Stopped the running turn of <id>.`; when DSH's turn tracker last saw it idle, `Asked <id> to stop; it did not look busy.`; a session DSH has not loaded (idle after a restart, or gone) is `Nothing to stop: <id> has no running turn (not loaded).`; a sub-agent session owned by its parent is `Not stopped: … stop the parent session instead.`; without session support on this Host it is `master-unavailable` (503). |

They act at once (no proposal): they change no repository file or board record. A target must be in the activity tree (as `master_activity` shows it) of a task of this project that is `in_progress`, `blocked` or `review`; anything else — another project's session, a finished task's session, a missing id, and always the Master session itself — is `session-not-supervisable` (403). Blank text is `invalid-master-message` (400). The Master rules allow these tools only when the human asked in the conversation.

## Board pane (M10.5)

Code: client/660-master.js (pane, proposal cards, master model row); wired in client/630-task-chat.js (toolbar, chat seat) and client/640-agents.js. Copy: locale/src/{en,vi}/master.json.

- **Master button** — a toolbar icon button (chat bubble, "Master agent") on the full board and the compact sidebar, after Subagent configuration. It puts the Master in the board's chat seat (pseudo id `@master`) instead of a task chat: a right-hand pane on the full board (covering the board when narrower than 900px), in place with **Back to board** in the compact sidebar. `aria-pressed` shows it is open; Escape, close or Back return to the board like a task chat.
- **Opening** — mounting the pane POSTs `…/master/open` once (the Host creates the session only when none is stored), then retains the returned session and renders its native DSH conversation, as the task chat does. Every board frame re-reads `GET …/master`, so new proposals and closed ones appear live. Errors stay in the pane: a failed open shows the localized error with **Try again**; a stored session that is gone (`state: 'unavailable'`) shows its reason with **Try again** and **Start new**; a conversation that cannot open or crashes shows Try again and Open in DSH.
- **Header** — title with the project name ("Master · <repo>", also in the pane's label), the Master model (`provider/model · effort` or "DSH default"; "applies after New conversation" while `modelPending`), **New conversation** (`POST …/master/new`) and close (full board) or Back (compact).
- **Proposal cards** — pending proposals are listed above the conversation, newest first as the Host sends them. Each card shows the summary, its kind ("Add milestone", "Change model", …; an unknown kind as its raw name), its state (an unknown status as its raw text), the warnings, and `diff` as a monospace block with added and removed lines coloured (the same for every kind: a file diff, or `-old` / `+new` for a model map). **Confirm** calls `…/proposals/:id/confirm`; **Reject** first asks for an optional reason, then calls `…/reject` with `{ reason }` (trimmed; omitted when blank) or `{}`; Cancel returns to the two buttons. A failure shows the localized `error.<code>` (e.g. `base-busy`, `proposal-stale`) on the card; the server message is its tooltip. A card that closed, or turned out stale or closed, re-reads the Master and opens **Earlier proposals (n)**, the folded list of the 10 most recent closed proposals with their state, reason and commit (short sha).
- **Master model row** — Subagent configuration lists a built-in `master` row first (also when the project has no agents): the model dropdown only, no Edit or Remove. It reads `GET …/master` and saves with `PUT …/master/model`; "not assigned" maps to `{ kind: 'default' }`. While `modelPending`, it notes that the running Master keeps its model until New conversation. Refusals (`invalid-master-model`, `master-model-unavailable`) show as localized errors.

## HTTP routes

JSON-only like the rest of the API: POST and PUT need `content-type: application/json`, even with an empty body (`{}`); otherwise 415 `unsupported-media-type` and nothing happens.

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/projects/:projectId/master` | — | `MasterInfo` |
| POST | `/projects/:projectId/master/open` | `{}` | `MasterInfo` (creates the session only when none is stored) |
| POST | `/projects/:projectId/master/new` | `{}` | `MasterInfo` of the new session |
| PUT | `/projects/:projectId/master/model` | `{ selection }` | `MasterInfo` with the new `model` |
| POST | `/projects/:projectId/master/proposals/:proposalId/confirm` | `{}` | `{ proposal }` with `status: 'applied'`; 409 `proposal-stale`, `base-busy` or `proposal-closed`; 404 `unknown-proposal` |
| POST | `/projects/:projectId/master/proposals/:proposalId/reject` | `{ reason? }` | `{ proposal }` with `status: 'rejected'`; 409 `proposal-closed`; 404 `unknown-proposal` |

`MasterInfo` = `{ sessionId: string|null, previous: string[], state: 'none'|'ready'|'unavailable', reason: string|null, model: Selection, modelPending: boolean, proposals: MasterProposal[] }`. `proposals` is newest first: every `pending` proposal plus only the 10 most recent closed ones (applied, rejected or stale), which is what the pane shows. An unknown project is `unknown-project` (404).

## Error codes (src/features/master/errors.mjs)

| Code | Status | When |
|---|---|---|
| `not-master` | 403 | A `master_*` tool called by any session other than the project's Master |
| `invalid-master-model` | 400 | A model selection that is not `{ kind: 'default' }` or `{ kind: 'route', provider, model, reasoningEffort? }` |
| `master-model-unavailable` | 409 | A well-formed route that is not in the live catalog, an effort the catalog does not offer, or a route the models port refuses |
| `master-unavailable` | 503 | DSH sessions, project agents or the model catalog are not available on this Host yet (an agent proposal that cannot read the catalog answers this, not `models-unavailable`), or the project has no main working tree |
| `master-session-unavailable` | 409 | A session was created but could not be set up; the message names it |
| `proposal-invalid` | 400 | An invalid proposal or roadmap edit, mixed line endings in ROADMAP.md, an empty diff (M10.3), invalid agent fields, an unchanged agent, an unknown agent, an unavailable model or a no-op model mapping (M10.4) |
| `proposal-stale` | 409 | The base commit, file or agent changed since the draft, or a newer Master conversation replaced the drafting session; nothing written (M10.3/M10.4) |
| `proposal-closed` | 409 | The proposal is already applied, rejected or stale |
| `unknown-proposal` | 404 | No such proposal in this project |
| `base-busy` | 409 | Dirty main tree, a merge or rebase in progress, or the main checkout not on the base tip; the proposal stays pending (M10.3) |
| `session-not-supervisable` | 403 | A message or stop targets a session not in a claimed task's activity tree, or the Master itself (M10.4) |
| `invalid-master-message` | 400 | `master_message_session` with blank text (M10.4) |

## Storage

Two domain tables (src/features/master/schema.mjs):

- `master_sessions`, keyed by `projectId`: `{ projectId, sessionId: string|null, previous: string[], model: Selection, sessionModel: Selection|null, updatedAt }`. `sessionModel` is the selection the current session was created with; `modelPending` compares it with `model`.
- `master_proposals`, keyed by proposal `id` (UUID): `{ id, projectId, sessionId, kind: 'milestone-add'|'milestone-drop'|'milestone-restore'|'agent-upsert'|'agent-remove'|'model-map', payload (JSON text), summary, diff, baseCommit, fileHash, afterHash, warnings: string[], status: 'pending'|'applied'|'rejected'|'stale', reason, commit, createdAt, closedAt }`. A proposal moves one way: `pending` → `applied` | `rejected` | `stale`.
