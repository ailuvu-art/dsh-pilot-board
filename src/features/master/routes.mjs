/** Board HTTP routes of the Master agent (spec 2026-12-01-master-agent). `deps.service` is read per request. JSON-only, even for empty POSTs. */
export function routes(router, deps) {
  const service = () => deps.service
  router.get('/projects/:projectId/master', async ({ params, send }) => send(200, await service().masterInfo(params.projectId)))
  router.post('/projects/:projectId/master/open', async ({ params, body, send }) => {
    await body()
    send(200, await service().masterOpen(params.projectId))
  })
  router.post('/projects/:projectId/master/new', async ({ params, body, send }) => {
    await body()
    send(200, await service().masterNewConversation(params.projectId))
  })
  router.put('/projects/:projectId/master/model', async ({ params, body, send }) => {
    const input = await body()
    send(200, await service().masterSetModel(params.projectId, input?.selection))
  })
}
