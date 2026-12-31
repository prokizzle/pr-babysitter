// One pass over one PR: look, decide, act, and look again, until there is nothing more to do now.
import { knownFrom } from '../core/gate-input.js'
import { requestWords } from '../core/people.js'
import { signature } from '../core/skip-gate.js'
import { nameOf, statusLine } from '../core/status.js'
import type { Journal } from '../journal/journal.js'
import type { Next } from './attempts.js'
import type { Clock } from './clock.js'
import type { Ended, RepoContext } from './context.js'
import { execute } from './executor.js'
import { lookAt, type Look } from './look.js'
import { noteLostPush, problemOf } from './worktree.js'

const MINUTE = 60_000
// More than any PR needs. If its state keeps changing, the next check goes on.
const MOST_LOOKS = 25
const JOB_ROW = 4
const LIFE = ['pr.seen', 'pr.merged', 'pr.closed']

type Tell = (type: string, reason: string, data?: unknown) => void

interface Place {
  readonly journal: Journal
  readonly clock: Clock
  readonly repo: string
}

const teller = ({ journal, clock, repo }: Place, pr: number): Tell =>
  (type, reason, data = null) =>
    void journal.append({ at: clock.now(), repo, pr, type, actionId: null, reason, data })

const lifeOf = (journal: Journal, repo: string, pr: number): string | undefined =>
  journal.timeline(repo, pr).findLast((e) => LIFE.includes(e.type))?.type

// Whether the journal has it as open.
export const isNotedOpen = (journal: Journal, repo: string, pr: number): boolean =>
  lifeOf(journal, repo, pr) === 'pr.seen'

// Notes that the PR is open. false: it has merged, and the list of open PRs is behind.
export const noteOpen = (journal: Journal, clock: Clock, repo: string, pr: number): boolean => {
  const life = lifeOf(journal, repo, pr)
  if (life !== 'pr.seen' && life !== 'pr.merged') teller({ journal, clock, repo }, pr)('pr.seen', 'the PR is open')
  return life !== 'pr.merged'
}

// Only what is new: most passes come to the same decision as the one before.
const noteDecision = (ctx: RepoContext, { facts, decision, id }: Look): void => {
  const { action, reason, row } = decision
  const last = ctx.journal.timeline(ctx.clone.repo, facts.number).findLast((e) => e.type === 'pr.decided')
  const data = { row, action: nameOf(action), actionId: id }
  if (last?.reason === reason && JSON.stringify(last.data) === JSON.stringify(data)) return
  const tell = teller({ ...ctx, repo: ctx.clone.repo }, facts.number)
  tell('pr.decided', reason, data)
  if (action.type === 'block') tell('pr.blocked', action.why)
}

const closed = (look: Look): Ended => ({
  outcome: 'skipped', retryAt: null, line: `the PR is ${look.facts.state}`, needsOwner: false, stuck: null,
})

// The end of a PR. Only then is it known how an action ended that a crash interrupted. In one transaction: once the
// end is noted, nobody looks at the PR again.
const noteEnd = (ctx: RepoContext, { facts: { number: pr, state } }: Look): void => {
  const { journal, clone: { repo } } = ctx
  if (!isNotedOpen(journal, repo, pr)) return
  const type = state === 'merged' ? 'pr.merged' : 'pr.closed'
  journal.transaction(() => {
    teller({ ...ctx, repo }, pr)(type, `the PR is ${state}`)
    for (const { actionId, type: name } of journal.unfinished().filter((e) => e.repo === repo && e.pr === pr))
      if (actionId !== null && name !== 'refresh')
        journal.complete(actionId, { ok: name === 'merge' && state === 'merged', detail: `the PR is ${state}` })
  })
  ctx.onEnd(pr)
}

const hasLeftovers = ({ journal, clone: { repo } }: RepoContext, { facts, history }: Look): boolean =>
  history.workspace !== null ||
  history.work !== null ||
  // It can have made a worktree that nobody recorded.
  journal.unfinished().some((e) => e.repo === repo && e.pr === facts.number && e.type === 'refresh')

// Something of an earlier job may still run. Each check of the repo tries again to end it.
const mustLookAgain = (ctx: RepoContext, { decision: { row }, facts }: Look): boolean =>
  row === JOB_ROW && ctx.crew?.taskOn(ctx.clone.repo, facts.number) == null

// A try that runs has no result yet, so it does not show that an agent can be used. A check command is no agent.
const isOnAgent = (ctx: RepoContext, { decision: { row }, facts }: Look): boolean =>
  row === JOB_ROW && ctx.crew?.taskOn(ctx.clone.repo, facts.number)?.isAgent !== false

const isForAgent = ({ decision: { action } }: Look): boolean =>
  action.type === 'job' || (action.type === 'work' && action.step === 'review')

// Work that was given up needs the owner first.
const carryOut = async (ctx: RepoContext, look: Look, path: 'fast' | 'full'): Promise<Next> => {
  const next = await execute(ctx, look, path)
  return next === 'again' ? next : { ...next, wantsAgent: isForAgent(look) && !next.needsOwner }
}

const endOf = (ctx: RepoContext, look: Look): Ended | null => {
  const { decision, facts, history } = look
  const { action, by } = decision
  if (action.type !== 'none' && action.type !== 'block') return null
  return {
    outcome: action.type === 'block' ? 'blocked' : action.outcome,
    retryAt: mustLookAgain(ctx, look) ? ctx.clock.now() + MINUTE : action.retryAt,
    line: `${statusLine(decision, facts)}${requestWords(facts, knownFrom(history, new Set()))}`,
    needsOwner: action.type === 'block' || by === 'owner',
    stuck: action.type === 'block' ? 'blocked' : by === 'person' || by === 'owner' ? 'person' : null,
    waitsForAgent: by === 'agent',
    wantsAgent: isOnAgent(ctx, look),
  }
}

const step = async (ctx: RepoContext, look: Look, path: 'fast' | 'full'): Promise<Next> => {
  noteLostPush(ctx, look)
  if (look.facts.state !== 'open') {
    const isLeft = hasLeftovers(ctx, look)
    // First: once the end is noted and nothing is left, nobody comes back after a crash.
    if (!isLeft) ctx.problems.isOver(problemOf(look))
    noteEnd(ctx, look)
    return isLeft ? execute(ctx, look, path) : closed(look)
  }
  noteDecision(ctx, look)
  return endOf(ctx, look) ?? carryOut(ctx, look, path)
}

const record = (ctx: RepoContext, { facts }: Look, { outcome, retryAt }: Ended): void => {
  if (outcome === null) return
  const { threads, headSha, baseBranch } = facts
  const unresolved = threads.ok ? threads.value.filter((t) => !t.resolved).length : -1
  const last = { signature: signature(facts), headSha, baseBranch, outcome, unresolved, retryAt }
  ctx.journal.update(ctx.clone.repo, facts.number, { last: ctx.isForgotten(facts.number) ? null : last })
}

const unsettled = (ctx: RepoContext): Ended => ({
  outcome: 'updated', retryAt: ctx.clock.now() + MINUTE, line: 'keeps changing, and is looked at again', needsOwner: false, stuck: null,
})

// null: the program stops, and the pass did not end.
export const passOver = async (ctx: RepoContext, pr: number, path: 'fast' | 'full'): Promise<Ended | null> => {
  let next = path
  for (let looks = 1; !ctx.signal.aborted; looks += 1) {
    const look = await lookAt(ctx, pr, next)
    const result = await step(ctx, look, next)
    if (result === 'again' && looks < MOST_LOOKS) {
      next = 'full'
      continue
    }
    const ended = result === 'again' ? unsettled(ctx) : result
    record(ctx, look, ended)
    return ended
  }
  return null
}
