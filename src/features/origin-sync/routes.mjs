/** HTTP routes of the origin-sync feature (M17.1; docs/features/origin-sync.md §4). */
export function routes(router, { service }) {
  const base = '/projects/:projectId/origin'

  router.get(base, async ({ params, send }) => {
    send(200, await service.originStatus(params.projectId))
  })

  router.post(`${base}/push`, async ({ params, send }) => {
    send(200, await service.originPush(params.projectId))
  })

  router.post(`${base}/retry`, async ({ params, send }) => {
    send(200, await service.originRetry(params.projectId))
  })
}
