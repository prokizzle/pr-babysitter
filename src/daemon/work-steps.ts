// The steps between the answer of an agent and the answers to its comments: check, review, push, reply.
import type { Action } from '../core/actions.js'
import { canonical, sha256 } from '../core/hash.js'
import type { PrHistory, Work } from '../core/history.js'
import { structureKey } from '../core/kept.js'
import type { ForgeAction } from '../core/ports.js'
import { attemptsAt } from '../core/problem.js'
import { decidesACheck } from '../core/second-look.js'
import { outputOf, type WorkOutput } from '../core/work-output.js'
import { afterFailure, attempt, blocked, type Attempt, type Next } from './attempts.js'
import { reasonOf, type RepoContext } from './context.js'
import { actOnForge } from './forge-action.js'
import { pathsOf } from './diff.js'
import { startJob } from './job-action.js'
import { reviewKey } from './job-results.js'
import { reviewAnswer } from './job-schemas.js'
import type { Look } from './look.js'
import { ownDiff } from './work-diff.js'
import { mayStillRun, verify } from './work-verify.js'
import { leaveTree, problemOf, pushTree, tellUpdated, update } from './worktree.js'
import { guardWorktree } from './worktree-guard.js'
import { headOf } from './worktree-state.js'

type Step = Extract<Action, { type: 'work' }>['step']

const ID_LENGTH = 32

interface Finished {
  readonly work: Work
  readonly output: WorkOutput
}

const fresh = ({ journal, clone: { repo } }: RepoContext, { facts }: Look): PrHistory => journal.history(repo, facts.number)

// Work that is not as it should be is of no use, and row 6 cleans up after it.
const dropWork = (ctx: RepoContext, look: Look, work: Work): Next => {
  update(ctx, look, { work: { ...work, state: 'dropped' } })
  return 'again'
}

const checkIt = async (ctx: RepoContext, look: Look, { done, failed }: Attempt, signal: AbortSignal): Promise<void> => {
  const { facts } = look
  try {
    const verified = await verify(ctx, facts, fresh(ctx, look), signal)
    // Without an entry, the step is done again if the program goes on with this work.
    if (verified === null) return
    // Without a delay: the worktree goes at once, and the next try is new work.
    if (verified.isTampered) failed(verified.detail, verified.patch, false)
    else done(verified.detail, verified.patch)
    ctx.problems.isOver(problemOf(look))
  } catch (error) {
    const reason = reasonOf(error)
    if (mayStillRun(error)) ctx.problems.report(problemOf(look), facts.number, `A check command may still run: ${reason}`)
    failed(reason)
  }
}

const startVerify = (ctx: RepoContext, look: Look, { work }: Finished, steps: Attempt): Next => {
  const { crew, clone: { repo } } = ctx
  if (crew === null) throw new Error('There are no agents, so no work can be checked')
  const stop = steps.begin({ work: work.id })
  if (stop !== null) return stop
  crew.start({ repo, pr: look.facts.number, kind: work.job, isAgent: false }, (signal) => checkIt(ctx, look, steps, signal))
  return 'again'
}

const review = async (ctx: RepoContext, look: Look, { work, output }: Finished): Promise<Next> => {
  const { history, facts } = look
  const answer = reviewAnswer.safeParse(history.results.get(reviewKey(work))?.output)
  if (answer.success) {
    const { weakensChecks, where, reason } = answer.data
    const found = weakensChecks ? (where.length > 0 ? where : [reason]) : []
    const weakened = [...new Set([...output.weakened, ...found])]
    update(ctx, look, { work: { ...work, state: 'reviewed', needsAnswer: work.needsAnswer || weakensChecks, output: { ...output, weakened } } })
    return 'again'
  }
  const { workspace: tree } = history
  if (tree === null) return dropWork(ctx, look, work)
  await guardWorktree(tree, [])
  const { own, before } = await ownDiff(tree.path, facts.headSha, output, history)
  const { problem } = work
  const request = { kind: 'review_change', problem, tier: 'mid', vendor: 'other', attempt: attemptsAt(history, problem), input: { facts: output.facts } } as const
  return startJob(ctx, look, request, { diff: own, before: before.filter((b) => pathsOf(b).some(decidesACheck)) })
}

const push = async (ctx: RepoContext, look: Look, { work, output }: Finished, { begin, done, failed }: Attempt): Promise<Next> => {
  const { workspace: tree } = look.history
  const { head } = output
  if (tree === null || head === null) return dropWork(ctx, look, work)
  const stop = begin({ work: work.id, head })
  if (stop !== null) return stop
  try {
    await guardWorktree(tree, [])
    if ((await headOf(tree.path)) !== head) throw new Error('the worktree is not at the commit that was checked')
    const { status, detail } = await pushTree(ctx, look, head)
    if (status !== 'ok') return failed(detail)
    ctx.journal.transaction(() => {
      done(detail, { work: { ...work, state: 'pushed' } })
      tellUpdated(ctx, look.facts.number, head)
    })
    await leaveTree(ctx, look, head)
    return 'again'
  } catch (error) {
    return failed(reasonOf(error))
  }
}

interface Post {
  readonly action: ForgeAction
  readonly reason: string
  // What it is about, next to the work.
  readonly about: string
}

const replies = ({ facts: { comments } }: Look, { output }: Finished): readonly Post[] =>
  output.items.flatMap(({ commentId, result, reply }) => {
    const asked = output.comments.find((c) => c.id === commentId)
    const now = comments.ok ? comments.value.find((c) => c.id === commentId) : undefined
    // It is gone, or says something else now, which is a new request.
    if (asked === undefined || now?.version !== asked.version) return []
    const text = result === 'fixed' && output.head !== null ? `Fixed in ${output.head.slice(0, 7)}. ${reply}` : reply
    return [{ action: { type: 'reply', commentId, text, resolve: false }, reason: `answers ${now.author.login}`, about: commentId }]
  })

const scopeNote = ({ output: { refactored, head } }: Finished): readonly Post[] =>
  refactored === null || head === null ? [] : [{
    action: { type: 'note_scope', text: `This PR also changes the structure of the code, because no small change could solve a problem in it. ${refactored}` },
    reason: 'the PR has a refactor that it was not about', about: 'scope',
  }]

// Each has an ID of its own, which stays the same after a crash, so that nothing is posted twice.
const postAll = async (ctx: RepoContext, look: Look, { work }: Finished, posts: readonly Post[]): Promise<Exclude<Next, 'again'> | null> => {
  const { journal, clone: { repo } } = ctx
  const { number: pr } = look.facts
  for (const { action, reason, about } of posts) {
    const id = `${action.type}-${sha256(canonical([repo, pr, work.id, about])).slice(0, ID_LENGTH)}`
    if (journal.timeline(repo, pr).some((e) => e.actionId === id && e.type === `${action.type}.done`)) continue
    const one: Look = { ...look, id, history: fresh(ctx, look), decision: { ...look.decision, action: { type: 'forge', action }, reason } }
    const ended = await actOnForge(ctx, one, action, attempt(ctx, one, null))
    if (ended !== 'again') return ended
  }
  return null
}

const answer = async (ctx: RepoContext, look: Look, finished: Finished, { begin, done, failed }: Attempt): Promise<Next> => {
  const { work, output } = finished
  if (!look.facts.comments.ok) return afterFailure('its comments could not be read, and are answered later', ctx.clock.now() + 60_000)
  const stop = begin({ work: work.id })
  if (stop !== null) return stop
  const ended = await postAll(ctx, look, finished, [...replies(look, finished), ...scopeNote(finished)])
  if (ended !== null) return failed(ended.line)
  const { handled, results } = fresh(ctx, look)
  const answered = output.comments.filter((c) => output.items.some((i) => i.commentId === c.id)).map((c) => [c.id, c.version] as const)
  const isRefactored = output.refactored !== null
  done('everything is answered', {
    work: null, handled: new Map([...handled, ...answered]),
    results: isRefactored ? new Map([...results].filter(([key]) => key !== structureKey(work.problem))) : results,
  })
  // The forge has to see the new head first, and starts the checks again.
  return output.head === null ? 'again' : { ...blocked('its change was pushed, waits for its new checks', null), outcome: 'updated' }
}

export const doStep = async (ctx: RepoContext, look: Look, step: Step, steps: Attempt): Promise<Next> => {
  const { work } = look.history
  const output = outputOf(work)
  if (work === null) throw new Error(`There is no work for the step ${step}`)
  if (output === null) return dropWork(ctx, look, work)
  switch (step) {
    case 'verify':
      return startVerify(ctx, look, { work, output }, steps)
    case 'review':
      return review(ctx, look, { work, output })
    case 'push':
      return push(ctx, look, { work, output }, steps)
    case 'answer':
      return answer(ctx, look, { work, output }, steps)
  }
}
