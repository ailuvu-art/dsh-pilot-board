/**
 * Error codes of the origin-sync feature (M17.1; docs/features/origin-sync.md).
 * `origin-missing` lives in core `STATUS_BY_CODE` because the kernel's settings
 * write refuses origin mode for it; `origin-mode-required` lives there too
 * because forge-sync (M17.2) throws it as well. This `fail` knows core codes.
 */
import { defineErrors } from '../../core/errors.mjs'

export const fail = defineErrors({})

export const errors = fail.codes
