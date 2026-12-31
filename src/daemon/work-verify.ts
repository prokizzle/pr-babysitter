// Turns what an agent left in its worktree into commits, and finds out whether they can be pushed: nothing secret in
// them, the check command passes, and no check became easier to pass.
import type { PrFacts } from '../core/facts.js'
import type { PrHistory, Work } from '../core/history.js'
import { withAttempts } from '../core/hard-calls.js'
import { attemptsAt, conflictProblem } from '../core/problem.js'
import { earlierKey, secretKey, withKept } from '../core/kept.js'
import { needsSecondLook } from '../core/second-look.js'
import { findWeakening } from '../core/weakening.js'
import { outputOf, type WorkOutput } from '../core/work-output.js'
import { JobNotEnded } from '../sandbox/end-job.js'
import { redact } from '../shared/redact.js'
import { endLostCheck, runCheck, type CheckResult } from './check-command.js'
import { commitWork, WorkRejected } from './commit.js'
import type { RepoContext } from './context.js'
import { pathsOf } from './diff.js'
import { git } from './git.js'
import type { Tree } from './git-data.js'
import { trustGit, watchGit } from './git-watch.js'
import { brokeTest, inWords } from './job-results.js'
import { outgoingProblems } from './outgoing.js'
import { ownDiff, type OwnDiff } from './work-diff.js'
import { secretsToPublish } from './work-secrets.js'
import { weakenedIn } from './work-weakened.js'
import { guardWorktree, WorktreeTampered } from './worktree-guard.js'
import { cleanTo, headOf, whereStopped } from './worktree-state.js'

// It also runs the tests of the repo.
const CHECK_LIMIT_MS = 60 * 60_000

type Patch = Partial<PrHistory>

// null: it was cancelled. `isTampered`: something else than the program changed the worktree, so the check itself failed.
export type Verified = { readonly detail: string; readonly patch: Patch; readonly isTampered?: true } | null

interface Bench {
  readonly ctx: RepoContext
  readonly facts: PrFacts
  readonly work: Work
  readonly output: WorkOutput
  readonly path: string
  readonly tree: Tree
  readonly signal: AbortSignal
}

const historyOf = ({ ctx: { journal, clone: { repo } }, facts }: Bench): PrHistory => journal.history(repo, facts.number)
const keep = ({ ctx: { journal, clone: { repo } }, facts }: Bench, work: Work): void => journal.update(repo, facts.number, { work })
// The program has git change something from here on.
const trusted = (b: Bench): Bench => ({ ...b, tree: trustGit(b.ctx.journal, b.ctx.clone.repo, b.facts.number, b.tree) })
const guard = ({ tree }: Bench): Promise<void> => guardWorktree(tree, [])
const withOutput = (b: Bench, patch: Partial<WorkOutput>): Bench => {
  const output = { ...b.output, ...patch }
  return { ...b, output, work: { ...b.work, output } }
}

// The problem of the work can be that of an earlier conflict in the same rebase.
const problemsOf = ({ work, output }: Bench, h: PrHistory): readonly string[] =>
  output.how !== null && h.refreshed?.stopped != null ? [work.problem, conflictProblem(h.refreshed.stopped.at)] : [work.problem]

const drop = (b: Bench, why: string, results?: PrHistory['results']): NonNullable<Verified> => {
  const h = historyOf(b)
  const kept = problemsOf(b, h).reduce((all, p) => withKept({ results: all }, earlierKey(p), why), h.results)
  return { detail: why, patch: { work: { ...b.work, state: 'dropped' }, results: results ?? kept } }
}

// Nothing of such a worktree can be trusted or pushed. Without its work, row 6 throws it away, and the next try gets a
// new one. `command`: the check command that did it. null: nobody knows who did.
const tampered = (b: Bench, { message }: WorktreeTampered, command: string | null): NonNullable<Verified> => {
  const why = command === null ? message : `the check command changed the git data of the worktree (${redact(command)}): ${message}`
  const { detail, patch } = drop(b, why)
  const { problem, job } = b.work
  const h = historyOf(b)
  // The attempt of a change was counted when its agent ended. A refactor alone counts as none, and would run for ever.
  const attempts = job === 'refactor' ? { attempts: withAttempts(h, problem, attemptsAt(h, problem) + 1) } : {}
  return { detail, patch: { ...patch, ...attempts }, isTampered: true }
}

// Also of a rebase that is not finished: what it has made so far is published with the rest.
const secretsIn = async (b: Bench): Promise<NonNullable<Verified> | null> => {
  const h = historyOf(b)
  const problems = [
    ...outgoingProblems({ texts: b.output.commits.map((c) => c.message), addedLines: [] }),
    ...(await secretsToPublish(b.path, b.facts.headSha, b.output.onto)),
  ]
  if (problems.length === 0) return null
  const places = inWords(problems)
  const results = problemsOf(b, h).reduce((all, problem) =>
    withKept({ results: all }, secretKey({ kind: 'change', problem, input: null }, b.facts.headSha), places), h.results)
  return drop(b, `the change holds a secret: ${places}`, results)
}

type Committed = { readonly bench: Bench } | { readonly end: NonNullable<Verified> }

// The rebase went on to the next commit, and that has conflicts too. It gets a job of its own in the same worktree.
const nextConflict = async (b: Bench): Promise<Committed> => {
  const stop = await whereStopped(b.path)
  const { refreshed } = historyOf(b)
  if (stop === null || refreshed === null) throw new Error('git stopped, but not at conflicts')
  const secret = await secretsIn(b)
  if (secret !== null) return { end: secret }
  const { at, onto, files } = stop
  const detail = `the next commit has conflicts in ${files.join(', ')}`
  return { end: { detail, patch: { work: null, refreshed: { ...refreshed, stopped: { at, onto, files } } } } }
}

const goOn = async (b: Bench): Promise<Committed> => {
  const stop = await whereStopped(b.path)
  // The program ended right after an earlier try had gone on.
  if (stop !== null && stop.at !== historyOf(b).refreshed?.stopped?.at) return nextConflict(b)
  if (stop === null) return { bench: b }
  const { status } = await commitWork(b.tree, b.output.commits)
  return status === 'conflicts' ? nextConflict(b) : { bench: b }
}

const makeCommits = async (b: Bench): Promise<Committed> => {
  // Takes back the commits of a try that nobody noted. The files stay as the agent left them.
  await git(b.path, ['reset', '-q', '--mixed', b.output.startedAt])
  if (b.output.commits.length > 0) await commitWork(b.tree, b.output.commits)
  return { bench: b }
}

const commit = async (found: Bench): Promise<Committed> => {
  await guard(found)
  const b = trusted(found)
  if (b.output.head !== null) {
    // A check command that did not come to its end can have changed files.
    await cleanTo(b.path, b.output.head)
    return { bench: b }
  }
  try {
    const made = b.output.how === null ? await makeCommits(b) : await goOn(b)
    if ('end' in made) return made
    const bench = withOutput(b, { head: await headOf(b.path) })
    keep(bench, bench.work)
    return { bench }
  } catch (error) {
    if (error instanceof WorkRejected) return { end: drop(b, error.message) }
    throw error
  }
}

class ChangedByCheck extends WorktreeTampered {
  readonly command: string
  constructor(command: string, error: WorktreeTampered) {
    super(error.message, { cause: error })
    this.command = command
  }
}

const guardAfter = async (b: Bench, command: string): Promise<void> => {
  try {
    await guard(b)
  } catch (error) {
    throw error instanceof WorktreeTampered ? new ChangedByCheck(command, error) : error
  }
}

const checkAt = async (b: Bench, command: string, at: string): Promise<CheckResult> => {
  const { ctx, path, output: { head } } = b
  await cleanTo(path, at)
  const tree = watchGit(ctx.journal, ctx.clone.repo, b.facts.number, b.tree)
  const result = await runCheck({
    command, cwd: path, sandbox: ctx.current().settings.sandbox, ...(ctx.crew?.folders() ?? { extraWritable: [] }), limitMs: CHECK_LIMIT_MS,
    signal: b.signal, onFolder: (folder) => keep(b, withOutput(b, { checkFolder: folder }).work),
  })
  keep(b, b.work)
  await guardAfter({ ...b, tree }, command)
  trusted(b)
  await cleanTo(path, head ?? at)
  return result
}

// null: it passed, or there is no command. Otherwise the work ends here.
const check = async (b: Bench): Promise<NonNullable<Verified> | 'cancelled' | null> => {
  const { checkCommand } = b.ctx.current().settings
  const { head, startedAt, facts } = b.output
  if (checkCommand === null || head === null) return null
  const { passed, tail } = await checkAt(b, checkCommand, head)
  if (b.signal.aborted) return 'cancelled'
  if (passed) return null
  const failed = drop(b, `the check command failed. The end of what it printed:\n${tail}`)
  if (b.work.job !== 'refactor') return failed
  // A test that failed before the refactor is what the fix after it is for.
  const before = await checkAt(b, checkCommand, startedAt)
  if (b.signal.aborted) return 'cancelled'
  if (!before.passed) return null
  const h = { ...historyOf(b), ...failed.patch }
  return { ...failed, patch: { ...failed.patch, ...brokeTest(h, b.work.problem, facts, tail) } }
}

const judged = (b: Bench, diff: OwnDiff): NonNullable<Verified> => {
  const { own, gone, before, lost } = diff
  const weakened = [...weakenedIn(findWeakening(own), findWeakening(before)), ...weakenedIn(lost, [])]
  const all = [...new Set([...b.output.weakened, ...weakened])]
  const changed = [...own, ...gone].flatMap(pathsOf)
  const isForReview = needsSecondLook(b.work.problem, [...own, ...gone].map((d) => ({ path: d.path, former: pathsOf(d)[1] ?? null, patch: d.patch })))
  const files = [...new Set([...b.output.files, ...changed])].toSorted()
  const work: Work = {
    ...b.work, state: isForReview ? 'verified' : 'reviewed', needsAnswer: b.work.needsAnswer || all.length > 0, output: { ...b.output, weakened: all, files },
  }
  return { detail: isForReview ? 'it passed, and another agent looks at it' : 'it passed', patch: { work } }
}

const verifyIn = async (first: Bench): Promise<Verified> => {
  const { facts, output: { checkFolder } } = first
  if (checkFolder !== null) await endLostCheck(checkFolder)
  const made = await commit(withOutput(first, { checkFolder: null }))
  if ('end' in made) return made.end
  const { bench } = made
  const secret = await secretsIn(bench)
  if (secret !== null) return secret
  const diff = await ownDiff(bench.path, facts.headSha, bench.output, historyOf(bench))
  const failed = await check(bench)
  if (failed === 'cancelled') return null
  return failed ?? judged(bench, diff)
}

export const verify = async (ctx: RepoContext, facts: PrFacts, { work, workspace }: PrHistory, signal: AbortSignal): Promise<Verified> => {
  const output = outputOf(work)
  if (work === null) return null
  if (output === null || workspace === null) return { detail: 'its worktree is gone', patch: { work: { ...work, state: 'dropped' } } }
  const first: Bench = { ctx, facts, work, output, path: workspace.path, tree: workspace, signal }
  try {
    return await verifyIn(first)
  } catch (error) {
    if (!(error instanceof WorktreeTampered)) throw error
    // The program ended while the check command ran, and that did not come to its look at the worktree.
    const lost = output.checkFolder === null ? null : ctx.current().settings.checkCommand
    return tampered(withOutput(first, { checkFolder: null }), error, error instanceof ChangedByCheck ? error.command : lost)
  }
}

export const mayStillRun = (error: unknown): boolean => error instanceof JobNotEnded
