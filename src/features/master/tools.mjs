/** master_* tools: read now; propose and supervise tools are added in M10.3 / M10.4. */
const read = (name, description, method, label) => ({ name, description, method, label })
const READS = [
  read('master_board_status', 'Master only. Milestones with progress, tasks with status and claimant, questions waiting for the human, blocked tasks and dropped milestones, from the live board.', 'masterStatusText', 'Read board status'),
  read('master_activity', 'Master only. Agents working on claimed tasks and their sub-agents: session id, name, model, working or idle.', 'masterActivityText', 'Read agent activity'),
  read('master_list_agents', 'Master only. Project agents in .agent/agents with purpose, mapped model and readiness; invalid files with their error.', 'masterAgentsText', 'List project agents'),
]

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, output }) {
  return READS.map(({ name, description, method, label }) => ({
    name, description, output,
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    presentCall: () => label,
    async execute(_args, exec) {
      return run(exec, caller => service[method](caller), true)
    },
  }))
}
