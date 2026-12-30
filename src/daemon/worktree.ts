// The worktree of a PR: the calls of the workflow's script, each after a look at what an agent may have left, and the
// record of it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { PrHistory } from '../core/history.js'
import type { WorkspaceRequest, WorkspaceResult } from '../core/ports.js'
import { checkFolderOf } from '../core/work-output.js'
import { unlockFolder } from '../sandbox/unlock-folder.js'
import { endLostCheck } from './check-command.js'
import { asked, reasonOf, type RepoContext } from './context.js'
import { linksOf } from './git-data.js'
import { trustGit } from './git-watch.js'
import type { Look } from './look.js'
import { logSafe } from './plugin-calls.js'
import { removeIfTampered } from './worktree-guard.js'

// One for each PR, because every try can leave another worktree.
const problemAt = (pr: number): string => `worktree of ${pr}`
export const problemOf = ({ facts }: Look): string => problemAt(facts.number)

// A check command of the PR's work may still run in the worktree after an error or a crash. It could change what git
// reads there after the guard looked, so nobody goes on before it has ended. Only then is its record cleared.
const endCheckOf = async ({ journal, clone: { repo }, problems }: RepoContext, pr: number): Promise<void> => {
  const folder = checkFolderOf(journal.history(repo, pr).work)
  if (folder === null) return
  try {
    await endLostCheck(folder)
  } catch (error) {
    problems.report(problemAt(pr), pr, `A check command may still run: ${reasonOf(error)}`)
    throw error
  }
  const { work } = journal.history(repo, pr)
  if (work !== null) journal.update(repo, pr, { work: { ...work, output: { ...Object(work.output), checkFolder: null } } })
}

// The script runs git in the worktree, so a worktree that was tampered with is deleted first. Its record is left, and
// the script can still clean that up.
const checkTree = async (ctx: RepoContext, { facts: { number: pr } }: Look, op: WorkspaceRequest['op']): Promise<void> => {
  const { journal, clone: { repo }, log } = ctx
  await endCheckOf(ctx, pr)
  const tree = journal.history(repo, pr).workspace
  if (tree === null) return
  const isToGo = op === 'leave' || op === 'discard'
  const wrong = await removeIfTampered(tree)
  if (wrong === null) {
    if (isToGo) return unlockFolder(tree.path)
    trustGit(journal, repo, pr, tree)
    return
  }
  const what = `the worktree was deleted, because it was tampered with: ${wrong}`
  log(logSafe(`${repo}#${pr}: ${what}`))
  if (!isToGo) throw new Error(what)
}

export const workspace = async (ctx: RepoContext, look: Look, op: WorkspaceRequest['op'], expectSha = look.facts.headSha) => {
  await checkTree(ctx, look, op)
  return asked(ctx.forge.workspace({ ...ctx.clone, pr: look.facts.number, folder: ctx.folder, op, expectSha }))
}

export const update = (ctx: RepoContext, { facts }: Look, patch: Partial<PrHistory>): void =>
  ctx.journal.update(ctx.clone.repo, facts.number, patch)

export const cannotRemove = (ctx: RepoContext, look: Look, { path, detail }: WorkspaceResult): string => {
  const reason = `The worktree ${path ?? 'of this PR'} could not be removed: ${detail}`
  ctx.problems.report(problemOf(look), look.facts.number, reason)
  return reason
}

const keepRecord = (ctx: RepoContext, look: Look, path: string, isSpent: boolean): void => {
  const gitFile = readFileSync(join(path, '.git'), 'utf8')
  const { headSha, baseBranch } = look.facts
  update(ctx, look, { workspace: { path, headSha, baseBranch, gitFile, gitLinks: linksOf(path, gitFile), gitState: null, isSpent } })
}

export const leaveTree = async (ctx: RepoContext, look: Look, headSha: string): Promise<void> => {
  const left = await workspace(ctx, look, 'leave', headSha)
  if (left.status !== 'ok') return void cannotRemove(ctx, look, left)
  update(ctx, look, { workspace: null })
  ctx.problems.isOver(problemOf(look))
}

const UPDATED = 'pr.updated'

export const tellUpdated = ({ journal, clock, clone: { repo } }: RepoContext, pr: number, headSha: string): void =>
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

// Known before it happens: afterwards the push must not look like one by somebody else.
export const pushTree = (ctx: RepoContext, look: Look, headSha: string): Promise<WorkspaceResult> => {
  const { ourPushes } = ctx.journal.history(ctx.clone.repo, look.facts.number)
  update(ctx, look, { ourPushes: new Set([...ourPushes, headSha]) })
  return workspace(ctx, look, 'push')
}

// A new worktree of the PR's head. What an earlier try left behind is of no use, and the script would stop at it.
export const makeTree = async (ctx: RepoContext, look: Look, isSpent: boolean): Promise<{ readonly path: string } | { readonly why: string }> => {
  const old = await workspace(ctx, look, 'discard')
  if (old.status !== 'ok') return { why: cannotRemove(ctx, look, old) }
  update(ctx, look, { workspace: null })
  const { status, path, detail } = await workspace(ctx, look, 'start')
  if (status !== 'ok' || path === null) return { why: detail }
  keepRecord(ctx, look, path, isSpent)
  return { path }
}
