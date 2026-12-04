# Compact pilot milestone groups

## Board behavior

Once a pilot starts, show its milestone in a dedicated **Pilot milestones** section above the Kanban lanes. The milestone header shows its ID, name, current pilot phase, and completed task count. Each group starts expanded and can be collapsed independently without affecting the pilot.

List every task in the milestone in roadmap order, including completed tasks. Use a single row per task: ID, title, then status. On narrow screens truncate the title before hiding the ID or status. Each row opens the existing task details so the full title and actions remain available.

While the pilot is active, show these tasks only in the milestone group, not in their regular Kanban lanes. Keep the group visible through pauses and approval gates. Once the pilot is no longer active, return the tasks to the standard board presentation. Milestones without an active pilot keep their normal presentation throughout.

## Scope

Use existing board and pilot state to determine placement and progress. This changes presentation only: no new storage, task states, or pilot actions. Keep the existing pilot controls and approval gates reachable.

## Verification

Check that starting a pilot moves its tasks without duplication, progress updates in place, and completing or ending the pilot restores standard placement. Verify collapse, keyboard navigation, task detail access, and narrow layouts. Confirm that non-pilot milestones and pilot gates still work as before.
