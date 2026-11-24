/** Host entry for dsh-roadmap-board (SPEC.md). Plain ESM, no build step. */
import { createRequire } from 'node:module'
import { resolveConfig, DEFAULT_CONFIG } from './src/config.mjs'

const require = createRequire(import.meta.url)

export const name = 'roadmap-board'
export const inject = ['storageDomain']
export { resolveConfig, DEFAULT_CONFIG }

export let Config
try {
  const s = require('@deepseek-ai/schemastery')
  const z = s.default ?? s
  Config = z.object({
    baseBranch: z.string().default('main'),
    roadmapPath: z.string().default('ROADMAP.md'),
    pollIntervalMs: z.number().min(250).default(5000),
    gitTimeoutMs: z.number().min(250).default(5000),
    maxEventsPerProject: z.number().min(10).default(5000),
    toolResultMaxChars: z.number().min(500).default(6000),
    autoReleaseOnError: z.boolean().default(true),
  })
} catch {
  Config = undefined
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  ctx.logger?.('roadmap-board')?.info?.('loaded (scaffold)')
  return { config }
}
