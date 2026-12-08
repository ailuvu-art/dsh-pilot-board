/** HTTP routes for `.roadmap/` project bundle sync & legacy migration (spec 2026-12-08 §5). */
import { badRequest, optionalString } from '../../core/http.mjs'

function optionalBoolean(body, field) {
  const value = body[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw badRequest(`"${field}" must be a boolean.`)
  return value
}

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service }) {
  const base = '/projects/:projectId/sync'

  router.get(base, async ({ params, send }) => {
    send(200, await service.projectSyncStatus(params.projectId))
  })

  router.post(`${base}/push`, async ({ params, body, send }) => {
    const input = await body()
    const commitToBase = optionalBoolean(input, 'commitToBase')
    const force = optionalBoolean(input, 'force')
    const message = optionalString(input, 'message')
    send(200, await service.projectSyncPush(params.projectId, {
      ...(commitToBase === undefined ? {} : { commitToBase }),
      ...(force === undefined ? {} : { force }),
      ...(message === undefined ? {} : { message }),
    }))
  })

  router.post(`${base}/pull`, async ({ params, body, send }) => {
    const input = await body()
    const force = optionalBoolean(input, 'force')
    send(200, await service.projectSyncPull(params.projectId, {
      ...(force === undefined ? {} : { force }),
    }))
  })

  router.post(`${base}/migrate`, async ({ params, body, send }) => {
    const input = await body()
    const commitToBase = optionalBoolean(input, 'commitToBase')
    const removeLegacyMarkdown = optionalBoolean(input, 'removeLegacyMarkdown')
    send(200, await service.projectSyncMigrate(params.projectId, {
      ...(commitToBase === undefined ? {} : { commitToBase }),
      ...(removeLegacyMarkdown === undefined ? {} : { removeLegacyMarkdown }),
    }))
  })
}
