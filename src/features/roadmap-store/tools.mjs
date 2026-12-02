/** Agent tool of the roadmap-store feature: a bounded, read-only Markdown preview of the active roadmap (M12.2; §8.2). */

/** One milestone section of canonical Markdown: its `## <id>:` heading up to the next `## ` heading. */
export function milestoneSection(markdown, milestoneId) {
  const lines = markdown.split('\n')
  // Headings inside a fenced block are content, not structure.
  /** @type {string|null} */
  let fence = null
  const structural = lines.map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence !== null) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && marker[2].trim() === '') fence = null
      return false
    }
    if (marker) {
      fence = marker[1]
      return false
    }
    return true
  })
  const heading = new RegExp(`^## ${milestoneId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
  const start = lines.findIndex((line, index) => structural[index] && heading.test(line))
  if (start < 0) return null
  let end = lines.findIndex((line, index) => index > start && structural[index] && /^## /.test(line))
  if (end < 0) end = lines.length
  return `${lines.slice(start, end).join('\n').trimEnd()}\n`
}

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  return [
    {
      name: 'roadmap_export_markdown',
      description:
        'Show the active roadmap of this project as Markdown: the stored database roadmap when the project reads from the database, '
        + 'otherwise ROADMAP.md on the base branch. Read-only, and a bounded preview: long roadmaps are truncated, so pass milestone_id for one milestone.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          milestone_id: { type: 'string', description: 'Optional milestone id such as "M1" to show one milestone only.' },
        },
      },
      output,
      presentCall: (args) => `Export roadmap${typeof args?.milestone_id === 'string' && args.milestone_id ? ` ${args.milestone_id}` : ''}`,
      async execute(args, exec) {
        return run(exec, async ({ cwd }) => {
          const projectId = await service.projectForCwd(cwd)
          const { markdown, version } = await service.roadmapExport(projectId)
          const header = version === null ? 'Source: git (base branch file).' : `Source: database, version ${version}.`
          const milestoneId = typeof args?.milestone_id === 'string' ? args.milestone_id.trim() : ''
          if (milestoneId === '') return `${header}\n\n${markdown}`
          const section = milestoneSection(markdown, milestoneId)
          return section === null ? `Error unknown-milestone: no milestone ${milestoneId} in the roadmap.` : `${header}\n\n${section}`
        })
      },
    },
  ]
}
