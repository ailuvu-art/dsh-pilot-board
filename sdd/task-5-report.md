# Task 5 report — pilot gate, Running card and Done group links (M17.3)

Controller-implemented (no implementer subagent available).

## What changed
- `client/665-forge.js`: `ForgePilotReview` (origin final review: Open PR/MR, Merge on the host with the pilot's confirmation token, link, and in `merging` the host reason with Retry and Send back), `PilotForgeGate` (forge gate in origin mode, the existing `PilotReviewGate` otherwise), `pilotForgeFailureStatus`, `forgePilot` (the board's pilot face: rows, actions through `perform`, panel opener), `pilotForgeRequest`.
- `client/655-pilot.js`: `PilotBoardSection` reads `pilotData.forge`; `onAction.forge(kind, pilotId, body)` runs a forge action through `perform` then reloads the board and pilots; `PilotGate` routes `awaiting_review`/`merging` to the forge gate in origin mode.
- `client/658-pilot-running-card.js`: the card shows the pilot's PR/MR link row and, when the host refused the merge, a blocked status "PR/MR merge failed" with the reason + Retry.
- `client/622-kanban-pilot-groups.js`: the model attaches each pilot's change-request row to its Running card and each done milestone's merged pilot row to its Done group.
- `client/623-kanban-done-groups.js`: the Done group header renders the merged pilot's link.
- `client/620-kanban.js`, `client/635-kanban-board.js`: pass the forge face down (board stays at 598 lines).
- `client/104-copy-sync-forge.js`: `pilot.card.forgeFailed`.

## Tests (`tests/unit/forge-sync-client.test.mjs`, now 14)
- the pilot gate offers Open PR/MR and Merge on the host and calls the forge action, with no local merge copy;
- a host-refused pilot merge renders the reason, Retry (calls `retry`) and Send back;
- the running pilot card shows the PR/MR link and `pilotForgeFailureStatus` reports merged-refusal only;
- the Done group header shows the merged pilot link.

## Verification
- `node --test tests/unit/forge-sync-client.test.mjs` → 14/14
- `client.test.mjs`, `kanban.test.mjs`, `done-groups-client.test.mjs`, `pilot-consent-client.test.mjs`, `architecture`, `terms` → 271 pass, 0 fail
- `npm run build` + `npm run check` clean; no client file over 600 lines.
