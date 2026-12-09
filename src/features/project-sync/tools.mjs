/** Read-only agent tool reporting `.roadmap/` sync state (spec 2026-12-08 §4). */

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  return [
    {
      name: 'roadmap_sync_status',
      description:
        'Report the .roadmap/ project bundle sync status between the local board database and the Git base branch '
        + '(uninitialized, synced, ahead, behind, or diverged). Read-only.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      output,
      presentCall: () => 'Check .roadmap/ sync status',
      async execute(_args, exec) {
        return run(exec, async ({ cwd }) => {
          const projectId = await service.projectForCwd(cwd)
          const info = await service.projectSyncStatus(projectId)
          return [
            `Sync status: ${info.status}`,
            `Local bundle hash: ${info.localHash}`,
            `Git bundle hash: ${info.gitHash ?? 'none (.roadmap/ not initialized)'}`,
            `Base commit: ${info.baseCommit ?? 'none'}`,
            `Last synced at: ${info.syncedAt === null ? 'never' : new Date(info.syncedAt).toISOString()}`,
            `Legacy ROADMAP.md present: ${info.hasLegacyMarkdown ? 'yes' : 'no'}`,
          ].join('\n')
        })
      },
    },
  ]
}
