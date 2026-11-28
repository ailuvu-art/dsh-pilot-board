# Milestone feedback inbox

## Purpose

Capture bugs, additions, and changes after acceptance without reopening accepted tasks. This complements the pre-acceptance fix/retest workflow (M5.2). Feedback is not scheduled work until a human explicitly creates a roadmap task.

## Board workflow

- Every milestone, including one at 100%, has a Feedback inbox and a count of pending items. Add feedback from that inbox or from a `done` task; the latter pre-fills its milestone and source task. Only non-blank text is required. A category (bug, addition, change) is optional.
- The inbox shows pending items by default and offers history with statuses `Pending`, `Linked`, and `Closed`. A human can create a follow-up task, link an existing task, or close with a reason. Linking to an existing task also handles duplicates when the work is already tracked.
- To create a task, the human confirms a title and acceptance criteria. The destination defaults to the source milestone; the human may select another milestone in the same roadmap. Create an ordinary `todo` task, with no implicit dependencies or automatic start. Linking to an existing task does not change that task's status or criteria.
- A linked item shows the target task and its current status. The item stays in the source inbox even when the target belongs to another milestone. The source task stays `done`; only an actual new task affects the destination milestone's completion percentage.

## Data and consistency

Persist feedback separately from tasks: stable ID, source milestone, optional source task, content and optional category, author and timestamp, plus resolution actor/time and either target task ID or closure reason. All feedback actions are human board actions. Record the original feedback rather than replacing it with the resulting task description.

Keep the existing roadmap task source and claim/review workflow. A created task is not reported as linked until it is visible from the canonical roadmap source. Make conversion retry-safe with a durable association between the feedback ID and the created task: if publishing the task succeeds but recording the resolution is interrupted, a retry reconciles that task rather than creating another one. Failed operations show a retryable error and do not silently resolve the feedback. Reject a conflicting resolution from a stale view and show the latest state. If a target disappears from the roadmap, retain the link ID and show it as unavailable rather than dropping the history.

## Acceptance scenarios

- Submit from a milestone at 100% and from a `done` task; after reload/restart both items are present, only the latter has a source task, and progress is unchanged.
- Convert in the same milestone and in a different milestone; each creates exactly one claimable `todo`, preserves the original feedback and source task state, and changes only the destination's task count.
- Link an existing task and close a separate item with a reason; history survives restart and neither action changes task counts.
- Exercise simultaneous resolution, interrupted conversion and retry, and a missing target. No duplicate tasks, lost feedback, or silent success.

Out of scope: reopening accepted tasks, automatic triage or agent kickoff, and feedback spanning multiple projects.
