// The actions that need the PR's worktree: bringing its branch up to date, and cleaning up.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Action } from '../core/actions.js'
import type { PrHistory } from '../core/history.js'
import type { WorkspaceRequest, WorkspaceResult } from '../core/ports.js'
import { unlockFolder } from '../sandbox/unlock-folder.js'
import { blocked, type Attempt, type Next } from './attempts.js'
import { asked, reasonOf, type RepoContext } from './context.js'
import type { Look } from './look.js'
import { logSafe } from './plugin-calls.js'
import { removeIfTampered } from './worktree-guard.js'

type RefreshStatus = NonNullable<PrHistory['refreshed']>['status']

interface Rebased {
  readonly status: RefreshStatus
  readonly detail: string
  // The new head, if it was pushed.
  readonly pushed?: string
}

// The script runs git in the worktree, so a worktree that was tampered with is deleted first. Its record is left, and
// the script can still clean that up.
const checkTree = async (ctx: RepoContext, { facts: { number: pr } }: Look, op: WorkspaceRequest['op']): Promise<void> => {
  const { journal, clone: { repo }, log } = ctx
  const tree = journal.history(repo, pr).workspace
  if (tree === null) return
  const isToGo = op === 'leave' || op === 'discard'
  const wrong = await removeIfTampered(tree.path, tree.gitFile)
  if (wrong === null) return isToGo ? unlockFolder(tree.path) : undefined
  const what = `the worktree was deleted, because it was tampered with: ${wrong}`
  log(logSafe(`${repo}#${pr}: ${what}`))
  if (!isToGo) throw new Error(what)
}

const workspace = async (ctx: RepoContext, look: Look, op: WorkspaceRequest['op'], expectSha = look.facts.headSha) => {
  await checkTree(ctx, look, op)
  return asked(ctx.forge.workspace({ ...ctx.clone, pr: look.facts.number, folder: ctx.folder, op, expectSha }))
}

const update = (ctx: RepoContext, { facts }: Look, patch: Partial<PrHistory>): void =>
  ctx.journal.update(ctx.clone.repo, facts.number, patch)

// One for each PR, because every try can leave another worktree.
const problemOf = ({ facts }: Look): string => `worktree of ${facts.number}`

const cannotRemove = (ctx: RepoContext, look: Look, { path, detail }: WorkspaceResult): string => {
  const reason = `The worktree ${path ?? 'of this PR'} could not be removed: ${detail}`
  ctx.problems.report(problemOf(look), look.facts.number, reason)
  return reason
}

const keepRecord = (ctx: RepoContext, look: Look, path: string): void =>
  update(ctx, look, {
    workspace: {
      path,
      headSha: look.facts.headSha,
      baseBranch: look.facts.baseBranch,
      gitFile: readFileSync(join(path, '.git'), 'utf8'),
    },
  })

const leaveTree = async (ctx: RepoContext, look: Look, headSha: string): Promise<void> => {
  const left = await workspace(ctx, look, 'leave', headSha)
  if (left.status !== 'ok') return void cannotRemove(ctx, look, left)
  update(ctx, look, { workspace: null })
  ctx.problems.isOver(problemOf(look))
}

const UPDATED = 'pr.updated'

const tellUpdated = ({ journal, clock, clone: { repo } }: RepoContext, pr: number, headSha: string): void =>
  void journal.append({
    at: clock.now(), repo, pr, type: UPDATED, actionId: null, reason: 'the program pushed a new head', data: { headSha },
  })

const updated = z.object({ headSha: z.string() })

// For a push whose end nobody noted, because of a crash or an error right after it.
export const noteLostPush = (ctx: RepoContext, { facts: { number: pr, headSha }, history }: Look): void => {
  if (!history.ourPushes.has(headSha)) return
  const isTold = ctx.journal
    .timeline(ctx.clone.repo, pr)
    .some((e) => e.type === UPDATED && updated.safeParse(e.data).data?.headSha === headSha)
  if (!isTold) tellUpdated(ctx, pr, headSha)
}

const push = async (ctx: RepoContext, look: Look, headSha: string): Promise<Rebased> => {
  // Known before it happens: afterwards the push must not look like one by somebody else.
  const { ourPushes } = ctx.journal.history(ctx.clone.repo, look.facts.number)
  update(ctx, look, { ourPushes: new Set([...ourPushes, headSha]) })
  const { status, detail } = await workspace(ctx, look, 'push')
  if (status !== 'ok') return { status: 'stopped', detail }
  await leaveTree(ctx, look, headSha)
  return { status, detail, pushed: headSha }
}

const rebase = async (ctx: RepoContext, look: Look): Promise<Rebased> => {
  // No work is under way here, so what an earlier try left behind is of no use, and the script would stop at it.
  const old = await workspace(ctx, look, 'discard')
  if (old.status !== 'ok') return { status: 'stopped', detail: cannotRemove(ctx, look, old) }
  update(ctx, look, { workspace: null })
  const started = await workspace(ctx, look, 'start')
  if (started.status !== 'ok' || started.path === null) return { status: 'stopped', detail: started.detail }
  keepRecord(ctx, look, started.path)
  const { status, headSha, detail } = await workspace(ctx, look, 'rebase')
  if (status === 'ok' && headSha !== null) return push(ctx, look, headSha)
  if (status === 'not_rebased') await leaveTree(ctx, look, look.facts.headSha)
  return { status: status === 'ok' ? 'stopped' : status, detail }
}

export const refresh = async (ctx: RepoContext, look: Look, { begin, done, failed }: Attempt): Promise<Next> => {
  const { headSha, baseSha } = look.facts
  const stop = begin({ baseSha })
  if (stop !== null) return stop
  let result: Rebased
  try {
    result = await rebase(ctx, look)
  } catch (error) {
    return failed(reasonOf(error))
  }
  const { status, detail, pushed } = result
  const refreshed = { headSha, baseSha, status, detail, retryAt: null }
  if (status === 'ok') {
    ctx.journal.transaction(() => {
      done(detail, { refreshed })
      if (pushed !== undefined) tellUpdated(ctx, look.facts.number, pushed)
    })
    // The forge has to see the new head first, and starts the checks again.
    return { ...blocked('was brought up to date, waits for its new checks', null), outcome: 'updated' }
  }
  if (status !== 'stopped') {
    // It counts as failed, so that it can run again at this head and base after its result is gone.
    failed(detail, { refreshed }, false)
    return 'again'
  }
  const { retryAt } = failed(detail)
  update(ctx, look, { refreshed: { ...refreshed, retryAt } })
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
