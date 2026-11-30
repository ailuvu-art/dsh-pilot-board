import { test } from 'node:test'
import assert from 'node:assert/strict'
import { feedbackKickoff, createFeedbackSessions } from '../../src/features/milestone-feedback/sessions.mjs'

const milestone = {
  id: 'M6', title: 'Milestone feedback inbox', description: 'Capture feedback after acceptance.\nKeep tasks untouched.',
  tasks: [
    { id: 'M6.1', title: 'Persist feedback', status: 'done', doneWhen: 'It survives restart.' },
    { id: 'M6.2', title: 'Follow-ups', status: 'in_progress', doneWhen: null },
  ],
}

test('feedbackKickoff recaps the milestone and carries the feedback text and source task', () => {
  const text = feedbackKickoff({ milestone, item: { id: 'fb_1', text: 'Counts drift\nafter reload.', category: 'bug', sourceTaskId: 'M6.1' } })
  assert.match(text, /^\[Roadmap feedback\] Feedback fb_1 on milestone M6: Milestone feedback inbox/)
  assert.match(text, /Feedback \(bug\):\n {2}Counts drift\n {2}after reload\./)
  assert.match(text, /Source task: M6\.1 "Persist feedback" — done\n {2}Done when: It survives restart\./)
  assert.match(text, /Milestone goal:\n {2}Capture feedback after acceptance\.\n {2}Keep tasks untouched\./)
  assert.match(text, /Tasks \(1\/2 done\):\n {2}- M6\.1 Persist feedback — done\n {2}- M6\.2 Follow-ups — in_progress/)
  assert.match(text, /holds no roadmap task/)
})

test('feedbackKickoff without a source task, goal or tasks stays readable', () => {
  const text = feedbackKickoff({ milestone: { id: 'M1', title: 'One', description: '', tasks: [] }, item: { id: 'fb_2', text: 'x', category: null, sourceTaskId: null } })
  assert.match(text, /Feedback:\n {2}x/)
  assert.match(text, /Source task: none/)
  assert.match(text, /Milestone goal:\n {2}—/)
  assert.match(text, /Tasks \(0\/0 done\):\n {2}—/)
  const moved = feedbackKickoff({ milestone, milestones: [milestone, { id: 'M7', tasks: [{ id: 'M7.1', title: 'Moved', status: 'todo' }] }], item: { id: 'fb_5', text: 'y', sourceTaskId: 'M7.1' } })
  assert.match(moved, /Source task: M7\.1 "Moved" — todo/, 'a source task that moved milestones is still found')
  const gone = feedbackKickoff({ milestone, item: { id: 'fb_3', text: 'y', sourceTaskId: 'M6.9' } })
  assert.match(gone, /Source task: M6\.9 \(no longer in the roadmap\)/)
  const long = feedbackKickoff({ milestone, item: { id: 'fb_4', text: 'z'.repeat(10_000) } })
  assert.ok(long.length < 7000, 'the feedback text is bounded')
})

function deps({ item = { id: 'fb_1', milestoneId: 'M6', status: 'pending', text: 't', sourceTaskId: null }, view = { milestones: [milestone], errors: [] }, root = '/repo', record } = {}) {
  const port = { created: [], delivered: [], available: () => true }
  port.create = async (dir) => { port.created.push(dir); return 'sess-1' }
  port.deliver = async (id, message) => { port.delivered.push({ id, message }); return { ok: true } }
  const logs = []
  const feedback = {
    get: async () => item,
    recordSession: record ?? (async (_p, id, { sessionId }) => ({ ...item, sessions: [{ sessionId, at: 1 }] })),
  }
  const opener = createFeedbackSessions({ feedback, readView: async () => view, rootOf: () => root, sessions: port, log: m => logs.push(m) })
  return { opener, port, logs }
}

test('open creates a session in the main tree, sends the kickoff and records the session', async () => {
  const { opener, port } = deps()
  const result = await opener.open('p', 'fb_1')
  assert.deepEqual(port.created, ['/repo'])
  assert.equal(port.delivered[0].id, 'sess-1')
  assert.match(port.delivered[0].message, /Feedback fb_1 on milestone M6/)
  assert.deepEqual(result.kickoff, { ok: true })
  assert.deepEqual(result.feedback.sessions, [{ sessionId: 'sess-1', at: 1 }])
})

test('open refuses before creating anything when it cannot build the prompt', async () => {
  for (const [options, code] of [
    [{ item: { id: 'fb_1', milestoneId: 'M6', status: 'closed' } }, 'feedback-conflict'],
    [{ item: { id: 'fb_1', milestoneId: 'M6', status: 'pending', conversion: { taskId: 'M6.5' } } }, 'feedback-conflict'],
    [{ view: { milestones: [], errors: [{ code: 'roadmap-missing', message: 'gone' }] } }, 'roadmap-missing'],
    [{ view: { milestones: [], errors: [] } }, 'unknown-milestone'],
    [{ root: null }, 'no-working-tree'],
  ]) {
    const { opener, port } = deps(options)
    await assert.rejects(opener.open('p', 'fb_1'), error => error.code === code)
    assert.deepEqual(port.created, [], `${code}: no session`)
  }
})

test('a failed record keeps the session and is logged', async () => {
  const { opener, logs } = deps({ record: async () => { throw new Error('disk full') } })
  const result = await opener.open('p', 'fb_1')
  assert.equal(result.sessionId, 'sess-1')
  assert.equal(result.feedback, null, 'the caller keeps the record it has')
  assert.match(logs[0], /disk full/)
})
