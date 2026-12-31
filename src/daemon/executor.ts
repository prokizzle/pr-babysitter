// Carries out what was decided, if a second look comes to the same decision.
import type { Action, NewQuestion } from '../core/actions.js'
import { questionFrom } from '../core/questions.js'
import { failureLine, nameOf } from '../core/status.js'
import { afterFailure, attempt, blocked, failuresOf, type Attempt, type Next } from './attempts.js'
import type { RepoContext } from './context.js'
import { actOnForge } from './forge-action.js'
import { giveUp } from './given-up.js'
import { startJob } from './job-action.js'
import { lookAt, type Look } from './look.js'
import { doStep } from './work-steps.js'
import { cleanUp, refresh } from './worktree-actions.js'

const MINUTE = 60_000

// The question and its notice are stored together, so none is asked without a word or announced twice.
const askOwner = (ctx: RepoContext, { facts, history, id }: Look, asked: NewQuestion, { begin, done }: Attempt): Next => {
  const { journal, clock, clone: { repo } } = ctx
  const question = questionFrom(id, asked)
  const patch = { questions: [...history.questions, question] }
  const stop = begin({ question }, {}, patch)
  if (stop !== null) return stop
  journal.transaction(() => {
    done(question.id, patch)
    const { situation, problem } = question
    const data = { id: question.id, situation, problem, title: facts.title, url: facts.url }
    journal.append({ at: clock.now(), repo, pr: facts.number, type: 'question.asked', actionId: id, reason: question.text, data })
  })
  return 'again'
}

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
    case 'ask':
      return Promise.resolve(askOwner(ctx, look, action.question, steps))
    case 'job':
      return startJob(ctx, look, action.job)
    case 'work':
      return doStep(ctx, look, action.step, steps)
    default:
      throw new Error(`Nothing here can carry out an action of the type ${action.type}`)
  }
}

// A step of finished work has its own name: 'push' or 'answer'.
const stepOf = (action: Action): string => (action.type === 'work' ? action.step : nameOf(action))

// Everything that the owner or others would see. A new type of action counts as that until somebody says otherwise.
const isSeenByOthers = (action: Action): boolean => {
  switch (action.type) {
    case 'clean_up':
    case 'job':
      return false
    case 'work':
      return action.step === 'push' || action.step === 'answer'
    default:
      return true
  }
}

// For a repo that is only watched. The pass ends here until the PR changes. The same action is noted only once.
const noteInstead = ({ journal, clock, clone: { repo } }: RepoContext, { decision, facts, id }: Look): Next => {
  const { action, reason } = decision
  const { number: pr, headSha } = facts
  const type = `would.${stepOf(action)}`
  const last = journal.timeline(repo, pr).findLast((e) => e.type.startsWith('would.'))
  if (last?.type !== type || last.actionId !== id)
    journal.append({ at: clock.now(), repo, pr, type, actionId: id, reason, data: { headSha, action } })
  return blocked(`only watched, would now do: ${stepOf(action).replaceAll('_', ' ')}`, null)
}

const USES_WORKTREE: readonly Action['type'][] = ['clean_up', 'refresh', 'job', 'work']

// While something works on the PR, nobody else touches its worktree. Work for a PR that has ended is of no use.
const waitForEnd = (ctx: RepoContext, { facts, history, decision: { action } }: Look): Next | null => {
  if (history.runningJob === null || !USES_WORKTREE.includes(action.type)) return null
  if (facts.state !== 'open') ctx.crew?.cancel(ctx.clone.repo, facts.number)
  return blocked(`waits for the running job ${history.runningJob.kind} to end`, ctx.clock.now() + MINUTE)
}

// 'again': the PR needs another look, because something was done or has changed.
export const execute = async (ctx: RepoContext, first: Look, path: 'fast' | 'full'): Promise<Next> => {
  const look = await lookAt(ctx, first.facts.number, path)
  if (look.id !== first.id || ctx.signal.aborted) return 'again'
  const { action } = look.decision
  const waits = waitForEnd(ctx, look)
  if (waits !== null) return waits
  if (ctx.current().watchOnly && isSeenByOthers(action)) return noteInstead(ctx, look)
  const over = giveUp(ctx, look)
  if (over !== null) return over
  const failures = failuresOf(ctx, look)
  if (failures !== null && failures.retryAt > ctx.clock.now())
    return afterFailure(failureLine(nameOf(action), failures.detail), failures.retryAt)
  return carryOut(ctx, look, failures)
}
