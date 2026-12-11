/**
 * Error codes of the origin-sync feature (M17.1; docs/features/origin-sync.md).
 * `origin-missing` lives in core `STATUS_BY_CODE` because the kernel's settings
 * write refuses origin mode for it.
 */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({
  'origin-mode-required': 409,
})

export const errors = fail.codes
