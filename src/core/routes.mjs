/**
 * Core board routes (SPEC §10): projects, the view and its live stream,
 * reload, project settings, and the human task actions the kernel owns
 * (feedback, release, reopen). Feature routes live in `src/features/<name>/routes.mjs`.
 */

import { RoadmapError } from './errors.mjs'
import { normalizeRemoteName } from './git-remote.mjs'
import { badRequest, optionalString, requiredQuery, requiredString } from './http.mjs'

/**
 * @param {ReturnType<import('./http.mjs').createRouter>} router
 * @param {import('../api.mjs').ApiDeps & { streams: ReturnType<import('./sse.mjs').createStreamHub> }} deps
 */
export function routes(router, { service, cwdOfSession, streams }) {
  router.get('/projects', ({ send }) => send(200, { projects: service.listProjects() ?? [] }))

  router.get('/view', async ({ url, send }) => {
    const projectId = url.searchParams.get('projectId')
    const sessionId = url.searchParams.get('sessionId')
    if (projectId !== null && projectId !== '') return send(200, await service.refresh(projectId))
    if (sessionId !== null && sessionId !== '') {
      const cwd = await cwdOfSession?.(sessionId)
      if (typeof cwd !== 'string' || cwd === '') {
        throw new RoadmapError('unknown-session', `No working directory for session ${sessionId}.`, 404)
      }
      const resolved = await service.projectForCwd(cwd)
      return send(200, await service.refresh(resolved))
    }
    throw badRequest('Query parameter "projectId" or "sessionId" is required.')
  })

  router.get('/stream', ({ url, req, res, peer }) => {
    const projectId = requiredQuery(url, 'projectId')
    const opened = streams.open(req, res, projectId, peer?.signal)
    if (opened.error !== undefined) throw opened.error
  })

  router.post('/reload', async ({ body, send }) => {
    send(200, await service.refresh(requiredString(await body(), 'projectId'), { force: true }))
  })

  // A settings write needs a project id: the bare collection path only allows PUT on a project.
  router.put('/projects/settings', ({ methodNotAllowed }) => methodNotAllowed('PUT'))
  router.put('/projects/:projectId/settings', async ({ params, body, send }) => {
    const { projectId } = params
    const input = await body()
    const patch = {
      baseBranch: optionalString(input, 'baseBranch'),
      roadmapPath: optionalString(input, 'roadmapPath'),
      verifyCommand: optionalString(input, 'verifyCommand'),
      syncMode: optionalString(input, 'syncMode'),
      remoteName: optionalString(input, 'remoteName'),
    }
    if (Object.values(patch).every(field => field === undefined)) {
      throw badRequest('Provide "baseBranch", "roadmapPath", "verifyCommand", "syncMode" or "remoteName".')
    }
    for (const field of ['baseBranch', 'roadmapPath']) {
      if (patch[field] !== undefined && patch[field].trim() === '') throw badRequest(`"${field}" must not be empty.`)
    }
    if (patch.syncMode !== undefined && patch.syncMode !== 'local' && patch.syncMode !== 'origin') {
      throw badRequest('"syncMode" must be "local" or "origin".')
    }
    if (patch.remoteName !== undefined) {
      patch.remoteName = normalizeRemoteName(patch.remoteName)
      if (patch.remoteName === null) throw badRequest('"remoteName" must be a plain Git remote name.')
    }
    // Optional optimistic check (M12.2): a stale editor gets 409 config-version-conflict.
    const base = input.baseConfigVersion
    if (base !== undefined && base !== null && !Number.isInteger(base)) throw badRequest('"baseConfigVersion" must be an integer.')
    send(200, await service.setProjectSettings(projectId, base === undefined || base === null ? patch : { ...patch, baseConfigVersion: base }))
  })

  router.post('/tasks/:taskId/feedback', async ({ params, body, send }) => {
    const { taskId } = params
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    send(200, await service.feedback({ projectId, taskId, text: requiredString(input, 'text') }))
  })

  router.post('/tasks/:taskId/release', async ({ params, body, send }) => {
    const { taskId } = params
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    send(200, await service.release({ projectId, taskId, text: optionalString(input, 'reason') }))
  })

  router.post('/tasks/:taskId/reopen', async ({ params, body, send }) => {
    const { taskId } = params
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    send(200, await service.reopen({ projectId, taskId }))
  })
}
