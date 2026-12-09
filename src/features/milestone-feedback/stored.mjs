/**
 * Milestone feedback follow-ups on a stored roadmap (M12.3; docs/features/roadmap-store.md §1.4, §7.1).
 *
 * In db mode the board writes the follow-up task itself: the draft is saved
 * (feedback row), the task carrying `feedbackId` is inserted into the stored
 * document in one `put` (`version + 1`), and the item is linked. The caller
 * holds the project's write slot (`kernel.serialize`), so nothing interleaves;
 * these helpers never take a lock.
 */
import { RoadmapError } from '../../core/errors.mjs'
import { DOC_BYTES_MAX, addTaskDoc, validateDoc } from '../../core/roadmap-doc.mjs'

/** Whether a view is of a project that reads its roadmap from the database. */
export const isDbView = view => view?.project?.roadmapSource === 'db'

/**
 * @param {{ read: (projectId: string) => Promise<object|null>, write: (projectId: string, doc: object) => Promise<void> }} roadmaps
 * @param {{ now: () => number, publish?: (projectId: string) => unknown }} options
 */
export function createStoredFollowUps(roadmaps, { now, publish }) {
  /**
   * The document with the prepared task inserted (not written), verified like
   * every stored write. Throws `roadmap-missing` without a document and
   * `invalid-feedback` when the task cannot be stored as drafted.
   * @param {string} projectId @param {{ id: string, conversion: object }} row
   */
  async function withFollowUp(projectId, row) {
    const doc = await roadmaps.read(projectId)
    if (doc === null || doc === undefined) {
      throw new RoadmapError('roadmap-missing', 'No stored roadmap in the database; import ROADMAP.md or create a milestone first.', 503)
    }
    const { taskId, destinationMilestoneId, title, criteria } = row.conversion
    let edited
    try {
      edited = addTaskDoc(doc, destinationMilestoneId, { id: taskId, title, description: '', doneWhen: criteria, depends: [], feedbackId: row.id })
    } catch (error) {
      if (error instanceof RoadmapError && error.code === 'unknown-milestone') throw error
      throw new RoadmapError('invalid-feedback', `The follow-up task cannot be added to the roadmap: ${error?.message ?? error}`, 400)
    }
    const { errors } = validateDoc(edited.doc, { markdownCompat: false })
    if (errors.length > 0) throw new RoadmapError('invalid-feedback', `The follow-up task cannot be added to the roadmap: ${errors[0].message}`, 400, { errors })
    const bytes = Buffer.byteLength(JSON.stringify(edited.doc), 'utf8')
    if (bytes > DOC_BYTES_MAX) throw new RoadmapError('invalid-feedback', `The follow-up task cannot be added to the roadmap: exceeds ${DOC_BYTES_MAX} bytes.`, 400)
    return { doc: { ...edited.doc, projectId, version: doc.version + 1, updatedAt: now() }, task: edited.task }
  }

  return {
    withFollowUp,
    /**
     * Write a document built by `withFollowUp` (§1.4 step 2).
     * @param {string} projectId @param {{ doc: object, task: object }} prepared
     * @returns {Promise<{ task: object, roadmapVersion: number }>}
     */
    async insert(projectId, prepared) {
      await roadmaps.write(projectId, prepared.doc)
      return { task: prepared.task, roadmapVersion: prepared.doc.version }
    },
    /** Publish the board once the item is linked too, so no board shows it half done. */
    async publish(projectId) {
      try {
        await publish?.(projectId)
      } catch {
        // Both writes are stored; the next refresh shows them.
      }
    },
  }
}
