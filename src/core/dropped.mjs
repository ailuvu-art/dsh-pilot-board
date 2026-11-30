/**
 * Dropped milestones (spec 2026-12-01-master-agent §4). A milestone with a
 * `roadmap-dropped` marker keeps its tasks in place: `todo` tasks become
 * `dropped` (not claimable); claimed, in-review and done tasks keep their
 * status so running work is never broken.
 * @template {{ status: string }} T
 * @param {{ date: string, reason: string }|null|undefined} dropped parser value
 * @param {T[]} tasks
 * @returns {{ dropped: { date: string, reason: string }|null, tasks: T[] }}
 */
export function dropView(dropped, tasks) {
  if (dropped === null || dropped === undefined) return { dropped: null, tasks }
  return {
    dropped: { date: dropped.date, reason: dropped.reason },
    tasks: tasks.map(task => (task.status === 'todo' ? { ...task, status: 'dropped' } : task)),
  }
}
