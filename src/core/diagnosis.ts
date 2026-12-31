// Why a check failed, as an agent said it, and which look at its log comes next.
import { z } from 'zod'
import type { JobRequest } from './actions.js'
import type { PrFacts } from './facts.js'
import type { PrHistory } from './history.js'
import { attemptsAt, ciProblem, hasAttemptsLeft } from './problem.js'

export interface FailedCheck {
  readonly name: string
  readonly runId: string | null
  readonly attempt: number | null
  readonly link: string | null
}

const said = z.object({
  failure: z.string(),
  file: z.string(),
  cause: z.string(),
  fix: z.string(),
  flake: z.boolean(),
  kind: z.enum(['code', 'coverage', 'credentials', 'outage', 'unknown']),
  gaps: z.array(z.object({ file: z.string(), lines: z.string() })),
  needsRefactor: z.boolean(),
  // When it was said.
  at: z.number(),
})
export type Diagnosis = z.output<typeof said>

const MINUTE = 60_000
const FIRST_OUTAGE_WAIT = 5 * MINUTE
const LONGEST_OUTAGE_WAIT = 60 * MINUTE

// How long to wait for a service that is down, after so many waits that did not help.
export const outageDelay = (before: number): number => Math.min(FIRST_OUTAGE_WAIT * 2 ** before, LONGEST_OUTAGE_WAIT)
// Counted next to the attempts. An outage uses none of them.
export const outageKey = (check: string): string => JSON.stringify(['outage', check])

// Those that can be looked into now. The log is there when the whole run has ended. A check of another service has no log
// here, and is often only a consequence of the others, so it comes last.
export const failedChecks = ({ checks }: PrFacts): readonly FailedCheck[] => {
  if (!checks.ok) return []
  const running = new Set(checks.value.filter((c) => c.state === 'pending').map((c) => c.runId))
  const failed = checks.value.filter((c) => c.state === 'failed' && (c.runId === null || !running.has(c.runId)))
  return failed.toSorted((a, b) => Number(a.runId === null) - Number(b.runId === null))
}

const keyOf = ({ name, runId, attempt }: FailedCheck, isWider: boolean): string =>
  JSON.stringify(['diagnosis', name, runId, attempt, isWider])

const stored = (h: PrHistory, key: string): Diagnosis | null => said.safeParse(h.results.get(key)?.output).data ?? null

const UNKNOWN = {
  file: 'unknown', cause: 'unknown', fix: 'unknown', flake: false, kind: 'unknown', gaps: [], needsRefactor: false, at: 0,
} as const
const NO_LOG: Diagnosis = { ...UNKNOWN, gaps: [], failure: 'it has no log that can be read here' }
const NOT_FOUND: Diagnosis = { ...UNKNOWN, gaps: [], failure: 'nobody could find the cause in its log' }

type Known = { readonly diagnosis: Diagnosis } | { readonly look: JobRequest }

const lookAgain = (h: PrHistory, check: FailedCheck, isWider: boolean): JobRequest => {
  const problem = keyOf(check, isWider)
  return {
    kind: 'diagnose_ci', problem, tier: isWider ? 'mid' : 'cheap', vendor: 'any', attempt: attemptsAt(h, problem) + 1,
    input: { check: check.name, runId: check.runId, isWider },
  }
}

// The answer that counts, or the look that is needed for one. A log is read once, and once more by a better model.
export const diagnosisOf = (h: PrHistory, check: FailedCheck): Known => {
  if (check.runId === null) return { diagnosis: NO_LOG }
  let last = NOT_FOUND
  for (const isWider of [false, true]) {
    const key = keyOf(check, isWider)
    const found = stored(h, key)
    if (found === null && hasAttemptsLeft(h, key)) return { look: lookAgain(h, check, isWider) }
    if (found !== null && found.kind !== 'unknown') return { diagnosis: found }
    last = found ?? last
  }
  return { diagnosis: last }
}

export const problemOfCheck = (check: FailedCheck, { failure }: Diagnosis): string => ciProblem(check.name, failure)

const known = (label: string, text: string): readonly string[] => (text === 'unknown' ? [] : [`${label}: ${text}`])

export const factsOfCheck = ({ name, link }: FailedCheck, d: Diagnosis): string =>
  [
    `The check "${name}" failed: ${d.failure}`,
    ...(d.kind === 'unknown' && link !== null ? [`Its page: ${link}`] : []),
    ...known('Where', d.file), ...known('Cause', d.cause), ...known('What to change', d.fix),
  ].join('\n')

interface Diagnosed {
  readonly check: FailedCheck
  readonly diagnosis: Diagnosis
  readonly problem: string
}

const diagnosed = (h: PrHistory, f: PrFacts): readonly Diagnosed[] =>
  failedChecks(f).flatMap((check) => {
    const found = diagnosisOf(h, check)
    return 'look' in found ? [] : [{ check, diagnosis: found.diagnosis, problem: problemOfCheck(check, found.diagnosis) }]
  })

// The lines without a test that belong to this problem.
export const gapsFor = (h: PrHistory, f: PrFacts, problem: string): Diagnosis['gaps'] =>
  diagnosed(h, f).filter((d) => d.problem === problem).flatMap((d) => d.diagnosis.gaps)

// What a new run of the failed jobs uses up: a wait if a service was down, or else an attempt for each of its errors.
export const afterRerun = (h: PrHistory, f: PrFacts, runId: string): Pick<PrHistory, 'attempts'> => {
  const used = diagnosed(h, f)
    .filter((d) => d.check.runId === runId)
    .map(({ check, diagnosis, problem }) => (diagnosis.kind === 'outage' ? outageKey(check.name) : problem))
  return { attempts: new Map([...h.attempts, ...[...new Set(used)].map((key) => [key, attemptsAt(h, key) + 1] as const)]) }
}
