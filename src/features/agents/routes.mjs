/**
 * Project agents and their model mappings (SPEC §10.7). Definitions are stored
 * per project (M12.4, docs/features/roadmap-store.md §7.3); `.agent/agents` is
 * synced explicitly by import and export.
 */

import { fail } from './errors.mjs'
import { required } from '../../core/http.mjs'

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, deps) {
  const agents = () => required(deps.agents, () => fail('agents-unavailable', 'Project agents are not available on this Host.'))

  router.get('/projects/:projectId/models', async ({ params, send }) => send(200, { models: await agents().models(params.projectId) }))

  router.get('/projects/:projectId/agent-links', async ({ params, send }) => send(200, { links: await agents().links(params.projectId) }))
  router.post('/projects/:projectId/agent-links', async ({ params, body, send }) => {
    const service = agents()
    const { projectId } = params
    await body()
    send(200, await service.applyLinks(projectId))
  })

  router.get('/projects/:projectId/agents', async ({ params, send }) => send(200, await agents().directory(params.projectId)))
  router.post('/projects/:projectId/agents', async ({ params, body, send }) => {
    const service = agents()
    send(201, { agent: await service.create(params.projectId, await body()) })
  })
  router.post('/projects/:projectId/agents/import', async ({ params, body, send }) => {
    const service = agents()
    send(200, await service.importFiles(params.projectId, await body()))
  })
  router.post('/projects/:projectId/agents/export', async ({ params, body, send }) => {
    const service = agents()
    send(200, await service.exportFiles(params.projectId, await body()))
  })
  router.put('/projects/:projectId/agents/:name', async ({ params, body, send }) => {
    const service = agents()
    send(200, { agent: await service.update(params.projectId, params.name, await body()) })
  })
  router.put('/projects/:projectId/agents/:name/model', async ({ params, body, send }) => {
    const service = agents()
    send(200, { agent: await service.setModel(params.projectId, params.name, await body()) })
  })
  router.post('/projects/:projectId/agents/:name/remove', async ({ params, body, send }) => {
    const service = agents()
    send(200, await service.remove(params.projectId, params.name, await body()))
  })
}
