// Carries out what was decided, if a second look comes to the same decision.
import { failureLine, nameOf } from '../core/status.js'
import { attempt, blocked, failuresOf, type Next } from './attempts.js'
import type { RepoContext } from './context.js'
import { actOnForge } from './forge-action.js'
import { lookAt, type Look } from './look.js'
import { cleanUp, refresh } from './worktree-actions.js'

const carryOut = (ctx: RepoContext, look: Look, failures: ReturnType<typeof failuresOf>): Promise<Next> => {
  const { action } = look.decision
  const steps = attempt(ctx, look, failures)
  switch (action.type) {
    case 'forge':
      return actOnForge(ctx, look, action.action, steps)
    case 'refresh':
      return refresh(ctx, look, steps)
    case 'clean_up':
      return cleanUp(ctx, look, action, steps)
    // Stage B: agents and questions each get their place here.
    case 'job':
    case 'work':
    case 'ask':
    default:
      throw new Error(`Nothing here can carry out an action of the type ${action.type}`)
  }
}

// 'again': the PR needs another look, because something was done or has changed.
export const execute = async (ctx: RepoContext, first: Look, path: 'fast' | 'full'): Promise<Next> => {
  const look = await lookAt(ctx, first.facts.number, path)
  if (look.id !== first.id || ctx.signal.aborted) return 'again'
  const name = nameOf(look.decision.action)
  // Task 11 journals what it would have done.
  if (ctx.current().watchOnly && look.decision.action.type !== 'clean_up')
    return blocked(`only watched, would now do: ${name.replaceAll('_', ' ')}`, null)
  const failures = failuresOf(ctx, look)
  if (failures !== null && failures.retryAt > ctx.clock.now())
    return blocked(failureLine(name, failures.detail), failures.retryAt)
  return carryOut(ctx, look, failures)
}
