import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pilotRowSchema } from '../../src/features/pilot/schema.mjs'
import { projectRecordSchema } from '../../src/domain.mjs'
import { PILOTS_DOMAIN_SPEC } from '../../src/core/store.mjs'

function resolveZod() {
  const tried = []
  const local = createRequire(import.meta.url)
  try {
    const zod = local('zod')
    return { z: zod.z ?? zod, from: local.resolve('zod') }
  } catch { tried.push('local') }
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    process.env.DSH_CHECKOUT,
    path.resolve(here, '../../../deepseek-harness'),
    path.resolve(here, '../../../../deepseek-harness'),
    path.resolve(here, '../../../../../../deepseek-harness'),
  ].filter(Boolean)
  for (const root of candidates) {
    for (const anchor of [path.join(root, 'packages/storage/storage-domain/package.json'), path.join(root, 'package.json')]) {
      if (!existsSync(anchor)) continue
      try {
        const req = createRequire(anchor)
        const zod = req('zod')
        return { z: zod.z ?? zod, from: req.resolve('zod') }
      } catch { tried.push(anchor) }
    }
  }
  return { z: null, tried }
}

const { z, from, tried } = resolveZod()
const skip = z ? false : `zod not resolvable (tried ${tried.join(', ')}); set DSH_CHECKOUT to a DSH checkout with node_modules`
test('resolves the real zod for pilot schemas', { skip }, t => t.diagnostic(`zod from ${from}`))

test('pilotRowSchema validates a full pilot record and rejects invalid phases', { skip }, () => {
  const schema = pilotRowSchema(z)
  const valid = {
    id: '00000000-0000-4000-8000-000000000001',
    projectId: 'proj-1',
    milestoneId: 'M14',
    milestoneTitle: 'Milestone pilot',
    taskIds: ['M14.1', 'M14.2'],
    sessionId: 'session-1',
    goalId: 'goal-1',
    branch: 'pilot/m14-milestone-pilot',
    worktree: '/tmp/wt',
    phase: 'spec',
    resumePhase: null,
    blockerReason: null,
    draftSpec: null,
    pendingQuestion: null,
    revisions: [],
    reviews: [],
    qaRuns: [],
    decisions: [],
    taskProgress: {},
    lastMerge: null,
    superpowers: false,
    history: [{ phase: 'spec', actor: 'human', text: 'Pilot started', at: 1000 }],
    createdAt: 1000,
    updatedAt: 1000,
  }
  assert.deepEqual(schema.parse(valid), valid)
  assert.throws(() => schema.parse({ ...valid, phase: 'bogus' }))
})

test('projectRecordSchema accepts optional pilotConfig', { skip }, () => {
  const schema = projectRecordSchema(z)
  const parsed = schema.parse({
    projectId: 'proj-1',
    commonDir: '/repo/.git',
    repoName: 'repo',
    baseBranch: 'main',
    roadmapPath: 'ROADMAP.md',
    events: [],
    updatedAt: 1000,
    pilotConfig: { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 150 },
  })
  assert.deepEqual(parsed.pilotConfig, { superpowers: true, superpowersInstall: 'project', maxGoalRounds: 150 })
})

test('the pilot storage-domain name is accepted by DSH', () => {
  assert.match(PILOTS_DOMAIN_SPEC.name, /^[a-z][a-z0-9_]*$/)
})
