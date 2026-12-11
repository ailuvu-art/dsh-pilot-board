/**
 * Error codes of the forge-sync feature (M17.2; docs/features/forge-sync.md).
 * `origin-mode-required` and `forge-merge-required` live in core
 * `STATUS_BY_CODE` because other features throw them too; this `fail` knows them.
 */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'forge-unavailable': 503,
  'forge-host-unsupported': 409,
  'forge-sign-in-required': 409,
  'forge-mode-required': 409,
  'forge-action-failed': 409,
  'forge-target-missing': 409,
})

export const errors = fail.codes
