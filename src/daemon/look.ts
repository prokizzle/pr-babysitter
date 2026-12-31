// One look at a PR: its facts, what is remembered about it, and what the core decides from both.
import { actionId, causeOf } from '../core/actions.js'
import { decide } from '../core/decide.js'
import type { PrFacts } from '../core/facts.js'
import { knownFrom, toGateInput } from '../core/gate-input.js'
import type { PrHistory } from '../core/history.js'
import { openChanges } from '../core/people.js'
import { settle } from '../core/settle.js'
import { asked, type RepoContext } from './context.js'
import { endLostDisarm, endLostJob, endLostWork, lostArming } from './lost-ends.js'

export interface Look {
  readonly facts: PrFacts
  readonly history: PrHistory
  readonly decision: ReturnType<typeof decide>
  readonly id: string
}

// Rows up to this one can still ask for a rebase of a PR that is new to the program.
const REBASE_ROW = 13
const NO_AGENTS = { allowed: false, retryAt: null } as const

const mergedPrs = async (ctx: RepoContext, { readings }: PrHistory): Promise<ReadonlySet<number>> => {
  const prs = [...new Set(readings.flatMap((r) => (r.waitsForPr === null ? [] : [r.waitsForPr])))]
  return new Set(prs.length === 0 ? [] : await asked(ctx.forge.merged({ ...ctx.clone, prs })))
}

const remember = (ctx: RepoContext, pr: number, patch: Partial<PrHistory>): PrHistory => {
  if (Object.keys(patch).length > 0) ctx.journal.update(ctx.clone.repo, pr, patch)
  return ctx.journal.history(ctx.clone.repo, pr)
}

const newsIn = (ctx: RepoContext, before: PrHistory, facts: PrFacts): Partial<PrHistory> => {
  const isNewHead = before.headSeen?.sha !== facts.headSha
  return {
    ...(isNewHead ? { headSeen: { sha: facts.headSha, at: ctx.clock.now() } } : {}),
    ...(before.baseSeen?.branch === facts.baseBranch ? {} : { baseSeen: { branch: facts.baseBranch, isRefreshed: false } }),
    ...lostArming(before, facts, ctx.profile.viewer),
    ...endLostDisarm(ctx, before, facts),
    ...endLostWork(ctx, before, facts),
    ...endLostJob(ctx, before, facts),
  }
}

// Requests that start no work are for the owner to see. Each version of one is noted once.
const noteRequests = ({ journal, clock, clone: { repo } }: RepoContext, facts: PrFacts, history: PrHistory): void => {
  if (!facts.comments.ok) return
  for (const { id, version, author, body } of openChanges(facts, knownFrom(history, new Set())).listOnly) {
    const actionId = `request-${id}-${version}`
    if (journal.timeline(repo, facts.number).some((e) => e.actionId === actionId)) continue
    const reason = `${author.login} asked for a change, but may not start work: "${body.replace(/\s+/g, ' ').trim()}"`
    journal.append({ at: clock.now(), repo, pr: facts.number, type: 'request.noted', actionId, reason, data: { commentId: id } })
  }
}

// In one transaction, so that no disarm ends without being remembered.
const noteNews = (ctx: RepoContext, facts: PrFacts): PrHistory =>
  ctx.journal.transaction(() => {
    const { repo } = ctx.clone
    const before = ctx.journal.history(repo, facts.number)
    const { patch, notes } = settle(before, facts, ctx.current().settings)
    for (const note of notes)
      ctx.journal.append({ at: ctx.clock.now(), repo, pr: facts.number, actionId: null, ...note })
    const history = remember(ctx, facts.number, { ...newsIn(ctx, before, facts), ...patch })
    noteRequests(ctx, facts, history)
    return history
  })

export const lookAt = async (ctx: RepoContext, pr: number, path: 'fast' | 'full'): Promise<Look> => {
  const { repo } = ctx.clone
  const facts = await asked(ctx.forge.facts({ ...ctx.clone, pr }))
  const stored = noteNews(ctx, facts)
  const task = ctx.crew?.taskOn(repo, pr) ?? null
  // A job begins in the journal only when its agent does, and a check command is no job there.
  const seen = task === null ? stored : { ...stored, runningJob: stored.runningJob ?? { kind: task.kind, jobId: '' } }
  const view = { profile: ctx.profile, mergedPrs: await mergedPrs(ctx, seen) }
  const { settings, paused, watchOnly } = ctx.current()
  const input = toGateInput(facts, seen, settings, view, ctx.clock.now())
  const decision = decide({ ...input, history: seen, paused, watchOnly, path, jobs: ctx.crew?.mayStart(repo, pr, settings) ?? NO_AGENTS })
  const isPastRebase = !seen.seenBefore && decision.row > REBASE_ROW
  const history = isPastRebase ? { ...remember(ctx, pr, { seenBefore: true }), runningJob: seen.runningJob } : seen
  const { action } = decision
  return { facts, history, decision, id: actionId(repo, pr, action, facts.headSha, causeOf(action, facts, history)) }
}
