/**
 * Revisions, decisions, artifacts and revision feedback on the board
 * (SPEC §10.3, §10.4, §10.8).
 */

import { BOARD_ACTOR } from '../../core/http.mjs'

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service }) {
  // M3.3: the board's revision list (summaries without content).
  router.get('/projects/:projectId/revisions', ({ params, url, send }) => {
    const taskId = url.searchParams.get('taskId')
    send(200, service.listRevisions({ projectId: params.projectId, ...(taskId === null || taskId === '' ? {} : { taskId }) }))
  })

  router.get('/projects/:projectId/revisions/:revisionId', ({ params, send }) => {
    send(200, service.getRevision({ projectId: params.projectId, revisionId: params.revisionId }))
  })

  // M3.2: the human decision on one exact revision. `expectedVersion` is the
  // decision version the board showed; a stale one is refused with 409.
  router.get('/projects/:projectId/revisions/:revisionId/decision', ({ params, send }) => {
    send(200, service.getDecision({ projectId: params.projectId, revisionId: params.revisionId }))
  })
  router.post('/projects/:projectId/revisions/:revisionId/decision', async ({ params, body, send }) => {
    const { projectId, revisionId } = params
    const input = await body()
    send(200, await service.decideRevision({
      projectId, revisionId, decision: input.decision, reason: input.reason, expectedVersion: input.expectedVersion,
    }, BOARD_ACTOR))
  })

  // M4.1: feedback on one exact revision (optionally about one of its artifacts).
  router.get('/projects/:projectId/revisions/:revisionId/feedback', ({ params, send }) => {
    send(200, service.listRevisionFeedback({ projectId: params.projectId, revisionId: params.revisionId }))
  })
  router.post('/projects/:projectId/revisions/:revisionId/feedback', async ({ params, body, send }) => {
    const { projectId, revisionId } = params
    const input = await body()
    send(201, { feedback: await service.addRevisionFeedback({ projectId, revisionId, artifactId: input.artifactId, text: input.text }, BOARD_ACTOR) })
  })

  // M4.1: one artifact with its source.
  router.get('/projects/:projectId/artifacts/:artifactId', ({ params, send }) => {
    send(200, service.getArtifact({ projectId: params.projectId, artifactId: params.artifactId }))
  })
}
