# quick-create — add a milestone or task without the Master

UI: `client/616-quick-create.js` · Requires the database roadmap (`docs/features/roadmap-store.md`)

The board's toolbar **Add** button (`+`) is the human path to create roadmap
items. It writes through the existing stored-roadmap routes; nothing new is
persisted.

## Behaviour

- **New milestone** opens the roadmap dialog on the `milestone-new` form
  (`POST /projects/:projectId/roadmap/milestones`).
- **New task** asks which active (non-dropped) milestone first when there is
  more than one, then opens the `task-new` form
  (`POST /projects/:projectId/roadmap/milestones/:milestoneId/tasks`). With no
  milestone it is disabled and says to add one.
- **Git-sourced board:** the popover says the board reads `ROADMAP.md` and that
  adding items needs a database roadmap. The chosen form waits; the human
  switches in the same dialog (`Switch to database`, which imports the file),
  and the form then opens on the imported document. Milestone ids survive the
  import, so the picked milestone is still the target.
- **Same version rule:** every write carries `baseVersion`; a concurrent edit
  answers `409 roadmap-version-conflict` and the form keeps its draft on the
  latest version (the dialog's existing conflict handling).
- The `+` button toggles the popover closed, Escape closes it from inside, and a click outside closes it; none of these writes anything.

## HTTP routes

Reuses `POST …/roadmap/milestones` and `POST …/roadmap/milestones/:milestoneId/tasks`
from `docs/features/roadmap-store.md` §8.1 (under §8. HTTP API). No new route.

## Agent tools

None (agents use `master_propose_milestone_add` or the stored-roadmap tools).

## Error codes

Those of `roadmap-store`: `409 roadmap-version-conflict`,
`422 roadmap-invalid`, `404 unknown-milestone`, `400 bad-request`.

## Copy

`quickCreate.open`, `quickCreate.milestone`, `quickCreate.task`,
`quickCreate.pickMilestone`, `quickCreate.noMilestones`, `quickCreate.gitHint`.
