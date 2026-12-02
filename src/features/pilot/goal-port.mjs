import { fail } from './errors.mjs'

export function createGoalPort(ctx) {
  async function withAgent(sessionId, run, required = false) {
    try {
      const goals = ctx.get('goals')
      const controller = ctx.get('sessionController')
      const resolved = goals && typeof controller?.resolveAgent === 'function'
        ? await controller.resolveAgent(sessionId)
        : null
      if (resolved && !('error' in resolved)) return await run(goals, resolved.agent ?? resolved)
    } catch (error) {
      const code = typeof error?.code === 'string' ? `${error.code}: ` : ''
      throw fail('pilot-goal-unavailable', `${code}${error?.message ?? error}`)
    }
    if (required) throw fail('pilot-goal-unavailable', `Cannot access the goal service for session ${sessionId}.`)
    return null
  }

  function mutate(sessionId, goalId, method, skip = () => false) {
    return withAgent(sessionId, async (goals, agent) => {
      const view = await goals.get(agent)
      if (!view || (goalId != null && goalId !== view.id)) return null
      if (skip(view)) return view
      return goals[method](agent, { id: view.id, revision: view.revision })
    })
  }

  return {
    available: () => Boolean(ctx.get('goals')) && typeof ctx.get('sessionController')?.resolveAgent === 'function',
    get: sessionId => withAgent(sessionId, async (goals, agent) => (await goals.get(agent)) ?? null),
    create: (sessionId, { objective, maxGoalRounds }) => withAgent(sessionId, (goals, agent) => goals.create(agent, { objective, maxGoalRounds }), true),
    pause: (sessionId, goalId) => mutate(sessionId, goalId, 'pause', view => ['paused', 'blocked', 'complete'].includes(view.phase)),
    resume: (sessionId, goalId) => mutate(sessionId, goalId, 'resume', view => view.phase === 'active' && view.activation === 'armed'),
    complete: (sessionId, goalId) => mutate(sessionId, goalId, 'complete', view => view.phase === 'complete'),
    async clear(sessionId, goalId) { await mutate(sessionId, goalId, 'clear') },
  }
}
