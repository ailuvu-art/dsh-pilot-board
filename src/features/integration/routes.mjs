/**
 * Approve and merge on the board (SPEC §10.6). Approve merges the task branch
 * through the integrator when one runs; `merge: false` approves without merging.
 */

import { fail } from '../../core/errors.mjs'
import { badRequest, requiredString } from '../../core/http.mjs'

const CONFIRMATION = /^[a-f0-9]{64}$/

/** Origin mode never merges locally; thrown again inside the reservation, after any queued settings write. */
const originMode = () => fail('forge-merge-required', 'This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.')

/** @param {Record<string, unknown>} input */
function checkConfirmation(input) {
  if (input.confirmation !== undefined && (typeof input.confirmation !== 'string' || !CONFIRMATION.test(input.confirmation))) {
    throw badRequest('confirmation must be the integration confirmation token.')
  }
}

/**
 * @param {ReturnType<import('../../core/http.mjs').createRouter>} router
 * @param {import('../../api.mjs').ApiDeps} deps
 */
export function routes(router, { service, integrator }) {
  router.post('/tasks/:taskId/approve', async ({ params, body, send }) => {
    const { taskId } = params
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    checkConfirmation(input)
    // `merge: false`: the human approves without merging, e.g. a branch merged by hand.
    if (input.merge !== undefined && typeof input.merge !== 'boolean') throw badRequest('merge must be a boolean.')
    const merge = input.merge !== false
    // Origin mode merges through PR/MRs only; a stale client must not merge locally.
    if (merge && service.forgeSyncModeOf?.(projectId) === 'origin') throw originMode()
    if (!merge && service.view(projectId).integrating?.taskId === taskId) {
      throw fail('integration-running', `Task ${taskId} is being merged; wait for it to finish.`)
    }
    if (merge && integrator !== undefined && integrator !== null && await integrator.approve({ projectId, taskId, confirmation: input.confirmation })) {
      return send(202, service.view(projectId))
    }
    if (merge && input.confirmation !== undefined) throw fail('integration-confirmation-required', 'The confirmed integration is no longer available.')
    send(200, await service.approve({ projectId, taskId, directOnly: merge }))
  })

  router.post('/tasks/:taskId/merge', async ({ params, body, send }) => {
    const { taskId } = params
    const input = await body()
    const projectId = requiredString(input, 'projectId')
    checkConfirmation(input)
    if (service.forgeSyncModeOf?.(projectId) === 'origin') {
      throw fail('forge-merge-required', 'This project merges through PR/MRs (origin mode). Use Open PR/MR or Merge.')
    }
    if (integrator === undefined || integrator === null) throw fail('not-integrable', 'Merging is not available on this Host.')
    await integrator.merge({ projectId, taskId, confirmation: input.confirmation })
    send(202, service.view(projectId))
  })
}
