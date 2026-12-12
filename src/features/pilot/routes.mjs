import { requiredString } from '../../core/http.mjs'
import { fail } from './errors.mjs'

export function routes(router, deps) {
  router.get('/pilot/skills/:projectId', async ({ params, send }) => {
    send(200, { skills: await deps.service.pilotSkillsStatus({ projectId: params.projectId }) })
  })
  router.post('/pilot/skills/install', async ({ body, send }) => {
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    const scope = requiredString(input, 'scope')
    send(200, { skills: await deps.service.pilotSkillsInstall({ projectId, scope, baseConfigVersion: input.baseConfigVersion }) })
  })
  router.put('/pilot/skills/enabled', async ({ body, send }) => {
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    if (typeof input.enabled !== 'boolean') throw fail('bad-request', '"enabled" must be true or false.')
    send(200, { skills: await deps.service.pilotSetSuperpowers({ projectId, enabled: input.enabled, baseConfigVersion: input.baseConfigVersion }) })
  })

  router.post('/pilot/start', async ({ body, send }) => {
    if (!deps.pilotStarter) throw fail('pilot-goal-unavailable', 'Pilot startup is unavailable on this Host.')
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    const milestoneId = requiredString(input, 'milestoneId')
    send(202, { pilot: await deps.pilotStarter.start({ projectId, milestoneId }) })
  })
  router.get('/pilot/projects/:projectId', async ({ params, send }) => {
    send(200, await deps.service.pilotList({ projectId: params.projectId }))
  })
  router.get('/pilot/projects/:projectId/milestones/:milestoneId', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotGet({ projectId: params.projectId, milestoneId: params.milestoneId }) })
  })
  router.post('/pilot/runs/:pilotId/answer', async ({ params, body, send }) => {
    const text = requiredString(await body(), 'text')
    send(200, { pilot: await deps.service.pilotAnswer({ pilotId: params.pilotId, text }) })
  })
  router.post('/pilot/runs/:pilotId/decide', async ({ params, body, send }) => {
    const { gate, revision, confirmation, decision, text } = await body()
    const { pilotId } = params
    if (gate === 'review' && decision === 'approve') {
      // Origin mode merges through PR/MRs only; the forge route owns that path.
      const { projectId } = typeof deps.service.forgeSyncModeOf === 'function' ? await deps.service.pilotGetById(pilotId) : {}
      if (projectId !== undefined && deps.service.forgeSyncModeOf(projectId) === 'origin') {
        throw fail('forge-merge-required', 'This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.')
      }
      if (!deps.pilotMerger) throw fail('pilot-goal-unavailable', 'Pilot merging is unavailable on this Host.')
      return send(202, await deps.pilotMerger.begin({ pilotId, confirmation }))
    }
    send(200, { pilot: await deps.service.pilotDecide({ pilotId, gate, revision, decision, text }) })
  })
  router.post('/pilot/runs/:pilotId/pause', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotPause({ pilotId: params.pilotId }) })
  })
  router.post('/pilot/runs/:pilotId/resume', async ({ params, send }) => {
    const { pilotId } = params
    const { phase } = await deps.service.pilotGetById(pilotId)
    const pilot = phase === 'paused' || phase === 'blocked'
      ? await deps.service.pilotResume({ pilotId })
      : await deps.service.pilotRearm({ pilotId })
    send(200, { pilot })
  })
  router.post('/pilot/runs/:pilotId/abort', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotAbort({ pilotId: params.pilotId }) })
  })
  router.post('/pilot/runs/:pilotId/cleanup', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotRetryCleanup({ pilotId: params.pilotId }) })
  })
  router.post('/pilot/runs/:pilotId/cleanup/dismiss', async ({ params, send }) => {
    send(200, { pilot: await deps.service.pilotDismissCleanup({ pilotId: params.pilotId }) })
  })
}
