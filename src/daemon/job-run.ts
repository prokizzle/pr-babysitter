// The runs of one job: one agent after the other until one can be used, and a second try if the answer does not fit.
// After each run the agent's process group ends first, then whatever else runs in its sandbox. Only then does anything
// look at the worktree.
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { JobRequest } from '../core/actions.js'
import { onlyReads } from '../core/agent-use.js'
import type { ChangedFile, PrFacts } from '../core/facts.js'
import type { Known } from '../core/people.js'
import type { AgentResult } from '../core/ports.js'
import { costOf } from '../core/spending.js'
import { credentialPathsIn } from '../sandbox/credential-paths.js'
import { endJob, type JobMark } from '../sandbox/end-job.js'
import type { AgentChoice, Refusal } from './agent-choice.js'
import type { AgentTarget } from './agents.js'
import { reasonOf } from './context.js'
import { checkAnswer, type JobOutput } from './job-answers.js'
import { placeLog } from './job-folder.js'
import { jsonSchemaOf } from './job-schemas.js'
import type { OutgoingProblem } from './outgoing.js'
import type { SandboxFolders } from './package-caches.js'
import { agentClient } from './plugin-clients.js'
import type { PluginHandle } from './plugin-host.js'
import { buildPrompt } from './prompts/build.js'

const MINUTE = 60_000
const READ_LIMIT_MS = 15 * MINUTE
// It also runs the tests of the repo.
const WRITE_LIMIT_MS = 60 * MINUTE

export interface Work {
  readonly request: JobRequest
  readonly facts: PrFacts
  readonly known: Known
  readonly diff: readonly ChangedFile[]
  // What the PR changed in tests and other checks before that agent resolved its conflicts.
  readonly before: readonly ChangedFile[]
  readonly cwd: string
  readonly mark: JobMark
  // The file with the CI log. Each run gets a copy in `cwd`.
  readonly log: string | null
  // The owner's setting. A job that only reads always has the sandbox.
  readonly isSandboxed: boolean
  readonly folders: SandboxFolders
  // The git folder of the clone, which has the git data of its worktrees too.
  readonly denyWrite: readonly string[]
  readonly limitUsd: number
  readonly candidates: readonly AgentTarget[]
  readonly signal: AbortSignal
}

export interface RunDeps {
  readonly choice: AgentChoice
  start(target: AgentTarget): PluginHandle
  // Before the first agent runs. Throws if it must not.
  begin(): void
  // After each run, whatever came of it.
  spent(usd: number, estimated: boolean): void
  // How each run ended. null: it gave an answer that fits. What was found in that answer or in the worktree is no fault of it.
  ran(target: AgentTarget, why: string | null): void
  // Rejects if the worktree must not be used any more. `paths` are those that the agent named.
  look(paths: readonly string[]): Promise<void>
}

export type FailedWhy = Extract<AgentResult, { ok: false }>['why'] | 'worktree'

export type Ran =
  | { readonly is: 'done'; readonly output: JobOutput; readonly agent: string }
  // `isBroken`: nobody knows how the job ended.
  | { readonly is: 'failed'; readonly why: FailedWhy; readonly detail: string; readonly isBroken: boolean }
  | { readonly is: 'secret'; readonly problems: readonly OutgoingProblem[] }
  | { readonly is: 'no_agent' }
  // One refused after it had begun to work. Another one can do the job, but only from the start.
  | { readonly is: 'other_agent' }
  | { readonly is: 'cancelled' }
  // Something of it may still run.
  | { readonly is: 'not_ended'; readonly detail: string }

type Tried = { readonly is: 'result'; readonly result: AgentResult } | { readonly is: 'unusable' } | Extract<Ran, { is: 'failed' | 'cancelled' | 'not_ended' }>

const failed = (why: FailedWhy, detail: string, isBroken = false) => ({ is: 'failed', why, detail, isBroken }) as const

export const isUnsandboxed = ({ kind }: JobRequest, sandbox: boolean): boolean => !onlyReads(kind) && !sandbox

interface Try {
  readonly target: AgentTarget
  readonly limitUsd: number
  readonly isAgain: boolean
  // The name of the CI log in the folder of the agent.
  readonly log: string | null
}

const paramsFor = (w: Work, { target, limitUsd, isAgain, log }: Try) => {
  const { kind, tier, input } = w.request
  const isReader = onlyReads(kind)
  return {
    cwd: w.cwd,
    prompt: buildPrompt({ kind, input, facts: w.facts, known: w.known, diff: w.diff, before: w.before, log, isAgain }, randomBytes(16).toString('hex')),
    schema: jsonSchemaOf(kind),
    tier,
    model: target.models[tier] ?? null,
    writable: !isReader,
    sandbox: !isUnsandboxed(w.request, w.isSandboxed),
    extraWritable: isReader ? [] : w.folders.extraWritable,
    denyRead: [...credentialPathsIn(homedir()), ...w.folders.closed, w.mark.closed],
    denyWrite: w.denyWrite,
    limitUsd,
    limitMs: isReader ? READ_LIMIT_MS : WRITE_LIMIT_MS,
  }
}

// `begin` is called when the agent can be used, right before it runs.
const askAgent = async (w: Work, d: RunDeps, t: Try, handle: PluginHandle): Promise<Tried> => {
  const { target, limitUsd } = t
  if (!(await d.choice.isReady(target, handle))) return { is: 'unusable' }
  if (w.signal.aborted) return { is: 'cancelled' }
  const params = paramsFor(w, t)
  d.begin()
  let result: AgentResult
  try {
    result = await agentClient(handle).run(params, w.signal)
  } catch (error) {
    d.spent(limitUsd, true)
    return w.signal.aborted ? { is: 'cancelled' } : failed('crash', reasonOf(error), true)
  }
  const { usd, estimated } = costOf(result, target.prices[w.request.tier] ?? null, limitUsd)
  d.spent(usd, estimated)
  return { is: 'result', result }
}

const endAll = async (w: Work, handle: PluginHandle, hasRun: boolean): Promise<void> => {
  await handle.stop()
  if (hasRun && !isUnsandboxed(w.request, w.isSandboxed)) await endJob(w.mark)
}

const runTry = async (w: Work, d: RunDeps, t: Try): Promise<Tried> => {
  const handle = d.start(t.target)
  let tried: Tried
  try {
    tried = await askAgent(w, d, t, handle)
  } catch (error) {
    try {
      await endAll(w, handle, true)
    } catch (left) {
      return { is: 'not_ended', detail: `${reasonOf(left)} (after: ${reasonOf(error)})` }
    }
    throw error
  }
  try {
    await endAll(w, handle, tried.is !== 'unusable')
    return tried
  } catch (error) {
    return { is: 'not_ended', detail: reasonOf(error) }
  }
}

const runOnce = async (w: Work, d: RunDeps, t: Omit<Try, 'log'>): Promise<Tried> => {
  if (w.log === null) return runTry(w, d, { ...t, log: null })
  const log = await placeLog(w.log, w.cwd)
  // Before git looks at the worktree, so that the log is never part of a commit.
  const takeAway = () => rm(join(w.cwd, log), { recursive: true, force: true })
  let tried: Tried
  try {
    tried = await runTry(w, d, { ...t, log })
  } catch (error) {
    await takeAway()
    throw error
  }
  // Something that still runs could put a link in the place of a folder.
  if (tried.is !== 'not_ended') await takeAway()
  return tried
}

const pathsIn = (output: JobOutput): readonly string[] => ('commits' in output ? output.commits.flatMap((c) => c.paths) : [])

type Judged = Ran | { readonly is: 'unfit'; readonly detail: string } | { readonly is: 'refused'; readonly why: Refusal; readonly detail: string }

const judge = async (w: Work, d: RunDeps, target: AgentTarget, result: AgentResult): Promise<Judged> => {
  if (result.ok) d.choice.hasWorked(target)
  const answer = result.ok ? checkAnswer(w, result.output) : null
  if (answer?.is === 'secret') return answer
  try {
    await d.look(answer?.is === 'good' ? pathsIn(answer.output) : [])
  } catch (error) {
    return failed('worktree', reasonOf(error), true)
  }
  if (answer?.is === 'good') return { is: 'done', output: answer.output, agent: target.name }
  if (result.ok) return { is: 'unfit', detail: `${target.name} did not return what was asked for` }
  if (result.why === 'bad_output') return { is: 'unfit', detail: result.detail }
  if (result.why === 'login' || result.why === 'unavailable') return { is: 'refused', why: result.why, detail: result.detail }
  return failed(result.why, result.detail)
}

const endOf = (result: AgentResult, judged: Judged): string | null => {
  if (!result.ok) return result.why
  return judged.is === 'unfit' ? 'bad_output' : null
}

// A writer may have changed the worktree, and nothing of that may reach the next agent.
const mustStartAnew = ({ request }: Work, hasWorked: boolean, left: number): boolean =>
  left <= 0 || (hasWorked && !onlyReads(request.kind))

export const runJob = async (w: Work, deps: RunDeps): Promise<Ran> => {
  let left = w.limitUsd
  const d: RunDeps = { ...deps, spent: (usd, estimated) => { left -= usd; deps.spent(usd, estimated) } }
  let isAgain = false
  let hasWorked = false
  let candidates = w.candidates
  for (let [target] = candidates; target !== undefined; [target] = candidates) {
    const tried = await runOnce(w, d, { target, limitUsd: left, isAgain })
    if (tried.is === 'failed') deps.ran(target, tried.why)
    if (tried.is !== 'result' && tried.is !== 'unusable') return tried
    // Only with a cost of 0 it is known that no model answered.
    if (tried.is === 'result' && tried.result.usd !== 0) hasWorked = true
    const judged = tried.is === 'result' ? await judge(w, d, target, tried.result) : null
    if (tried.is === 'result' && judged !== null) deps.ran(target, endOf(tried.result, judged))
    if (judged?.is === 'unfit') {
      if (isAgain || left <= 0) return failed('bad_output', judged.detail)
      isAgain = true
      continue
    }
    if (judged !== null && judged.is !== 'refused') return judged
    if (judged !== null) deps.choice.refused(target, judged.why, judged.detail)
    candidates = candidates.slice(1)
    const [next] = candidates
    if (next !== undefined && mustStartAnew(w, hasWorked, left)) return { is: deps.choice.hasRefused(next) ? 'no_agent' : 'other_agent' }
  }
  return { is: 'no_agent' }
}
