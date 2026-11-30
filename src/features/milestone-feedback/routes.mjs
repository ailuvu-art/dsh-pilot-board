/** Milestone feedback inbox, conversion to tasks and verification sessions (SPEC §10.2, M6.4). */

import { RoadmapError } from '../../core/errors.mjs'
import { fail } from './errors.mjs'
import { BOARD_ACTOR, required } from '../../core/http.mjs'

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, deps) {
  const feedback = () => required(deps.feedback, () => fail('feedback-unavailable', 'Milestone feedback is not available on this Host.'))

  /**
   * Open an agent session for one feedback item (M6.4). The answer is
   * `{ feedback?, session: { sessionId, kickoff } | { error: { code, message } } }`;
   * `strict` throws the failure instead (the retry route), so its status is the HTTP status.
   * @param {string} projectId @param {string} id @param {{ strict?: boolean }} [options]
   */
  const openFeedbackSession = async (projectId, id, { strict = false } = {}) => {
    try {
      if (deps.feedbackSessions === undefined || deps.feedbackSessions === null) throw fail('start-unavailable', 'Opening a session is not available on this Host.')
      const { sessionId, kickoff, feedback: record } = await deps.feedbackSessions.open(projectId, id)
      return { feedback: record, session: { sessionId, kickoff } }
    } catch (error) {
      if (strict) throw error
      const known = error instanceof RoadmapError
      return { session: { error: { code: known ? error.code : 'start-failed', message: String(error?.message ?? error), status: known ? error.status : 500 } } }
    }
  }

  router.get('/projects/:projectId/feedback', async ({ params, send }) => {
    const { projectId } = params
    send(200, { counts: await feedback().counts(projectId) })
  })

  router.get('/projects/:projectId/milestones/:milestoneId/feedback', async ({ params, send }) => {
    const { projectId, milestoneId } = params
    send(200, { feedback: await feedback().list(projectId, milestoneId) })
  })
  router.post('/projects/:projectId/milestones/:milestoneId/feedback', async ({ params, body, send }) => {
    const { projectId, milestoneId } = params
    const service = feedback()
    const { text, sourceTaskId, category, openSession } = await body()
    if (openSession !== undefined && openSession !== null && typeof openSession !== 'boolean') throw fail('invalid-feedback', 'openSession must be a boolean.')
    const created = await service.add(projectId, { milestoneId, text, sourceTaskId, category }, BOARD_ACTOR)
    if (openSession !== true) return send(201, { feedback: created })
    // Saved first: a session that cannot open is reported beside the kept item (M6.4).
    const opened = await openFeedbackSession(projectId, created.id)
    send(201, { feedback: opened.feedback ?? created, session: opened.session })
  })

  router.post('/projects/:projectId/feedback/:feedbackId/session', async ({ params, body, send }) => {
    const { projectId, feedbackId } = params
    feedback()
    await body()
    send(200, await openFeedbackSession(projectId, feedbackId, { strict: true }))
  })

  router.post('/projects/:projectId/feedback/:feedbackId/conversion', async ({ params, body, send }) => {
    const { projectId, feedbackId } = params
    const service = feedback()
    const { version, destinationMilestoneId, title, criteria, regenerate, cancel } = await body()
    if (cancel !== undefined && cancel !== null) {
      if (typeof cancel !== 'boolean') throw fail('invalid-feedback', 'cancel must be a boolean.')
      if (cancel && regenerate !== undefined && regenerate !== null && regenerate !== false) throw fail('invalid-feedback', 'Give at most one of cancel and regenerate.')
      if (cancel) return send(200, await service.cancelConversion(projectId, feedbackId, { version }))
    }
    send(200, await service.prepareConversion(projectId, feedbackId, { version, destinationMilestoneId, title, criteria, regenerate }, BOARD_ACTOR))
  })

  router.post('/projects/:projectId/feedback/:feedbackId/reconcile', async ({ params, body, send }) => {
    const { projectId, feedbackId } = params
    const service = feedback()
    await body()
    send(200, await service.reconcileConversion(projectId, feedbackId))
  })

  router.post('/projects/:projectId/feedback/:feedbackId/resolve', async ({ params, body, send }) => {
    const { projectId, feedbackId } = params
    const service = feedback()
    const { version, targetTaskId, reason } = await body()
    send(200, { feedback: await service.resolve(projectId, feedbackId, { version, targetTaskId, reason }, BOARD_ACTOR) })
  })
}
