/**
 * Manual completion route (spec 2026-12-02-mark-task-done-design). Human-only:
 * it is a board action and never exposed as an agent tool.
 */
import { requiredString } from '../../core/http.mjs'

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service }) {
  router.post('/tasks/:taskId/mark-done', async ({ params, body, send }) => {
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    send(200, await service.markTaskDone({ projectId, taskId: params.taskId }))
  })
}
