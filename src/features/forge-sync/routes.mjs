/** HTTP routes of the forge-sync feature (M17.2; docs/features/forge-sync.md). */
export function routes(router, { service }) {
  router.get('/projects/:projectId/change-requests', async ({ params, send }) => {
    send(200, await service.forgeSyncStatus({ projectId: params.projectId }))
  })
}
