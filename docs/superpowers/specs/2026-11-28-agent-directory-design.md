# Agent directory and role-based delegation

A project keeps a team of specialised agents in `.agent/`. A human installs the agents and maps each one to a model on the board. Inside a task, one main agent on the DSH default model splits the work and delegates each part to the matching agent. The human does not pick agents or models per task.

Roadmap: milestone **M7** (§9). Every task follows AGENTS.md: code → code review → QA loop → human review.

## 1. Decisions

| Topic | Decision |
|---|---|
| Source of truth | `.agent/` in the project repository. Other tools read it through symlinks; nothing outside `.agent/` is a copy. |
| Agent file | `.agent/agents/<name>.md`: YAML frontmatter `name` and `description`, Markdown body = instructions. This is Claude Code's native subagent format. |
| Model mapping | Board storage, per project and agent. Not written to the repository: model IDs are specific to the DSH profile. |
| Runtime | DSH only. Codex and Claude Code are covered by one confirmation task (M7.4); the board does not launch them. |
| Who delegates | The task's main agent, through the board tool `roadmap_delegate`. The Host resolves the model; the agent and the human never pass a model per delegation. |
| Claim | Stays with the main agent. Subagents cannot claim, submit, or hold the task. |
| Out of scope | Managing skills, MCP and hooks on the board; launching Codex or Claude Code; blocking DSH's other spawn tools (§6). |

## 2. Layout

```text
.agent/
  agents/<name>.md                 # source agent definitions (M7.1)
  skills/<name>/SKILL.md           # Agent Skills bundles (linked in M7.4, not edited by the board)
  mcp/  hooks/                     # reserved; not read, written or linked in M7
  targets/codex/agents/<name>.toml # generated from agents/<name>.md (M7.4)

.claude/agents  -> ../.agent/agents                 # M7.4
.codex/agents   -> ../.agent/targets/codex/agents   # M7.4
.agents/skills  -> ../.agent/skills                 # M7.4 (DSH and Codex)
.claude/skills  -> ../.agent/skills                 # M7.4
```

Agent file example:

```markdown
---
name: reviewer
description: Reviews a diff for bugs and missing tests. Returns findings; never edits code.
---
You are a code reviewer. Read the diff of the task branch …
```

**Validation**

- `name`: 1–64 characters, `a-z`, `0-9` and single `-`, not at either end. Equal to the file name without `.md`.
- `description`: the agent's purpose, 1–1024 characters. Shown on the board and to the main agent.
- Body: non-empty, at most 16 KB.
- Other frontmatter fields are kept on save and ignored by the board.
- An invalid file is listed with its error and cannot be delegated to. The board never rewrites it unless a human saves a fix.

**Which checkout**

The board reads and writes `.agent/` in the project's main working tree, so an edit takes effect for delegation immediately, before commit. The board never commits. Codex and Claude Code inside a task worktree see only committed agents.

## 3. Agents section on the board

A project-level **Agents** section, next to the milestones.

```
Agents                                            [+ New agent]
 reviewer     Reviews a diff for bugs …           omni-gpt/codex      ✓ ready
 implementer  Implements one plan step with TDD   DSH default (codex) ✓ ready
 qa           Verifies Done-when as a user …      — not assigned      ⚠ cannot be delegated to
 bad-file     ⚠ invalid: name does not match the file name
```

- **New / Edit:** form with name, purpose (description) and instructions. Name is fixed after creation.
- **Remove:** asks for confirmation, then deletes the file. It is in Git, so it can be restored.
- **Model:** a dropdown per agent (§4).
- **Stale save:** if the file changed on disk after the form was opened, the save is rejected with `agent-conflict` and the form shows the current file.
- **Status:** `ready`, `not assigned`, `model unavailable: <reason>`, or `invalid: <reason>`.

## 4. Model mapping

- Choices come from DSH's live model catalog (`sessionController.modelCatalog()`), including a reasoning effort when the model advertises efforts.
- DSH's optional subagent model allowlist (`subagentModelSelection`) governs DSH's own `subagent` tool. It has no public read API, so the board does not apply it: the human's mapping on the board is the authorization for board delegations.
- An explicit first choice, **DSH default (currently `<model>`)**, follows DSH's default model as it changes.
- A new agent starts as **not assigned**. It cannot be delegated to until a model is chosen; nothing falls back silently.
- The mapping is saved in the board's storage domain `dsh_roadmap_board_agents_v1` (table `mappings`, opened on first use), keyed by project and agent name. It survives restart. Renaming is not supported, so the key is stable; removing an agent removes its mapping.
- On view and before every delegation, the board revalidates the route: catalog membership, then `llm.resolveCallConfig`. A route that no longer resolves shows **model unavailable** with the reason, and delegation is refused.

## 5. Delegation in a task

```mermaid
sequenceDiagram
  participant H as Human
  participant B as Board (Host)
  participant M as Main agent (DSH default model)
  participant S as Subagent (mapped model)
  H->>B: Start task
  B->>M: new session, claim, kickoff with agent roster
  M->>M: split the work
  M->>B: roadmap_delegate(agent, assignment)
  B->>B: check claim, read .agent/agents, resolve mapped model
  B->>S: subagents.startActivation(parent = M, cwd = task worktree)
  S-->>M: result (delivery: parent)
  M->>B: roadmap_submit (after code review and QA)
```

**Main agent**

- **Start** creates the session on DSH's default model, as today. **Claim here** keeps the sidebar session's current model; the board shows it.
- The kickoff message gains a roster: each `ready` agent as `name — description — model`, and the instruction to split the work and delegate each part to the matching agent with `roadmap_delegate`, keeping coordination, code review gating, and submission itself.
- The same roster is appended to the `roadmap_status` and `roadmap_claim` results whenever the session holds a claim, and to every `roadmap_delegate` refusal. So an agent that claimed through the tool, or lost the kickoff to compaction, can read it again. No system-prompt context is added.

**`roadmap_delegate`**

- Arguments: `agent` (agent name) and `assignment` (text, at most 8 KB).
- Registered for every session. A session without an active claim is refused with `not-claimant`; hiding the tool per step would need a git read on every model step.
- The Host derives the session from the calling agent, the task and worktree from that session's claim, and the model from the mapping. Callers cannot pass a model, a path or a task ID.
- The subagent's prompt is: the agent's instructions, then the task ID and title, then the assignment. It runs through DSH's local `spawn` provider in the task worktree, with the configured depth limit and `delivery: 'parent'`.
- The claim is checked again right before activation. A claim released in between refuses the delegation instead of starting an orphan child.
- Returns the child's name. The delegation (agent, child session, model route) is recorded on the task timeline.

**Errors**, each with a message that lists the ready agents:

| Code | When |
|---|---|
| `not-claimant` | The caller holds no active claim, or the claim ended before activation. |
| `invalid-delegation` | `agent` or `assignment` is missing, or the assignment is over 8 KB. |
| `agent-not-found` | No `.agent/agents/<name>.md`. |
| `agent-invalid` | The file fails validation. |
| `model-not-assigned` | The agent has no model mapping. |
| `model-unavailable` | The mapped route does not resolve. |
| `delegate-unavailable` | DSH's subagent service or `spawn` provider is absent. |

**Task card**

The M1.2 activity tree labels each subagent row with its agent name and model. A subagent started any other way is labelled **ad hoc** (§6). The board keeps a registry of the subagents it started (table `delegations`, §4's storage domain) to tell them apart.

The M1.2 activity tree is not on `main` yet (branch `task/m1-2-agent-activity-on-task-cards`). The labels need it merged first.

## 6. Limits

- The model mapping is guaranteed only for delegations through `roadmap_delegate`. The task session still has DSH's `subagent`, `subagent_fork` and `workflow` tools, which can pick their own route. The card makes this visible as **ad hoc**. Blocking those tools needs a dedicated task preset and is out of scope.
- A running subagent does not survive a DSH restart. The timeline keeps the record; the main agent decides whether to delegate again. Nothing is retried automatically.
- At most DSH's `maxActiveSubagents` (default 8) run at once; further calls fail with DSH's error.

## 7. Codex and Claude Code (M7.4)

Goal: confirm that an agent and a skill defined once in `.agent/` work in both tools. No other Codex or Claude Code features.

- **Claude Code** reads `.agent/agents/*.md` as they are, through `.claude/agents`.
- **Codex** needs TOML. On every save, the board writes `.agent/targets/codex/agents/<name>.toml` with `name`, `description` and `developer_instructions` from the source file, plus a header comment naming the source. The link action regenerates all of them, and removing an agent removes its TOML. It is the only generated file; it is never edited by hand.
- **Skills** are linked as whole directories. A link to a lone `SKILL.md` is not discovered by Codex (spike result).
- A board action, **Link for Codex and Claude Code**, previews and then creates the four relative links in §2. Parent directories (`.claude/`, `.codex/`, `.agents/`) stay real directories. If a link path already exists and is not the same link, the action stops with `link-conflict` and names the path; it never replaces it.

Spike evidence (2026-11-28, disposable fixtures under `/tmp/agent-links.Ws7iDU/`, no credentials): Codex CLI 0.159.2 and Claude Code 2.1.252 both discovered an agent and a skill through directory symlinks. This was discovery, not a model run.

## 8. To verify during planning

Source-confirmed in DSH 0.2.2-rc.5 but not yet run from the board plugin:

- The board plugin context can reach `subagents`, `llm`, `agentDefaultModel` and `sessionController.modelCatalog()`.
- `subagents.startActivation` with `provider: 'spawn'` and an explicit `cwd` and `agentOptions` starts a child under the claimant, on the given route.
- The claim recheck right before activation (§5) leaves a short window in which a release can still race the activation. The child then still runs under the main agent, which owns it; the board does not serialise activation with releases.

If one of these fails, the plan stops and reports it before building on it.

## 9. Roadmap

Added after the plan is approved:

```markdown
## M7: Agent directory and role-based delegation

Design: `docs/superpowers/specs/2026-11-28-agent-directory-design.md`. The main agent in a task delegates to project agents defined in `.agent/`, each on the model the human mapped on the board.

### M7.1: Manage project agents in `.agent/agents` on the board
- Done when: in the live GUI a human creates, edits and removes an agent; the file has valid frontmatter and body; an invalid file is listed with its error and left unchanged; a save after an outside edit is rejected with `agent-conflict`. Evidence: GUI captures and file contents before and after.
- Depends: —

### M7.2: Map agents to available models
- Done when: the dropdown offers exactly the live catalog (or the allowlist) plus "DSH default"; a mapping survives a host restart; a new agent is "not assigned"; a mapping to a route that no longer resolves shows "model unavailable" with its reason. Evidence: service tests and GUI captures.
- Depends: M7.1

### M7.3: Main agent delegates work to mapped agents
Needs M1.2's activity tree merged into `main` (branch `task/m1-2-agent-activity-on-task-cards`) for the card labels.
- Done when: after Start, the main agent runs on the DSH default model, receives the roster, and delegates to two different agents; each subagent runs in the task worktree on its mapped model, and the card shows both with agent name and model; delegation is refused for an unassigned, unavailable or unknown agent and for a session without a claim; the claim stays with the main agent. Evidence: live GUI recording plus integration results with session IDs and model routes.
- Depends: M7.2

### M7.4: Confirm `.agent` agents work in Codex and Claude Code
- Done when: in a fresh clone of a fixture repository with committed links and a generated Codex TOML, Codex CLI 0.159.2 and Claude Code 2.1.252 each discover the same `.agent` agent and skill; a conflicting existing path stops the link action with `link-conflict` and leaves it unchanged. Evidence: discovery output from both CLIs and the link action results.
- Depends: M7.1
```

## 10. Testing

- **Unit:** frontmatter parse and validation, Codex TOML rendering, stale-save detection, mapping storage, route revalidation, `roadmap_delegate` argument and claim checks, every error code, link creation and conflicts.
- **Integration:** a fake `subagents` service records `startActivation` calls; assert parent, `cwd`, `agentOptions`, prompt order, and no call on refusal.
- **Live:** QA per AGENTS.md runs §9's Done-when items in the GUI and on both CLIs.
