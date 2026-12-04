import { defineErrors } from '../../core/errors.mjs'

export const errors = Object.freeze({
  'unknown-pilot': 404,
  'pilot-not-startable': 409,
  'pilot-wrong-phase': 409,
  'pilot-gate-unmet': 409,
  'pilot-not-owner': 403,
  'pilot-stale-revision': 409,
  'pilot-goal-unavailable': 503,
  'pilot-start-failed': 500,
  'pilot-skills-install-failed': 502,
  'pilot-cleanup-not-needed': 409,
})

export const fail = defineErrors(errors)
