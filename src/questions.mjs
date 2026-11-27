/** Durable question exchanges. The caller must hold the project write lock for mutations. */
import { randomUUID } from 'node:crypto'
import { RoadmapError } from './errors.mjs'

export const REPLY_STATES = /** @type {const} */ (['in_progress', 'failed', 'uncertain', 'delivered'])

/**
 * @typedef {{ text: string, messageId: string, status: typeof REPLY_STATES[number], reason: string|null }} Reply
 * @typedef {{ id: string, taskId: string, sessionId: string, text: string, at: number, reply: Reply|null }} Question
 * @typedef {{ messageId: string, text: string }} Message
 * @typedef {{ notEnqueued: true } | void} SendOutcome Only explicit refusal proves no native send was attempted.
 * @typedef {{ ok: true, send(message: Message): SendOutcome|Promise<SendOutcome> } | { ok: false, code?: string }} Prepared
 * @typedef {{ prepare(sessionId: string): Prepared|Promise<Prepared>,
 *             hasMessage(sessionId: string, messageId: string): boolean|Promise<boolean> }} QuestionDelivery
 */

/** @param {unknown} text */
export function requireQuestionText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new RoadmapError('invalid-text', 'Question and reply text must not be blank.')
  return text
}

/** @returns {Question} */
export function newQuestion(taskId, sessionId, text, at) {
  return { id: randomUUID(), taskId, sessionId, text: requireQuestionText(text), at, reply: null }
}

const UNCERTAIN = 'Delivery could not be verified in the destination session log.'

/**
 * @param {Question} question
 * @param {{ retry: true } | { retry: false, text: unknown }} request
 * @param {(question: Question) => Promise<Question>} persist
 * @param {QuestionDelivery} [port]
 */
export async function updateReply(question, request, persist, port) {
  const previous = question.reply
  const text = request.retry ? previous?.text : requireQuestionText(request.text)
  if (text === undefined) throw new RoadmapError('no-reply', 'This question does not have a reply to retry.', 409)
  if (previous && text !== previous.text) throw new RoadmapError('reply-conflict', 'This question already has a different reply.', 409)
  const messageId = previous?.messageId ?? randomUUID()
  const save = (status, reason = null) => persist({ ...question, reply: { text, messageId, status, reason } })

  async function reconcile() {
    let confirmed = false
    try {
      confirmed = (await port?.hasMessage(question.sessionId, messageId)) === true
    } catch {
      // Backend errors are not evidence of absence.
    }
    if (confirmed) return save('delivered')
    return previous?.status === 'uncertain' ? question : save('uncertain', UNCERTAIN)
  }

  if (previous?.status === 'in_progress' || (previous?.status === 'uncertain' && request.retry)) return reconcile()
  if (previous && !(request.retry && previous.status === 'failed')) return question

  await save('in_progress')
  let prepared
  try {
    // Preparation must not enqueue; only the returned sender may do so.
    prepared = await port?.prepare(question.sessionId)
  } catch {
    return save('failed', 'The destination session could not be prepared for delivery.')
  }
  if (prepared?.ok !== true || typeof prepared.send !== 'function') {
    return save('failed', 'The destination session is unavailable for delivery.')
  }

  let outcome
  try {
    outcome = await prepared.send({ messageId, text: `[Roadmap reply on ${question.taskId}]\nQuestion: ${question.text}\nReply: ${text}` })
  } catch {
    // A throw may have followed enqueue; only explicit refusal can be retried.
  }
  if (outcome?.notEnqueued === true) return save('failed', 'The destination session is unavailable for delivery.')
  return reconcile()
}
