// Has an agent do what was decided. It runs beside the checks of the repo, and its result wakes the PR.
import type { JobRequest } from '../core/actions.js'
import { knownFrom } from '../core/gate-input.js'
import { afterFailure, type Next } from './attempts.js'
import { reasonOf, type RepoContext } from './context.js'
import type { Crew } from './crew.js'
import { patchFor, type JobAsked } from './job-results.js'
import { treeFor } from './job-tree.js'
import type { JobToRun } from './job-types.js'
import type { Look } from './look.js'
import { update } from './worktree.js'

const MINUTE = 60_000
const NO_DIFFS = { diff: [], before: [] } as const

// It did not even begin. Noted like a failed action, so that it is tried again after growing gaps.
const noteFailed = ({ journal, clock, clone: { repo } }: RepoContext, { facts: { number: pr, headSha }, id }: Look, detail: string): void =>
  void journal.append({ at: clock.now(), repo, pr, type: 'job.failed', actionId: id, reason: detail, data: { headSha, delays: true } })

const run = async (ctx: RepoContext, crew: Crew, look: Look, job: Omit<JobToRun, 'store'>, asked: Omit<JobAsked, 'now'>): Promise<void> => {
  const { journal, clock, clone: { repo } } = ctx
  const { number: pr } = look.facts
  let hasBegun = false
  try {
    const outcome = await crew.run({
      ...job,
      store: (ended) => {
        hasBegun = true
        journal.update(repo, pr, patchFor(journal.history(repo, pr), { ...asked, now: clock.now() }, ended))
      },
    })
    if (hasBegun || outcome.is === 'not_ended' || outcome.is === 'cancelled') return
    if (outcome.isWorktreeGone && job.workspace !== null) {
      const { workspace } = journal.history(repo, pr)
      update(ctx, look, { workspace: workspace === null ? null : { ...workspace, isSpent: true } })
    }
    // For the others, `mayStart` says when there is a place again.
    if (outcome.is === 'failed' || (outcome.is === 'waits' && outcome.why === 'log')) noteFailed(ctx, look, outcome.detail)
  } catch (error) {
    if (!hasBegun) noteFailed(ctx, look, reasonOf(error))
    throw error
  }
}

export const startJob = async (ctx: RepoContext, look: Look, request: JobRequest, diffs: Pick<JobToRun, 'diff' | 'before'> = NO_DIFFS): Promise<Next> => {
  const { crew, clone, clone: { repo } } = ctx
  if (crew === null) throw new Error(`There are no agents for the job ${request.kind}`)
  const { facts, history, id, decision: { reason } } = look
  const found = await treeFor(ctx, look, request.kind)
  if ('why' in found) {
    noteFailed(ctx, look, found.why)
    return afterFailure(`has no worktree for an agent, and is tried again: ${found.why}`, ctx.clock.now() + MINUTE)
  }
  const { settings } = ctx.current()
  const asked = { request, facts, begun: found.begun, hasCheckCommand: settings.checkCommand !== null }
  const job = { id, clone, request, reason, facts, known: knownFrom(history, new Set()), settings, workspace: found.tree, ...diffs }
  crew.start({ repo, pr: facts.number, kind: request.kind, isAgent: true }, (signal) => run(ctx, crew, look, { ...job, signal }, asked))
  return 'again'
}
