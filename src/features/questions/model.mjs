/** Durable question exchanges. The caller must hold the project write lock for mutations. */
import { randomUUID } from 'node:crypto'
import { RoadmapError } from '../../core/errors.mjs'

export const REPLY_STATES = /** @type {const} */ (['in_progress', 'failed', 'uncertain', 'delivered'])

/**
 * @typedef {{ text: string, messageId: string, status: typeof REPLY_STATES[number], reason: string|null }} Reply
 * @typedef {{ id: string, taskId: string, sessionId: string, text: string, at: number, reply: Reply|null, acknowledgment?: { text: string, at: number } }} Question
 * @typedef {{ messageId: string, text: string }} Message
 * @typedef {{ notEnqueued: true } | void} SendOutcome Only explicit refusal proves no native send was attempted.
 * @typedef {{ ok: true, send(message: Message): SendOutcome|Promise<SendOutcome> } | { ok: false, code?: string }} Prepared
 * @typedef {{ prepare(sessionId: string): Prepared|Promise<Prepared>,
 *             hasMessage(sessionId: string, messageId: string): boolean|Promise<boolean> }} QuestionDelivery
 */

/** @param {unknown} text */
export function requireQuestionText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new RoadmapError('invalid-text', 'Text must not be blank.')
  return text
}

/** @returns {Question} */
export function newQuestion(taskId, sessionId, text, at) {
  return { id: randomUUID(), taskId, sessionId, text: requireQuestionText(text), at, reply: null }
}

/** @param {Question} question @param {unknown} input @param {() => number} now */
export function acknowledgeReply(question, input, now) {
  if (question.reply?.status !== 'delivered') {
    throw new RoadmapError('reply-not-delivered', 'Only a delivered reply can be acknowledged.', 409)
  }
  const text = requireQuestionText(input)
  if (question.acknowledgment) {
    if (question.acknowledgment.text !== text) {
      throw new RoadmapError('acknowledgment-conflict', 'This reply already has a different acknowledgment.', 409)
    }
    return question
  }
  return { ...question, acknowledgment: { text, at: now() } }
}

const UNCERTAIN = 'Delivery could not be verified in the destination session log.'

/**
 * @param {Question} question
 * @param {(question: Question) => Promise<Question>} persist
 * @param {Pick<QuestionDelivery, 'hasMessage'>} [evidence]
 */
export async function checkReply(question, persist, evidence) {
  const reply = question.reply
  if (reply?.status !== 'in_progress' && reply?.status !== 'uncertain') return question
  let confirmed = false
  try {
    confirmed = (await evidence?.hasMessage(question.sessionId, reply.messageId)) === true
  } catch {
    // Backend errors are not evidence of absence.
  }
  if (!confirmed && reply.status === 'uncertain') return question
  return persist({ ...question, reply: { ...reply, status: confirmed ? 'delivered' : 'uncertain', reason: confirmed ? null : UNCERTAIN } })
}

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

  if (previous?.status === 'in_progress' || (previous?.status === 'uncertain' && request.retry)) return checkReply(question, persist, port)
  if (previous && !(request.retry && previous.status === 'failed')) return question

  const intent = await save('in_progress')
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
    const message = `[Roadmap reply on ${question.taskId}]\nQuestion ID: ${question.id}\nQuestion: ${question.text}\nReply: ${text}\n`
      + 'Use roadmap_acknowledge with the taskId, questionId, and a short text explaining how you will use the reply.'
    outcome = await prepared.send({ messageId, text: message })
  } catch {
    // A throw may have followed enqueue; only explicit refusal can be retried.
  }
  if (outcome?.notEnqueued === true) return save('failed', 'The destination session is unavailable for delivery.')
  return checkReply(intent, persist, port)
}
