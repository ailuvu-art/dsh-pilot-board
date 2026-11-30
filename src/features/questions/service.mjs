/**
 * Questions feature service (M2.1, M2.2): an agent asks the human about its
 * claim, the board replies, the reply is delivered and acknowledged. Questions
 * live on the project record; writes run on the kernel's project write slot.
 *
 * @typedef {import('../../core/service.mjs').ProjectRecord} ProjectRecord
 * @typedef {import('../../core/service.mjs').BoardCaller} BoardCaller
 * @typedef {import('./model.mjs').Question} Question
 */

import { fail, RoadmapError } from '../../core/errors.mjs'
import { isPlainString } from '../../core/service.mjs'
import { withQuestion } from '../../core/store.mjs'
import { acknowledgeReply, checkReply, newQuestion, updateReply } from './model.mjs'

/**
 * Methods the questions feature adds to the RoadmapService.
 * @param {import('../../core/service.mjs').Kernel} kernel
 * @param {{ questionDelivery?: import('./model.mjs').QuestionDelivery }} deps
 */
export function extendService(kernel, { questionDelivery }) {
  const { table, requireRecord, serialize, readRoadmap, viewOf, ownTaskOf, projectForCwd, now } = kernel

  /** @param {ProjectRecord} record @param {Question} question */
  async function saveQuestion(record, question) {
    await table.put(record.projectId, withQuestion(record, question))
    return question
  }

  const answering = new Set()
  let closed = false

  /** @param {BoardCaller} op @param {string} questionId
   * @param {{ reconcile: true } | { retry: true } | { retry: false, text: unknown }} request */
  async function answerQuestion(op, questionId, request) {
    if (closed) throw new RoadmapError('unavailable', 'The roadmap host is closing.', 503)
    const pending = serialize(op.projectId, async () => {
      const record = requireRecord(op.projectId)
      const question = record.questions?.find(item => item.id === questionId)
      if (!question) throw new RoadmapError('unknown-question', 'Question not found in this project.', 404)
      const persist = next => saveQuestion(record, next)
      return structuredClone(await ('reconcile' in request
        ? checkReply(question, persist, questionDelivery)
        : updateReply(question, request, persist, questionDelivery)))
    })
    answering.add(pending)
    try {
      return await pending
    } finally {
      answering.delete(pending)
    }
  }

  return {
    async askQuestion(op, { text }) {
      const sessionId = op?.sessionId
      if (!isPlainString(sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
      const projectId = await projectForCwd(op.cwd)
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        const view = viewOf(record, await readRoadmap(record))
        const taskId = ownTaskOf(view, sessionId)
        if (taskId === null) throw fail('not-claim-holder', 'An active task claim is required to ask a question.')
        return structuredClone(await saveQuestion(record, newQuestion(taskId, sessionId, text, now())))
      })
    },

    async acknowledgeQuestion(op, { taskId, questionId, text }) {
      const sessionId = op?.sessionId
      if (!isPlainString(sessionId)) throw fail('invalid-transition', 'the tool call has no session id')
      const projectId = await projectForCwd(op.cwd)
      // A follow-up may start the agent before its delivered status is saved.
      // Queue behind delivery and read the latest question only inside the lock.
      return serialize(projectId, async () => {
        const record = requireRecord(projectId)
        const question = record.questions?.find(item => item.id === questionId)
        if (!question) throw new RoadmapError('unknown-question', 'Question not found in this project.', 404)
        if (question.sessionId !== sessionId) throw fail('not-claim-holder', 'Only the originating session can acknowledge this reply.')
        if (question.taskId !== taskId) throw new RoadmapError('question-task-mismatch', 'The question does not belong to this task.', 409)
        const view = viewOf(record, await readRoadmap(record))
        if (ownTaskOf(view, sessionId) !== taskId) throw fail('not-claim-holder', 'The originating session must still hold the task claim.')
        const next = acknowledgeReply(question, text, now)
        if (next !== question) await saveQuestion(record, next)
        return structuredClone(next)
      })
    },

    listQuestions({ projectId }) {
      return structuredClone(requireRecord(projectId).questions ?? [])
    },

    replyQuestion(op, { questionId, text }) {
      return answerQuestion(op, questionId, { retry: false, text })
    },

    retryQuestion(op, { questionId }) {
      return answerQuestion(op, questionId, { retry: true })
    },

    reconcileQuestion(op, { questionId }) {
      return answerQuestion(op, questionId, { reconcile: true })
    },

    /** Refuse new answers, then wait for the ones in flight. */
    async close() {
      closed = true
      await Promise.allSettled(answering)
    },
  }
}
