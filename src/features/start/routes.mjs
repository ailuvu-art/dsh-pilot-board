/** Start a task from the board (SPEC §10.1). */

import { RoadmapError } from '../../core/errors.mjs'
import { optionalString, requiredString } from '../../core/http.mjs'

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { starter, startAvailable }) {
  router.get('/capabilities', ({ send }) => send(200, { start: startAvailable?.() ?? Boolean(starter) }))

  router.post('/tasks/:taskId/start', async ({ params, body, send }) => {
    if (starter === undefined || starter === null) throw new RoadmapError('start-unavailable', 'Starting a session is not available on this Host.', 503)
    const { taskId } = params
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    const mode = requiredString(input, 'mode')
    const sessionId = optionalString(input, 'sessionId')
    send(200, await starter.start({ projectId, taskId, mode, sessionId }))
  })
}
