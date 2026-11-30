import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveConfig } from '../../src/core/config.mjs'
import { createRoadmapService } from '../../src/core/service.mjs'
import { memoryTable } from '../../src/core/store.mjs'

const agent = { cwd: '/one', sessionId: 'session-a', taskId: 'M1.1' }
const board = { projectId: 'one' }
const text = 'Which design should we use?'
const answer = 'Use the first design.'

function fixture() {
  const backing = memoryTable()
  const control = { unavailable: false, loseEvidence: false, interrupt: false, send: null, delayIntent: false }
  const sent = []
  const durable = new Map()
  const prepared = []
  const table = { ...backing, async put(key, value) {
    if (control.interrupt && value.questions?.some(q => q.reply?.status === 'delivered')) {
      throw new Error('interrupted success write')
    }
    if (control.delayIntent && value.questions?.some(q => q.reply?.status === 'in_progress')) {
      await new Promise(resolve => setImmediate(resolve))
    }
    await backing.put(key, structuredClone(value))
  } }
  const git = {
    async resolveProject(cwd) { return { projectId: cwd.slice(1), commonDir: `${cwd}/.git`, repoName: cwd.slice(1), toplevel: cwd } },
    async currentBranch() { return 'task' },
    async readBaseFile() { return { commit: 'abc', text: '# Roadmap: Demo\n\n## M1: First\n\n### M1.1: Design\n' } },
  }
  const questionDelivery = {
    async prepare(sessionId) {
      prepared.push(sessionId)
      if (control.unavailable) return { ok: false, code: 'session-unavailable' }
      return { ok: true, async send(message) {
        sent.push({ sessionId, ...message })
        const result = await control.send?.(message)
        if (result !== undefined) return result
        if (!control.loseEvidence) durable.set(message.messageId, sessionId)
      } }
    },
    async hasMessage(sessionId, id) { return durable.get(id) === sessionId },
  }
  const restart = () => createRoadmapService({ table, config: resolveConfig({}), git, questionDelivery, now: () => 123 })
  const service = restart()
  async function ask() {
    await service.claim(agent)
    return service.askQuestion(agent, { text })
  }
  return { service, ask, restart, control, sent, prepared, durable }
}

test('attributes questions to the trusted claimant and scopes exchanges to their project', async () => {
  const { service, restart } = fixture()
  await service.claim(agent)
  await assert.rejects(async () => service.askQuestion({ ...agent, sessionId: 'session-b' }, { text }), { code: 'not-claim-holder' })
  const q = await service.askQuestion({ ...agent, taskId: 'forged' }, { text, taskId: 'forged', sessionId: 'session-b' })
  assert.deepEqual(q, { id: q.id, taskId: 'M1.1', sessionId: 'session-a', text, at: 123, reply: null })
  assert.ok(q.id)
  await service.projectForCwd('/two')
  await service.note({ ...agent, text: 'Working' })
  await service.setProjectSettings('one', { baseBranch: 'trunk' })
  const next = restart()
  assert.deepEqual(await next.listQuestions(board), [q])
  assert.deepEqual(await next.listQuestions({ projectId: 'two' }), [])
  await assert.rejects(async () => next.replyQuestion({ projectId: 'two' }, { questionId: q.id, text: answer }), { code: 'unknown-question' })
})

test('parallel identical replies enqueue once and conflicting text cannot overwrite', async () => {
  const { service, ask, restart, control, sent } = fixture()
  const q = await ask()
  let intent
  control.send = () => { [intent] = service.listQuestions(board) }
  const input = { questionId: q.id, text: answer, sessionId: 'session-b' }
  const [first, second] = await Promise.all([service.replyQuestion(board, input), service.replyQuestion(board, input)])
  assert.deepEqual(first, second)
  assert.equal(first.reply.status, 'delivered')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sessionId, 'session-a')
  assert.equal(sent[0].messageId, first.reply.messageId)
  assert.deepEqual(intent?.reply, { text: answer, messageId: first.reply.messageId, status: 'in_progress', reason: null })
  assert.ok(sent[0].text.includes(text) && sent[0].text.includes(answer))
  const next = restart()
  await assert.rejects(() => next.replyQuestion(board, { ...input, text: 'Change it' }), { code: 'reply-conflict' })
  assert.deepEqual(await next.replyQuestion(board, input), first)
  assert.deepEqual(await next.retryQuestion(board, input), first)
  assert.equal(sent.length, 1)
})

test('overlapping service instances sharing a table enqueue an identical reply only once', async () => {
  const { service, ask, restart, sent, control } = fixture()
  const q = await ask()
  const next = restart()
  control.delayIntent = true
  const input = { questionId: q.id, text: answer }
  const [first, second] = await Promise.all([service.replyQuestion(board, input), next.replyQuestion(board, input)])
  assert.equal(sent.length, 1)
  assert.deepEqual(first, second)
})

test('known pre-send failures retry using the original session and stable message ID', async () => {
  const { service, ask, restart, control, sent, prepared } = fixture()
  const q = await ask()
  const input = { questionId: q.id, text: answer }
  control.unavailable = true
  const failed = await service.replyQuestion(board, input)
  assert.equal(failed.reply.status, 'failed')
  assert.ok(failed.reply.reason)
  assert.deepEqual(await service.replyQuestion(board, input), failed)
  assert.equal(prepared.length, 1)
  assert.equal(sent.length, 0)
  await service.release({ ...board, taskId: 'M1.1' })
  await service.claim({ ...agent, sessionId: 'session-b' })
  control.unavailable = false
  const next = restart()
  const [done, again] = await Promise.all([next.retryQuestion(board, input), next.retryQuestion(board, input)])
  assert.equal(done.reply.status, 'delivered')
  assert.deepEqual(again, done)
  assert.equal(done.reply.messageId, failed.reply.messageId)
  assert.deepEqual(sent.map(m => m.sessionId), ['session-a'])
})

test('a stale check observed in progress cannot enqueue after a delivery refusal', async () => {
  const { service, ask, control, prepared, durable } = fixture()
  const q = await ask()
  const sending = Promise.withResolvers()
  const refuse = Promise.withResolvers()
  control.send = async () => {
    sending.resolve()
    await refuse.promise
    return { notEnqueued: true }
  }
  const input = { questionId: q.id, text: answer }
  const reply = service.replyQuestion(board, input)
  await sending.promise
  assert.equal(service.listQuestions(board)[0].reply.status, 'in_progress')
  const checked = Promise.resolve().then(() => service.reconcileQuestion(board, input))
  control.send = null
  refuse.resolve()
  const failed = await reply
  assert.equal(failed.reply.status, 'failed')
  assert.deepEqual(await checked, failed)
  assert.equal(prepared.length, 1)
  assert.equal(durable.size, 0)
})

test('unproven acceptance is uncertain and check only reconciles', async () => {
  const { service, ask, restart, control, sent, durable } = fixture()
  const q = await ask()
  const input = { questionId: q.id, text: answer }
  control.loseEvidence = true
  const uncertain = await service.replyQuestion(board, input)
  assert.equal(uncertain.reply.status, 'uncertain')
  const next = restart()
  assert.deepEqual(await next.reconcileQuestion(board, input), uncertain)
  assert.deepEqual(await next.replyQuestion(board, input), uncertain)
  assert.equal(sent.length, 1)
  durable.set(uncertain.reply.messageId, 'session-a')
  const done = await next.reconcileQuestion(board, input)
  assert.equal(done.reply.status, 'delivered')
  assert.equal(sent.length, 1)
})

test('a send exception is ambiguous and its internal details are not persisted', async () => {
  const { service, ask, restart, control, sent } = fixture()
  const q = await ask()
  const input = { questionId: q.id, text: answer }
  control.send = () => { throw new Error('secret transport error') }
  const result = await service.replyQuestion(board, input)
  assert.equal(result.reply.status, 'uncertain')
  assert.ok(result.reply.reason)
  assert.ok(!JSON.stringify(result).includes('secret'))
  assert.deepEqual(await restart().retryQuestion(board, input), result)
  assert.equal(sent.length, 1)
})

test('restart reconciles an interrupted success write without resending', async () => {
  const { service, ask, restart, control, sent } = fixture()
  const q = await ask()
  const input = { questionId: q.id, text: answer }
  control.interrupt = true
  await assert.rejects(() => service.replyQuestion(board, input), /interrupted success write/)
  control.interrupt = false
  const next = restart()
  const [before] = await next.listQuestions(board)
  assert.equal(before.reply.status, 'in_progress')
  const done = await next.reconcileQuestion(board, input)
  assert.equal(done.reply.status, 'delivered')
  assert.equal(done.reply.messageId, before.reply.messageId)
  assert.equal(sent.length, 1)
})

test('a final refusal before enqueue is failed and can retry with the same ID', async () => {
  const { service, ask, control, durable } = fixture()
  const question = await ask()
  control.send = () => ({ notEnqueued: true })
  const input = { questionId: question.id, text: answer }
  const failed = await service.replyQuestion(board, input)
  assert.equal(failed.reply.status, 'failed')
  assert.equal(durable.size, 0)
  control.send = null
  const delivered = await service.retryQuestion(board, input)
  assert.equal(delivered.reply.status, 'delivered')
  assert.equal(delivered.reply.messageId, failed.reply.messageId)
  assert.deepEqual(await service.retryQuestion(board, input), delivered)
  assert.equal(durable.size, 1)
})
