/** HTTP routes of the forge-sync feature (M17.2; docs/features/forge-sync.md). */
import { badRequest, requiredString } from '../../core/http.mjs'

export function confirmationOf(input) {
  const { confirmation } = input
  if (confirmation !== undefined && (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation))) {
    throw badRequest('"confirmation" must be a 64-character lowercase hex token.')
  }
  return confirmation
}

export function routes(router, { service }) {
  router.get('/projects/:projectId/change-requests', async ({ params, send }) => {
    send(200, await service.forgeSyncStatus({ projectId: params.projectId }))
  })

  const base = '/tasks/:taskId/change-request'
  for (const [suffix, method, status] of [['', 'forgeOpen', 201], ['/merge', 'forgeMerge', 200], ['/retry', 'forgeRetry', 200]]) {
    router.post(`${base}${suffix}`, async ({ body, params, send }) => {
      const input = await body()
      const projectId = requiredString(input, 'projectId')
      send(status, await service[method]({ projectId, subject: 'task', subjectId: params.taskId, confirmation: confirmationOf(input) }))
    })
  }
}
