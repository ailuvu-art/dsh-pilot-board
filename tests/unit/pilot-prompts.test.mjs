import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blindQaPrompt, gateResumeMessage, pilotGoalObjective, pilotKickoffMessage, pilotPhaseInstructions } from '../../src/features/pilot/prompts.mjs'

test('phase instructions name skills only when enabled', () => {
  const allSkills = ['brainstorming', 'writing-plans', 'subagent-driven-development', 'test-driven-development', 'requesting-code-review', 'receiving-code-review', 'verification-before-completion']
  for (const [phase, names] of Object.entries({
    spec: ['brainstorming', 'verification-before-completion'],
    planning: ['writing-plans', 'verification-before-completion'],
    implementing: ['subagent-driven-development', 'test-driven-development', 'verification-before-completion'],
    local_review: ['requesting-code-review', 'receiving-code-review', 'verification-before-completion'],
    qa: ['verification-before-completion'],
  })) {
    const withSkills = pilotPhaseInstructions({ phase }, {}, { superpowers: true })
    const withoutSkills = pilotPhaseInstructions({ phase }, {}, { superpowers: false })
    assert.ok(withoutSkills.length > 20)
    for (const name of names) {
      assert.ok(withSkills.includes(name))
    }
    for (const name of allSkills) {
      assert.ok(!withoutSkills.includes(name))
    }
  }
})

test('blind QA gets criteria and run details but no pilot reasoning', () => {
  const prompt = blindQaPrompt({ pilot: { branch: 'pilot/branch', draftSpec: 'PRIVATE SPEC', revisions: [{ plan: 'PRIVATE PLAN' }], decisions: ['PRIVATE DECISION'] }, milestone: { title: 'Milestone' }, openTasks: [{ id: 'M1.1', title: 'First task', doneWhen: 'Visible result' }], headCommit: 'abcdef', verifyCommand: 'npm test' })
  for (const value of ['M1.1', 'First task', 'Visible result', 'abcdef', 'npm test', 'pilot/branch']) assert.ok(prompt.includes(value))
  assert.doesNotMatch(prompt, /PRIVATE/)
})

test('kickoff, goal objective, and gate resume messages include milestone and next-step guidance', () => {
  const milestone = { id: 'M14', title: 'Milestone pilot', goal: 'Deliver milestone pilot' }
  const objective = pilotGoalObjective(milestone)
  assert.match(objective, /M14/)
  assert.match(objective, /pilot_status/)
  const kickoff = pilotKickoffMessage({
    pilot: { phase: 'spec', superpowers: false },
    milestone,
    openTasks: [{ id: 'M14.1', title: 'Hooks', doneWhen: 'Hooks pass' }],
    agentsText: 'Roster: reviewer',
    superpowers: false,
  })
  for (const part of ['M14', 'Deliver milestone pilot', 'M14.1', 'Hooks pass', 'Roster: reviewer', 'pilot_submit_spec']) {
    assert.ok(kickoff.includes(part))
  }
  const resume = gateResumeMessage('plan', { decision: 'changes', text: 'Split step 2' })
  assert.match(resume, /plan \(changes\)/)
  assert.match(resume, /Split step 2/)
  assert.match(resume, /pilot_status/)
})
