// What a crash or an error left without an end, and what the facts of a PR now say about it.
import type { PrFacts } from '../core/facts.js'
import type { PrHistory } from '../core/history.js'
import { outputOf } from '../core/work-output.js'
import type { RepoContext } from './context.js'

// A merge whose answer got lost can have turned auto-merge on. If it is on in the owner's name now, that was it.
export const lostArming = (h: PrHistory, f: PrFacts, viewer: string): Partial<PrHistory> => {
  if (!h.armingUnfinished || !f.armed) return {}
  if (f.autoMerge === null) return { armingUnfinished: false, queuedHead: f.headSha }
  if (f.autoMerge.by.login !== viewer) return {}
  return { armingUnfinished: false, ourArmings: new Set([...h.ourArmings, f.autoMerge.at]) }
}

// A disarm whose answer got lost can have happened. If the PR is not armed now, it is over, and the next merge is a
// new one. While the PR is still armed, the same disarm runs again.
export const endLostDisarm = ({ journal, clone: { repo } }: RepoContext, before: PrHistory, f: PrFacts): Partial<PrHistory> => {
  if (f.state !== 'open' || f.armed || f.autoMerge !== null) return {}
  for (const { actionId, ...e } of journal.unfinished())
    if (actionId !== null && e.repo === repo && e.pr === f.number && e.type === 'disarm')
      journal.complete(actionId, { ok: true, detail: 'the PR is no longer armed', data: { headSha: f.headSha } })
  const last = journal.timeline(repo, f.number).findLast((e) => e.type === 'disarm.done' || e.type === 'disarm.failed')
  if (last === undefined || last.actionId === before.lastDisarmId) return {}
  return { lastDisarmId: last.actionId, queuedHead: null }
}

// The PR is at the commit that a push without an end was for. So it was pushed, and its comments still get answers.
export const endLostWork = ({ journal, clone: { repo } }: RepoContext, { work, ourPushes }: PrHistory, f: PrFacts): Partial<PrHistory> => {
  if (work?.state !== 'reviewed' || outputOf(work)?.head !== f.headSha || !ourPushes.has(f.headSha)) return {}
  for (const { actionId, ...e } of journal.unfinished())
    if (actionId !== null && e.repo === repo && e.pr === f.number && e.type === 'work')
      journal.complete(actionId, { ok: true, detail: 'the PR is at the commit that was pushed', data: { headSha: f.headSha } })
  return { work: { ...work, state: 'pushed' } }
}

// The history names a job that the journal has no open entry for, so nothing can end it.
export const endLostJob = ({ journal, crew, clone: { repo } }: RepoContext, { runningJob }: PrHistory, f: PrFacts): Partial<PrHistory> => {
  if (runningJob === null || crew?.taskOn(repo, f.number) != null) return {}
  return journal.unfinished().some((e) => e.actionId === runningJob.jobId) ? {} : { runningJob: null }
}
