/** `roadmap_delegate`: start a mapped project agent as a subagent of the task's main agent (docs/features/delegate.md). */

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  if (typeof service?.delegate !== 'function') return []
  return [
    {
      name: 'roadmap_delegate',
      description:
        'Delegate one part of your claimed task to a project agent. The agent runs as your subagent in the task worktree, '
        + 'on the model a human mapped to it on the board, and its result comes back to you. '
        + 'Pick the agent from the roster in roadmap_status and write a self-contained assignment. '
        + 'You keep the claim: coordinate, gate code review and QA, and call roadmap_submit yourself.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['agent', 'assignment'],
        properties: {
          agent: { type: 'string', description: 'Project agent name from the roster, such as "reviewer".' },
          assignment: { type: 'string', description: 'What this agent must do and return; it sees nothing else of your conversation. At most 8 KB.' },
        },
      },
      output,
      presentCall: (args) => `Delegate to ${String(args?.agent ?? '')}`,
      async execute(args, exec) {
        return run(exec, async ({ sessionId, cwd }) => {
          const result = await service.delegate({
            sessionId,
            cwd,
            parent: exec?.agent,
            name: args?.agent,
            assignment: args?.assignment,
            signal: exec?.signal,
          })
          let warning = result.warning ?? null
          try {
            await service.note({ sessionId, cwd, taskId: result.taskId, text: result.note })
          } catch {
            warning ??= 'Warning: the delegation note could not be added to the task timeline.'
          }
          return warning === null ? result.text : `${result.text}\n${warning}`
        })
      },
    },
  ]
}
