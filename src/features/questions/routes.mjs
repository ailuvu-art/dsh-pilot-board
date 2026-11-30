/** Board replies to agent questions (SPEC §10, M2.2). */

import { requiredQuery, requiredString } from '../../core/http.mjs'

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service }) {
  router.get('/questions', ({ url, send }) => send(200, { questions: service.listQuestions({ projectId: requiredQuery(url, 'projectId') }) }))

  router.post('/questions/:questionId/reply', async ({ params, body, send }) => {
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    send(200, await service.replyQuestion({ projectId }, { questionId: params.questionId, text: requiredString(input, 'text') }))
  })
  router.post('/questions/:questionId/retry', async ({ params, body, send }) => {
    const projectId = requiredString(await body(), 'projectId')
    send(200, await service.retryQuestion({ projectId }, { questionId: params.questionId }))
  })
  router.post('/questions/:questionId/reconcile', async ({ params, body, send }) => {
    const projectId = requiredString(await body(), 'projectId')
    send(200, await service.reconcileQuestion({ projectId }, { questionId: params.questionId }))
  })
}
