/** Agent tools of the questions feature: ask the human, acknowledge a reply (M2.1, M2.2). */

import { RoadmapError } from '../../core/errors.mjs'

/**
 * @param {import('../../core/tool-kit.mjs').ToolKit} kit
 * @returns {import('../../core/tool-kit.mjs').ToolDefinition[]}
 */
export function tools({ service, run, requireString, output }) {
  return [
    {
      name: 'roadmap_ask',
      description: 'Record a question for the human about this session’s active roadmap claim. A reply is sent back to this session as a follow-up message.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: { type: 'string', description: 'The question for the human.' } },
      },
      output,
      presentCall: () => 'Ask about the active roadmap claim',
      async execute(args, exec) {
        return run(exec, async (caller) => {
          if (exec.agent.session.header?.origin === 'subagent') {
            throw new RoadmapError('unsupported-session', 'Roadmap questions cannot receive durable replies in subagent sessions. Ask from an ordinary session with an active claim.')
          }
          const question = await service.askQuestion(caller, { text: args?.text })
          return `Question ${question.id} recorded on ${question.taskId}. A reply will arrive as a follow-up message.`
        }, true)
      },
    },
    {
      name: 'roadmap_acknowledge',
      description: 'Acknowledge a delivered roadmap reply from the session that asked the question and still holds the task claim.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId', 'questionId', 'text'],
        properties: {
          taskId: { type: 'string', description: 'Task ID from the reply.' },
          questionId: { type: 'string', description: 'Question ID from the reply.' },
          text: { type: 'string', description: 'A short acknowledgment of how you will use the reply.' },
        },
      },
      output,
      presentCall: args => `Acknowledge roadmap reply on ${String(args?.taskId ?? '')}`,
      async execute(args, exec) {
        return run(exec, async caller => {
          const question = await service.acknowledgeQuestion(caller, {
            taskId: requireString(args?.taskId, 'taskId'),
            questionId: requireString(args?.questionId, 'questionId'),
            text: args?.text,
          })
          return `Acknowledged reply to question ${question.id} on ${question.taskId}.`
        }, true)
      },
    },
  ]
}
