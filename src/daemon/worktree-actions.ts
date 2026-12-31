// The actions that need the PR's worktree: bringing its branch up to date, and cleaning up.
import type { Action } from '../core/actions.js'
import type { PrHistory } from '../core/history.js'
import type { WorkspaceResult } from '../core/ports.js'
import { blocked, type Attempt, type Next } from './attempts.js'
import { reasonOf, type RepoContext } from './context.js'
import type { Look } from './look.js'
import { cannotRemove, leaveTree, makeTree, problemOf, pushTree, tellUpdated, update, workspace } from './worktree.js'
import { whereStopped, type Stop } from './worktree-state.js'

type RefreshStatus = NonNullable<PrHistory['refreshed']>['status']

interface Rebased {
  readonly status: RefreshStatus
  readonly detail: string
  // The new head, if it was pushed.
  readonly pushed?: string
  // Where git stopped at conflicts.
  readonly stop?: Stop | null
}

const push = async (ctx: RepoContext, look: Look, headSha: string): Promise<Rebased> => {
  const { status, detail } = await pushTree(ctx, look, headSha)
  if (status !== 'ok') return { status: 'stopped', detail }
  await leaveTree(ctx, look, headSha)
  return { status, detail, pushed: headSha }
}

const rebase = async (ctx: RepoContext, look: Look): Promise<Rebased> => {
  // Until it is known how the rebase ended, nobody can go on with it after a crash.
  const tree = await makeTree(ctx, look, true)
  if ('why' in tree) return { status: 'stopped', detail: tree.why }
  const { status, headSha, detail } = await workspace(ctx, look, 'rebase')
  if (status === 'ok' && headSha !== null) return push(ctx, look, headSha)
  if (status === 'not_rebased') await leaveTree(ctx, look, look.facts.headSha)
  if (status !== 'conflicts') return { status: status === 'ok' ? 'stopped' : status, detail }
  return { status, detail, stop: await whereStopped(tree.path) }
}

export const refresh = async (ctx: RepoContext, look: Look, { begin, done, failed }: Attempt): Promise<Next> => {
  const { headSha, baseSha, baseBranch } = look.facts
  const stop = begin({ baseSha })
  if (stop !== null) return stop
  let result: Rebased
  try {
    result = await rebase(ctx, look)
  } catch (error) {
    return failed(reasonOf(error))
  }
  const { status, detail, pushed, stop: place = null } = result
  const stopped = place === null ? null : { at: place.at, onto: place.onto, files: place.files }
  const refreshed = { headSha, baseSha, status, detail, retryAt: null, stopped }
  const baseSeen = { branch: baseBranch, isRefreshed: true }
  if (status === 'ok') {
    ctx.journal.transaction(() => {
      done(detail, { refreshed, baseSeen })
      if (pushed !== undefined) tellUpdated(ctx, look.facts.number, pushed)
    })
    // The forge has to see the new head first, and starts the checks again.
    return { ...blocked('was brought up to date, waits for its new checks', null), outcome: 'updated' }
  }
  // It is known how the rebase ended, so what follows can look at its worktree.
  const { workspace: tree } = ctx.journal.history(ctx.clone.repo, look.facts.number)
  const known = { workspace: tree === null ? null : { ...tree, isSpent: false } }
  if (status !== 'stopped') {
    // It counts as failed, so that it can run again at this head and base after its result is gone.
    failed(detail, { refreshed, baseSeen, ...known }, false)
    return 'again'
  }
  const { retryAt } = failed(detail)
  update(ctx, look, { refreshed: { ...refreshed, retryAt }, ...known })
  return 'again'
}

// A refresh that a crash interrupted has nothing left to go on with.
const endLostRefresh = ({ journal, clone: { repo } }: RepoContext, { facts }: Look): void => {
  for (const { actionId, ...e } of journal.unfinished())
    if (actionId !== null && e.repo === repo && e.pr === facts.number && e.type === 'refresh')
      journal.complete(actionId, { ok: false, detail: 'its worktree is gone' })
}

export const cleanUp = async (
  ctx: RepoContext,
  look: Look,
  { discard, why }: Extract<Action, { type: 'clean_up' }>,
  { begin, done, failed }: Attempt,
): Promise<Next> => {
  const { workspace: tree, work } = look.history
  const stop = begin({
    why, path: tree?.path ?? null, treeSha: tree?.headSha ?? null, work: work === null ? null : { id: work.id, state: work.state },
  })
  if (stop !== null) return stop
  let left: WorkspaceResult
  try {
    left = await workspace(ctx, look, discard ? 'discard' : 'leave')
  } catch (error) {
    return failed(reasonOf(error))
  }
  if (left.status !== 'ok') return failed(cannotRemove(ctx, look, left))
  ctx.journal.transaction(() => {
    done(left.detail, { workspace: null, work: null, refreshed: null })
    endLostRefresh(ctx, look)
  })
  ctx.problems.isOver(problemOf(look))
  return 'again'
}
