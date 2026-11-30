/** Configuration resolution (SPEC §11). Independent of Schemastery so tests can call it. */
export const DEFAULT_CONFIG = Object.freeze({
  baseBranch: 'main',
  roadmapPath: 'ROADMAP.md',
  pollIntervalMs: 5000,
  gitTimeoutMs: 5000,
  verifyTimeoutMs: 600_000,
  maxEventsPerProject: 5000,
  toolResultMaxChars: 6000,
  autoReleaseOnError: true,
})

const NUMBERS = [['pollIntervalMs', 250], ['gitTimeoutMs', 250], ['maxEventsPerProject', 10], ['toolResultMaxChars', 500], ['verifyTimeoutMs', 1000]]
const STRINGS = ['baseBranch', 'roadmapPath']
const BOOLEANS = ['autoReleaseOnError']

/** @param {object} [raw] @returns {Readonly<typeof DEFAULT_CONFIG>} */
export function resolveConfig(raw = {}) {
  const out = { ...DEFAULT_CONFIG }
  for (const [k, min] of NUMBERS) {
    if (raw[k] === undefined) continue
    if (!Number.isSafeInteger(raw[k]) || raw[k] < min) throw new Error(`dsh-roadmap-board: config.${k} must be an integer >= ${min}`)
    out[k] = raw[k]
  }
  for (const k of STRINGS) {
    if (raw[k] === undefined) continue
    if (typeof raw[k] !== 'string' || !raw[k].trim()) throw new Error(`dsh-roadmap-board: config.${k} must be a non-empty string`)
    out[k] = raw[k].trim()
  }
  for (const k of BOOLEANS) {
    if (raw[k] === undefined) continue
    if (typeof raw[k] !== 'boolean') throw new Error(`dsh-roadmap-board: config.${k} must be a boolean`)
    out[k] = raw[k]
  }
  return Object.freeze(out)
}
