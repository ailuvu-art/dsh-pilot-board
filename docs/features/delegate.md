# Delegation to project agents (M7.3)

The main agent of a claimed task delegates parts of the work to the project agents a human defined in `.agent/agents` and mapped to a model on the board. The mapping is the authorization: the caller never passes a model, a task id or a path.

Design: [docs/superpowers/specs/2026-11-28-agent-directory-design.md](../superpowers/specs/2026-11-28-agent-directory-design.md) §5.

## Roster

After **Start**, the kickoff message carries the ready agents:

```text
Project agents — delegate with roadmap_delegate; keep coordinating, review gating and roadmap_submit yourself:
- reviewer — Reviews a diff for bugs and missing tests. (omni-gpt/codex)
- qa — Verifies Done-when as a user. (omni-claude/claude (high))
```

The same text is appended to `roadmap_status` and `roadmap_claim` while the session holds a claim, and to every `roadmap_delegate` refusal whose project is readable, so a session that claimed through the tool or lost its kickoff can read it again. The agent-selection refusals always list it. `Start` creates the session on DSH's default model; **Claim here** keeps the sidebar session's current model.

## `roadmap_delegate(agent, assignment)`

- `agent`: a name from the roster.
- `assignment`: what the child must do and return, at most 8 KB. The child sees nothing else of the main agent's conversation.

The Host checks the claim, reads `.agent/agents/<agent>.md`, resolves the mapped route through DSH's live catalog and `llm.resolveCallConfig`, and starts the agent as a local DSH subagent (`provider: 'spawn'`) under the caller, with the task worktree as its working directory and `delivery: 'parent'`. The child's first message is the agent's instructions, then the task id and title, then the assignment, and the instruction not to claim, submit, block or release tasks.

The result names the child (`agent-1`), the route and the worktree. The delegation is recorded in the agents domain's `delegations` table and on the task timeline as `Delegated to <agent> on <provider>/<model> as <child> (session <child-session-id>).`.

The claim is checked again right before activation. A claim released in between refuses the delegation instead of starting an orphan child. The main agent keeps the claim throughout and still calls `roadmap_submit` itself.

## Task card

The task's **Agents** tree shows each child's agent name and model. Below the root:

- a child started through `roadmap_delegate` is shown as its agent name and mapped model;
- any other subagent (DSH's own `subagent`, `subagent_fork`, `workflow`) is labelled **ad hoc**, because its model is not the board's mapping.

A registry of the subagents the board started (table `delegations`) tells the two apart. It loads lazily on the first card render, so normal board loads that show no subagent do not open the agents domain. Until those rows are read, a child carries no label; a completed load repaints the card, so a cold start never calls a stored delegation "ad hoc".

## Refusals

| Code | When |
|---|---|
| `not-claimant` | The caller holds no active claim, or the claim ended before activation. |
| `invalid-delegation` | `agent` or `assignment` is missing, or the assignment is over 8 KB. |
| `delegate-unavailable` | DSH's subagent service or `spawn` provider is absent. |
| `agent-not-found` | No `.agent/agents/<name>.md`. |
| `agent-invalid` | The file fails validation. |
| `model-not-assigned` | The agent has no model mapping. |
| `model-unavailable` | The mapped route does not resolve now. |

Every refusal lists the ready agents once the session's project is readable.

## Limits

- A running subagent does not survive a DSH restart. The timeline keeps the record; the main agent decides whether to delegate again.
- DSH's `maxActiveSubagents` (default 8) limits concurrency; further calls fail with DSH's error.
- Only delegations through `roadmap_delegate` are guaranteed the mapped model. DSH's own spawn tools remain available and are shown as ad hoc.
