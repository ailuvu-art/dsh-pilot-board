import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'not-master': 403,
  'proposal-invalid': 400,
  'proposal-stale': 409,
  'proposal-closed': 409,
  'unknown-proposal': 404,
  'base-busy': 409,
  'session-not-supervisable': 403,
  'invalid-master-message': 400,
  'master-unavailable': 503,
  'master-session-unavailable': 409,
  'master-model-unavailable': 409,
  'invalid-master-model': 400,
})
export const errors = fail.codes
