# Mark a To Do task as done

## Goal

A human can record work completed outside the board without claiming the task or manufacturing a review. The task remains visible in Done and satisfies dependencies just like a reviewed task. Task archiving is out of scope.

## Board interaction

Show **Mark as done** in the menu for unclaimed To Do tasks in active milestones, including tasks whose own prerequisites are unmet. Confirm that the work is already complete and explain that this may unlock dependent tasks. Cancel leaves the board unchanged. After success, the card moves to Done and other connected views receive the normal board update. On failure, show the error and refresh stale task state rather than pretending the action succeeded.

## State and access

Add a dedicated human-only board action and a distinct ledger event for manual completion. Under the project's serialized write path, recheck that the task exists, is unclaimed and still To Do, and belongs to an active milestone. Record the event through the normal timeline so manual completion is distinguishable from review approval, using the board's trusted human actor attribution. Do not invent a claimant, QA report, or review; do not merge or clean up a branch. Agent tools cannot invoke the action. Existing approval and reopening behavior stays unchanged.

## Verification

- Confirming on a To Do card records manual completion, persists Done across reload, and updates other board views.
- A dependent becomes available only if all its prerequisites are Done.
- Cancelling writes nothing. A concurrent claim, repeated submission, or inactive milestone cannot produce another completion event; the UI reports a rejected transition.
- Normal review approval still works and manual completion causes no Git side effects.
