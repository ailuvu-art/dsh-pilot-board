/**
 * The feature registry: the one list of feature modules the host composes.
 *
 * Each entry is a feature's `index.mjs` descriptor (`id`, and optionally
 * `routes(router, deps)`, `tools(kit)`, `extendService(kernel, deps)`).
 * Adding a feature adds exactly one import and one array entry here; keep both
 * sorted by id so parallel branches insert at different lines.
 * See ARCHITECTURE.md.
 */
import * as activity from './activity/index.mjs'
import * as agents from './agents/index.mjs'
import * as delegate from './delegate/index.mjs'
import * as forgeSync from './forge-sync/index.mjs'
import * as integration from './integration/index.mjs'
import * as manualCompletion from './manual-completion/index.mjs'
import * as master from './master/index.mjs'
import * as milestoneFeedback from './milestone-feedback/index.mjs'
import * as originSync from './origin-sync/index.mjs'
import * as pilot from './pilot/index.mjs'
import * as projectSync from './project-sync/index.mjs'
import * as qaReports from './qa-reports/index.mjs'
import * as roadmapStore from './roadmap-store/index.mjs'
import * as start from './start/index.mjs'

/** @type {ReadonlyArray<import('./types.mjs').Feature>} */
export const FEATURES = Object.freeze([
  activity,
  agents,
  delegate,
  forgeSync,
  integration,
  manualCompletion,
  master,
  milestoneFeedback,
  originSync,
  pilot,
  projectSync,
  qaReports,
  roadmapStore,
  start,
])
