// One look at a PR: its facts, what is remembered about it, and what the core decides from both.
import { actionId, causeOf } from '../core/actions.js'
import { decide } from '../core/decide.js'
import type { PrFacts } from '../core/facts.js'
import { toGateInput } from '../core/gate-input.js'
import type { PrHistory } from '../core/history.js'
import { settle } from '../core/settle.js'
import { asked, type RepoContext } from './context.js'

export interface Look {
  readonly facts: PrFacts
  readonly history: PrHistory
  readonly decision: ReturnType<typeof decide>
  readonly id: string
}

// Rows up to this one can still ask for a rebase of a PR that is new to the program.
const REBASE_ROW = 13
// Stage B brings the first one.
const NO_AGENTS = { allowed: false, retryAt: null } as const

const mergedPrs = async (ctx: RepoContext, { readings }: PrHistory): Promise<ReadonlySet<number>> => {
  const prs = [...new Set(readings.flatMap((r) => (r.waitsForPr === null ? [] : [r.waitsForPr])))]
  return new Set(prs.length === 0 ? [] : await asked(ctx.forge.merged({ ...ctx.clone, prs })))
}

// A merge whose answer got lost can have turned auto-merge on. If it is on in the owner's name now, that was it.
const lostArming = (h: PrHistory, f: PrFacts, viewer: string): Partial<PrHistory> => {
  if (!h.armingUnfinished || !f.armed) return {}
  if (f.autoMerge === null) return { armingUnfinished: false, queuedHead: f.headSha }
  if (f.autoMerge.by.login !== viewer) return {}
  return { armingUnfinished: false, ourArmings: new Set([...h.ourArmings, f.autoMerge.at]) }
}

// A disarm whose answer got lost can have happened. If the PR is not armed now, it is over, and the next merge is a
// new one. While the PR is still armed, the same disarm runs again.
const endLostDisarm = ({ journal, clone: { repo } }: RepoContext, before: PrHistory, f: PrFacts): Partial<PrHistory> => {
  if (f.state !== 'open' || f.armed || f.autoMerge !== null) return {}
  for (const { actionId, ...e } of journal.unfinished())
    if (actionId !== null && e.repo === repo && e.pr === f.number && e.type === 'disarm')
      journal.complete(actionId, { ok: true, detail: 'the PR is no longer armed', data: { headSha: f.headSha } })
  const last = journal.timeline(repo, f.number).findLast((e) => e.type === 'disarm.done' || e.type === 'disarm.failed')
  if (last === undefined || last.actionId === before.lastDisarmId) return {}
  return { lastDisarmId: last.actionId, queuedHead: null }
}

const remember = (ctx: RepoContext, pr: number, patch: Partial<PrHistory>): PrHistory => {
  if (Object.keys(patch).length > 0) ctx.journal.update(ctx.clone.repo, pr, patch)
  return ctx.journal.history(ctx.clone.repo, pr)
}

const newsIn = (ctx: RepoContext, before: PrHistory, facts: PrFacts): Partial<PrHistory> => {
  const isNewHead = before.headSeen?.sha !== facts.headSha
  return {
    ...(isNewHead ? { headSeen: { sha: facts.headSha, at: ctx.clock.now() } } : {}),
    ...lostArming(before, facts, ctx.profile.viewer),
    ...endLostDisarm(ctx, before, facts),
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
    return remember(ctx, facts.number, { ...newsIn(ctx, before, facts), ...patch })
  })

export const lookAt = async (ctx: RepoContext, pr: number, path: 'fast' | 'full'): Promise<Look> => {
  const { repo } = ctx.clone
  const facts = await asked(ctx.forge.facts({ ...ctx.clone, pr }))
  const seen = noteNews(ctx, facts)
  const view = { profile: ctx.profile, openHeads: ctx.openHeads, mergedPrs: await mergedPrs(ctx, seen) }
  const { settings, paused, watchOnly } = ctx.current()
  const input = toGateInput(facts, seen, settings, view, ctx.clock.now())
  const decision = decide({ ...input, history: seen, paused, watchOnly, path, jobs: NO_AGENTS })
  const isPastRebase = !seen.seenBefore && decision.row > REBASE_ROW
  const history = isPastRebase ? remember(ctx, pr, { seenBefore: true }) : seen
  const { action } = decision
  return { facts, history, decision, id: actionId(repo, pr, action, facts.headSha, causeOf(action, facts, history)) }
}
