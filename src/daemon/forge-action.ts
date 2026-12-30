// Carries out one action on the forge, and says what has to be remembered about it.
import { knownFrom } from '../core/gate-input.js'
import type { PrHistory } from '../core/history.js'
import { resolutionKey } from '../core/people.js'
import type { ActResult, ForgeAction } from '../core/ports.js'
import type { Attempt, Next } from './attempts.js'
import { asked, reasonOf, type RepoContext } from './context.js'
import type { Look } from './look.js'

// If the program stops before the answer, auto-merge can be on without anybody knowing its time.
const atStart = (action: ForgeAction): Partial<PrHistory> => (action.type === 'merge' ? { armingUnfinished: true } : {})

const whenDone = (action: ForgeAction, { facts, history, id }: Look): Partial<PrHistory> => {
  switch (action.type) {
    case 'merge':
      return { queuedHead: action.sha }
    case 'disarm':
      return { lastDisarmId: id, queuedHead: null }
    case 'resolve': {
      const thread = facts.threads.ok ? facts.threads.value.find((t) => t.id === action.threadId) : undefined
      if (thread === undefined) return {}
      const key = resolutionKey(thread, facts, knownFrom(history, new Set()))
      return { resolvedOnce: new Set([...history.resolvedOnce, key]) }
    }
    default:
      return {}
  }
}

// Auto-merge can be on although the merge is not done.
const whenAnswered = (action: ForgeAction, { armedAt }: ActResult, h: PrHistory): Partial<PrHistory> => {
  if (action.type !== 'merge') return {}
  return {
    armingUnfinished: false,
    ...(armedAt === null ? {} : { ourArmings: new Set([...h.ourArmings, armedAt]) }),
  }
}

export const actOnForge = async (
  ctx: RepoContext,
  look: Look,
  action: ForgeAction,
  { begin, done, failed }: Attempt,
): Promise<Next> => {
  const result = whenDone(action, look)
  const stop = begin({ action }, atStart(action), result)
  if (stop !== null) return stop
  let answer: ActResult
  try {
    answer = await asked(ctx.forge.act({ ...ctx.clone, pr: look.facts.number, actionId: look.id, action }))
  } catch (error) {
    // Nobody knows whether it happened. The plugin looks before it does anything twice.
    return failed(reasonOf(error))
  }
  const known = whenAnswered(action, answer, look.history)
  if (!answer.done) return failed(answer.detail, known)
  done(answer.detail, { ...known, ...result })
  return 'again'
}
