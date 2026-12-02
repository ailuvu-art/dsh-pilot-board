# onboarding — blank-repo bootstrap and Master M1 walkthrough

Roadmap task: M13.1 · Code: `src/core/first-sight.mjs`, `src/core/service.mjs` (`projectForCwd`, `readRoadmap`), `src/features/master/` (`db-roadmap.mjs`, `apply.mjs`, `prompt.mjs`) · UI: M13.2

## Behaviour

### First sight picks the roadmap source

When `projectForCwd` creates a project record for the first time, it reads git
once (`firstSightSource`):

| Repository on first sight | `roadmapSource` | Board |
|---|---|---|
| Base branch has `ROADMAP.md` | `'git'` (field left unset, as before) | the file |
| Base branch has commits but no `ROADMAP.md` | `'db'` | blank |
| Base branch unborn (fresh `git init -b main`, 0 commits) | `'db'` | blank |
| Base branch missing; checked-out branch has `ROADMAP.md` (e.g. `master` with the default `baseBranch: main`) | `'git'` | `roadmap-missing`, pointing at the base-branch setting |
| Base branch missing; checked-out branch unborn or without `ROADMAP.md` | `'db'` | blank |
| A git read throws (timeout, bad config), or HEAD is detached | `'git'` (the historical default; a warning is logged) | as before |

The choice is made once, when the record is created. Existing records are
never re-evaluated: a git project that loses `ROADMAP.md` keeps the
`roadmap-missing` error, its ledger history and its removed tasks. A git
record created before M13.1 for a repository that never had `ROADMAP.md` (no
ledger history) also stays on git: the Master can still create `ROADMAP.md`
with M1 when the base branch has commits (below), and the roadmap source switch
(`docs/features/roadmap-store.md`; a blank-board quick action in M13.2) moves it
to the database. Adding `ROADMAP.md` to a db-mode project later does not switch
it back either.

### Blank stored board

In db mode a project without a stored document is a blank board, not an error:
`milestones: []`, `errors: []`, `project.roadmapSource: 'db'`,
`project.roadmapVersion: 0`, `baseCommit: null`. No head polling runs. Agent
tools (`roadmap_status`) report `database (v0)` with no claimable task.

### Master bootstraps M1

- **db mode.** `dbRoadmapProposal` drafts on the stored document or, when there
  is none, on the blank roadmap `blankDoc(record)` = an empty document titled
  with the repository name at `version: 0`. The proposal pins
  `baseVersion: 0` and the rendered hash of that blank document, and the first
  `master_propose_milestone_add` allocates `M1`. On Confirm, `applyDbProposal`
  reads the document again; still absent at base 0 it applies the draft to the
  same blank document and writes `version: 1` (`resultVersion: 1`). A document
  created meanwhile (for example by the roadmap editor) makes the proposal
  stale; a document already at version 1 with the proposal's after-hash is the
  proposal's own write after a crash and closes it as applied. Git is never
  touched, so it also works on a branch with no commit.
- **git mode, file absent.** When the base branch has commits but no
  `ROADMAP.md`, propose and Confirm treat the file as empty text at the branch
  tip (`readBaseOrBlank`): the draft's `baseCommit` is the tip, the new file
  starts with a `# Roadmap` title line, and Confirm commits it
  (`roadmap: add M1 — <title>`) with the usual
  compare-and-swap. Milestone ids still skip ids with ledger history. On a base
  branch with no commit, git-mode drafts are refused with `proposal-invalid`.

### Onboarding kickoff

When the Master session is created, `masterKickoff({ repoName, empty })`
appends the onboarding walkthrough (`ONBOARDING` in `prompt.mjs`) when the
board is blank: no milestones, no removed tasks, and no error other than
`roadmap-missing` (`isBlankBoard(view)`; a roadmap that fails to parse is not blank). The
walkthrough tells the Master to:

1. introduce the board (milestones, tasks with Done when and Depends, agents
   claiming and submitting, human review, the Ready → Done flow);
2. ask what the project is and what the first useful outcome is;
3. shape M1 with the human (title, goal, 3 to 6 tasks with checkable Done when
   and `+N` dependencies) in chat;
4. call `master_propose_milestone_add` and ask the human to Confirm the card;
5. after the Confirmed result, point at the Ready tasks and offer agents or the
   next milestone.

A board with milestones gets the unchanged rules. The kickoff is delivered once
per Master conversation; a New conversation on a still-blank board gets the
walkthrough again.

## HTTP routes

None new. `GET /view` (by `projectId` or `sessionId`) and the stream answer the blank board above; the first view through a session in the repository creates the record.

## Agent tools

None new. `master_propose_milestone_add` and Confirm work from an empty roadmap.

## Error codes

None new. `roadmap-missing` is no longer produced for a db project without a
document. A git-mode draft on a branch with no commit is `proposal-invalid`.

## Storage

`ProjectRecord.roadmapSource: 'db'` is written at creation for blank
repositories (`configVersion` stays unset, read as 1). No migration: existing
records keep their source.

## Copy

None (the blank-board UI is M13.2).
