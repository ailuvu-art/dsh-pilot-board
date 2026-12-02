/**
 * The Superpowers methods of the pilot feature (spec 2026-12-02-milestone-pilot
 * §6). Kept out of `service.mjs` so the pilot service stays within its size
 * budget; everything here reads and writes through the kernel port only.
 *
 * @module features/pilot/skills-service
 */
import { homedir } from 'node:os'

import { fail as coreFail } from '../../core/errors.mjs'
import * as gitModule from '../../core/git.mjs'
import { detectSuperpowers, installSuperpowersForUser } from './skills.mjs'

/**
 * @param {{ kernel: import('../../core/service.mjs').Kernel, pilotPorts?: Record<string, any> }} options
 */
export function createPilotSkills({ kernel, pilotPorts = {} }) {
  const home = () => pilotPorts.homeDir ?? homedir()
  /** The project's main working tree, where `.agent/` lives, or null for a bare repo. */
  const rootOf = projectId => gitModule.mainWorktreeRoot(kernel.requireRecord(projectId).commonDir)

  /**
   * Write one project-config change under the write slot, with the same
   * optimistic version check the board's other settings use.
   */
  function updateConfig({ projectId, patch, baseConfigVersion }) {
    return kernel.serialize(projectId, async () => {
      const record = kernel.requireRecord(projectId)
      kernel.assertConfigVersion(record, baseConfigVersion)
      const next = {
        ...record,
        configVersion: (record.configVersion ?? 1) + 1,
        pilotConfig: { ...(record.pilotConfig ?? {}), ...patch },
        updatedAt: kernel.now(),
      }
      await kernel.table.put(projectId, next)
      // Re-derive, so the published board carries the new config version.
      kernel.publish(projectId, kernel.viewOf(next, await kernel.readRoadmap(next)))
      return next
    })
  }

  /** Detection plus what this project has chosen. @param {string} projectId */
  async function status(projectId) {
    const record = kernel.requireRecord(projectId)
    const config = record.pilotConfig ?? {}
    const detected = await detectSuperpowers({ homeDir: home(), projectRoot: rootOf(projectId) })
    return { ...detected, enabled: config.superpowers === true, installQueued: config.superpowersInstall === 'project' }
  }

  return {
    /** @param {{ projectId: string }} query */
    pilotSkillsStatus: ({ projectId }) => status(projectId),

    /**
     * A user-level install runs now; a project-level one is queued for the next
     * pilot branch, because the main checkout must stay clean for the merge.
     * @param {{ projectId: string, scope: 'user'|'project', baseConfigVersion?: number }} input
     */
    async pilotSkillsInstall({ projectId, scope, baseConfigVersion }) {
      if (scope === 'project') {
        await updateConfig({ projectId, baseConfigVersion, patch: { superpowers: true, superpowersInstall: 'project' } })
        return status(projectId)
      }
      if (scope !== 'user') throw coreFail('bad-request', '"scope" must be "user" or "project".')
      const before = await status(projectId)
      await installSuperpowersForUser({ missing: before.missing, homeDir: home(), cloneRepo: pilotPorts.cloneRepo })
      return status(projectId)
    },

    /** @param {{ projectId: string, enabled: boolean, baseConfigVersion: number }} input */
    async pilotSetSuperpowers({ projectId, enabled, baseConfigVersion }) {
      await updateConfig({ projectId, baseConfigVersion, patch: { superpowers: Boolean(enabled) } })
      return status(projectId)
    },

    /** The starter committed the queued skills, so the request is satisfied. */
    async pilotSkillsApplied({ projectId }) {
      await updateConfig({ projectId, patch: { superpowersInstall: null } })
      return status(projectId)
    },
  }
}
