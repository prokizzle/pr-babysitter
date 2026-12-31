// One job with its agents, and its entries in the journal: that it began, what it cost, and how it ended.
import { onlyReads } from '../core/agent-use.js'
import { jobLimit, nextLocalDay } from '../core/spending.js'
import { localDay } from '../core/summary.js'
import type { AgentChoice } from './agent-choice.js'
import { startAgent } from './agents.js'
import { sharedGitOf } from './git-data.js'
import { watchGit } from './git-watch.js'
import { basisOf, type JobEnd } from './given-up.js'
import { logIn, markIn } from './job-folder.js'
import { beginJob, finishJob, type JobId } from './job-record.js'
import { notEndedKey, type JobProblems } from './job-problems.js'
import { isUnsandboxed, runJob, type Ran, type RunDeps, type Work } from './job-run.js'
import { discardWorktree } from './job-start.js'
import { waits, type EndedJob, type JobDeps, type JobOutcome, type JobToRun } from './job-types.js'
import { guardWorktree } from './worktree-guard.js'

export interface AttemptDeps {
  readonly deps: JobDeps
  readonly problemsOf: JobProblems
  readonly choice: AgentChoice
}

export interface Place extends Pick<Work, 'cwd' | 'candidates' | 'limitUsd'> {
  readonly folder: string
  readonly worktree: JobToRun['workspace']
}

const detailOf = (o: EndedJob): string => {
  switch (o.is) {
    case 'done':
      return `${o.agent} did it`
    case 'secret':
      return `the output holds a secret, and was dropped: ${o.problems.map((p) => `${p.where} (${p.pattern})`).join(', ')}`
    case 'cancelled':
      return 'it was cancelled'
    default:
      return o.detail
  }
}

// Whether anything of the worktree has to go. What a writer left without a good answer is of no use.
const isSpoiled = (ran: Ran, job: JobToRun): boolean => {
  if (ran.is === 'done') return false
  return !onlyReads(job.request.kind) || ran.is === 'cancelled' || ran.is === 'secret' || (ran.is === 'failed' && ran.isBroken)
}

const outcomeOf = ({ deps: { clock, zone }, choice }: AttemptDeps, job: JobToRun, { limitUsd }: Place, ran: Exclude<Ran, { is: 'not_ended' }>, isWorktreeGone: boolean): EndedJob => {
  if (ran.is === 'no_agent') return { ...waits('agents', 'no agent can be used now', choice.noneFound(job.clone.repo, job.facts.number)), isWorktreeGone }
  // It has its own gap, because the other PRs can go on.
  if (ran.is === 'other_agent') return { ...waits('agents', 'its agent could not end it, so another one starts anew'), isWorktreeGone }
  if (ran.is !== 'failed') return { ...ran, isWorktreeGone }
  // Another day gives more, and that would have helped, so this says nothing about the problem.
  if (ran.why === 'budget' && limitUsd < jobLimit(job.settings, 0))
    return { ...waits('limit', ran.detail, nextLocalDay(clock.now(), zone)), isWorktreeGone }
  return { is: 'failed', why: ran.why, detail: ran.detail, isWorktreeGone }
}

const workOf = ({ deps }: AttemptDeps, job: JobToRun, { cwd, candidates, limitUsd, folder, worktree }: Place): Work => ({
  cwd, candidates, limitUsd, request: job.request, facts: job.facts, known: job.known, diff: job.diff, before: job.before, mark: markIn(folder),
  log: job.request.kind === 'diagnose_ci' ? logIn(folder) : null, isSandboxed: job.settings.sandbox,
  folders: deps.folders(), denyWrite: worktree === null ? [] : [sharedGitOf(worktree)], signal: job.signal,
})

const idOf = (job: JobToRun): JobId => ({ id: job.id, repo: job.clone.repo, pr: job.facts.number })

// What the runs write down. `soFar`: whether the job began, and what it cost.
const createRecord = ({ deps, choice }: AttemptDeps, job: JobToRun, at: Place) => {
  const { journal, clock, zone, log } = deps
  const { folder, worktree, limitUsd } = at
  const { kind, problem, attempt } = job.request
  let isBegun = false
  let total = 0
  const runDeps: RunDeps = {
    choice,
    start: (target) => (deps.start ?? startAgent)(target, log),
    begin: () => {
      if (isBegun) return
      const isSandboxed = !isUnsandboxed(job.request, job.settings.sandbox)
      beginJob(journal, idOf(job), job.reason, { kind, problem, attempt, folder, worktree: worktree?.path ?? null, isSandboxed, limitUsd, day: localDay(clock.now(), zone) })
      isBegun = true
    },
    spent: (usd, estimated) => {
      total += usd
      journal.addSpend(job.clone.repo, localDay(clock.now(), zone), usd, estimated)
    },
    ran: ({ name }, why) => choice.hasRun(name, why, { repo: job.clone.repo, pr: job.facts.number, kind, problem }),
    look: async (paths) => {
      if (worktree !== null) await guardWorktree(worktree, paths)
    },
  }
  return { runDeps, soFar: () => ({ isBegun, total }) }
}

export const attemptJob = async (d: AttemptDeps, job: JobToRun, place: Place): Promise<JobOutcome> => {
  const { deps: { journal, log }, problemsOf, choice } = d
  const at: Place = { ...place, worktree: place.worktree === null ? null : watchGit(journal, job.clone.repo, job.facts.number, place.worktree) }
  const { kind, problem } = job.request
  const basis = basisOf(job.settings, d.deps.global().agents)
  const record = createRecord(d, job, at)
  const ran = await runJob(workOf(d, job, at), record.runDeps)
  if (ran.is === 'not_ended') {
    const { repo, pr } = idOf(job)
    problemsOf(repo).report(notEndedKey(job.id), pr, `a job of ${repo}#${pr} may still run: ${ran.detail}`)
    return ran
  }
  const { isBegun, total } = record.soFar()
  const isGone = isBegun && at.worktree !== null && isSpoiled(ran, job)
  if (isGone) await discardWorktree(at.worktree.path, log)
  const outcome = outcomeOf(d, job, at, ran, isGone)
  if (!isBegun) return outcome
  // A job that failed and is asked for again in the same way waits, each time longer.
  const end: JobEnd = { kind, usd: total, basis, failed: outcome.is === 'failed' ? outcome.why : null }
  const data = { ...end, problem, agent: outcome.is === 'done' ? outcome.agent : null, headSha: job.facts.headSha, delays: outcome.is !== 'cancelled' }
  finishJob(journal, idOf(job), { ok: outcome.is === 'done', detail: detailOf(outcome), data }, () => job.store(outcome))
  return outcome
}
