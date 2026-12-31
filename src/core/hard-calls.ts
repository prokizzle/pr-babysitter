// Hard calls: who decides one, what comes next in it, and what follows from the choice.
import type { JobRequest } from './actions.js'
import type { PrFacts } from './facts.js'
import { canonical, sha256 } from './hash.js'
import type { Answer, HardCall, PrHistory, Round } from './history.js'
import { attemptsAt, hasAttemptsLeft, isGone } from './problem.js'
import type { Mode, RepoSettings, Situation } from './settings-schema.js'

const ID_LENGTH = 32

// What such a call decides is how to change the code. In the others it is what to say, or whether to go on.
const NEEDS_CODE: readonly Situation[] = [
  'semantic_conflict',
  'product_decision',
  'undiagnosed_ci',
  'refactor_broke_test',
  'unreachable_coverage',
]
export const needsCode = (situation: Situation): boolean => NEEDS_CODE.includes(situation)

const isYesOrNo = (situation: Situation): boolean => situation === 'major_dependency_update' || situation === 'superseded_pr'

export type HardCallStep =
  | { readonly do: 'decide'; readonly objection: string | null }
  | { readonly do: 'check' }
  | { readonly do: 'apply'; readonly round: Round }
  | { readonly do: 'prepare_and_ask'; readonly round: Round; readonly why: string }
  | { readonly do: 'block'; readonly why: string }

const NO_ROUND: Omit<Round, 'choice' | 'reason'> = {
  alternatives: [], confidence: 'high', cannotFix: false, proceed: null, verdict: null,
}

const afterAnswer = ({ situation, rounds }: HardCall, { choice, text }: Answer): HardCallStep => {
  const last = rounds.at(-1)
  if (choice === 'instead') {
    const round = { ...NO_ROUND, choice: text ?? '', reason: 'the owner said so' }
    // Free words are no permission to take an update or to close a PR.
    return { do: 'apply', round: isYesOrNo(situation) ? { ...round, proceed: false } : round }
  }
  // The proposal is always to take the update or to close the PR, also if the agent advised against it.
  if (choice === 'approve' && last !== undefined)
    return { do: 'apply', round: isYesOrNo(situation) ? { ...last, proceed: true } : last }
  const kept = { ...NO_ROUND, ...last, choice: 'keep it open', reason: 'the owner said so', proceed: false }
  if (situation === 'superseded_pr') return { do: 'apply', round: kept }
  return { do: 'block', why: 'the owner said no' }
}

const apply = (situation: Situation, round: Round): HardCallStep =>
  // A PR that nobody closes is simply handled as before.
  round.cannotFix && situation !== 'superseded_pr'
    ? { do: 'block', why: `this cannot be settled here: ${round.reason}` }
    : { do: 'apply', round }

// Why the owner is asked.
export const bothViews = ({ choice, reason, verdict }: Round): string =>
  verdict === null || verdict.agrees
    ? 'You want to decide this yourself.'
    : `Two agents do not agree. One would do this: ${choice}. Its reason: ${reason}. The other says: ${verdict.reason}`

export const nextHardCallStep = (c: HardCall, mode: Mode, retries: number, answer: Answer | null): HardCallStep => {
  if (answer !== null) return afterAnswer(c, answer)
  const last = c.rounds.at(-1)
  if (c.state === 'blocked')
    return { do: 'block', why: last === undefined ? 'nobody could decide it' : `${last.choice}: ${last.reason}` }
  if (last === undefined) return { do: 'decide', objection: null }
  const ask: HardCallStep = { do: 'prepare_and_ask', round: last, why: bothViews(last) }
  if (c.state === 'asked') return ask
  if (mode === 'decide') return apply(c.situation, last)
  // To ask about code that nobody can write would only cost the owner time.
  if (mode === 'ask-me') return last.cannotFix && needsCode(c.situation) ? apply(c.situation, last) : ask
  if (last.verdict === null) return { do: 'check' }
  if (last.verdict.agrees) return apply(c.situation, last)
  return c.rounds.length > retries ? ask : { do: 'decide', objection: last.verdict.reason }
}

export type NewCall = Pick<HardCall, 'id' | 'subject' | 'situation' | 'problem' | 'facts'>

// The same call has the same ID until it is stored, also after a restart.
export const newCall = (h: PrHistory, c: Omit<NewCall, 'id'>): HardCall => ({
  ...c,
  id: `call-${sha256(canonical([c.situation, c.problem, c.subject, h.hardCalls.length])).slice(0, ID_LENGTH)}`,
  rounds: [],
  state: 'open',
})

export const isActive = ({ state }: HardCall): boolean => state === 'open' || state === 'asked' || state === 'blocked'
export const activeCall = (h: PrHistory): HardCall | undefined => h.hardCalls.find(isActive)

const isForProblem = (c: HardCall, problem: string): boolean => c.problem === problem && needsCode(c.situation)

// Whether a change for this problem has to wait for the owner before it is pushed. For Work.needsAnswer.
export const mustHold = (h: PrHistory, problem: string): boolean =>
  h.hardCalls.some((c) => c.state === 'asked' && isForProblem(c, problem))

// What was decided about this problem. Every later change for it has to follow this.
export const decisionsFor = (h: PrHistory, problem: string): readonly string[] => {
  const chosen = h.hardCalls
    .filter((c) => (c.state === 'applied' || c.state === 'asked') && isForProblem(c, problem))
    .flatMap((c) => c.rounds.slice(-1).map((r) => r.choice))
  const said = h.questions.flatMap((q) =>
    q.state === 'answered' && q.problem === problem && q.answer?.choice === 'instead' ? [q.answer.text ?? ''] : [])
  return [...new Set([...chosen, ...said])]
}

// Whether a change may be tried again. A decision gives one more round, and then it is over.
export const afterAttempts = (h: PrHistory, problem: string): 'try' | 'hard_call' | 'block' => {
  if (hasAttemptsLeft(h, problem)) return 'try'
  return decisionsFor(h, problem).length > 0 ? 'block' : 'hard_call'
}

export const withAttempts = (h: PrHistory, problem: string, count: number): PrHistory['attempts'] =>
  new Map([...h.attempts, [problem, count]])

// Stores what an agent chose. The choice starts a new round of attempts.
export const withRound = (h: PrHistory, call: NewCall, round: Omit<Round, 'verdict'>): Pick<PrHistory, 'hardCalls' | 'attempts'> => {
  const { id, subject, situation, problem, facts } = call
  const known = h.hardCalls.find((c) => c.id === id)
  const before: HardCall = known ?? { id, subject, situation, problem, facts, rounds: [], state: 'open' }
  const after = { ...before, rounds: [...before.rounds, { ...round, verdict: null }] }
  return {
    hardCalls: known === undefined ? [...h.hardCalls, after] : h.hardCalls.map((c) => (c === known ? after : c)),
    attempts: withAttempts(h, problem, 0),
  }
}

export const withVerdict = (h: PrHistory, callId: string, verdict: NonNullable<Round['verdict']>): Pick<PrHistory, 'hardCalls'> => ({
  hardCalls: h.hardCalls.map((c) =>
    c.id === callId ? { ...c, rounds: c.rounds.map((r, i) => (i === c.rounds.length - 1 ? { ...r, verdict } : r)) } : c),
})

const aboutCall = ({ id, subject, situation, problem, facts }: HardCall): NewCall => ({ id, subject, situation, problem, facts })

export const decideJob = (c: HardCall, s: RepoSettings, objection: string | null): JobRequest => ({
  kind: 'decide',
  problem: c.problem,
  tier: 'strong',
  input: { call: aboutCall(c), guidance: s.modes[c.situation].guidance, before: c.rounds.at(-1)?.choice ?? null, objection },
  vendor: 'any',
  attempt: c.rounds.length + 1,
})

// Without the reason of the first agent, which could talk the second one into its choice.
export const checkJob = (c: HardCall, s: RepoSettings): JobRequest => ({
  kind: 'check_decision',
  problem: c.problem,
  tier: 'strong',
  input: {
    call: aboutCall(c),
    guidance: s.modes[c.situation].guidance,
    choices: c.rounds.slice(-1).map(({ choice, cannotFix, proceed }) => ({ choice, cannotFix, proceed })),
  },
  vendor: 'other',
  attempt: c.rounds.length,
})

// A change that does what was decided.
export const changeJob = (h: PrHistory, problem: string, facts: string, decisions: readonly string[]): JobRequest => ({
  kind: 'change',
  problem,
  tier: 'mid',
  input: { facts, decisions },
  vendor: 'any',
  attempt: attemptsAt(h, problem) + 1,
})

export const updatesIn = ({ dependencyUpdate: update }: PrFacts) => (update.ok ? (update.value?.changes ?? []) : [])

// What a call of this situation is about now. A call or question with another subject is about something else.
// null: it cannot be read now.
export const majorSubject = (f: PrFacts): string | null => {
  if (!f.dependencyUpdate.ok) return null
  const lines = updatesIn(f).map(({ name, from, to }) => JSON.stringify([name, from, to])).toSorted()
  return JSON.stringify(lines.length > 0 ? ['changes', ...lines] : ['patch', f.patchId ?? f.headSha])
}
export const questionSubject = (commentId: string, version: string): string => JSON.stringify([commentId, version])

// Whether the PR is still about that. Only for the three situations that have a subject.
export const isSameSubject = (situation: Situation, subject: string | null, f: PrFacts): boolean => {
  if (situation === 'superseded_pr') return subject === String(f.supersededBy)
  if (situation === 'major_dependency_update') {
    const now = majorSubject(f)
    return now === null || now === subject
  }
  return !f.comments.ok || f.comments.value.some((c) => questionSubject(c.id, c.version) === subject)
}

export const callStillApplies = (c: HardCall, f: PrFacts): boolean => {
  if (f.state !== 'open') return false
  return needsCode(c.situation) ? !isGone(c.problem, f) : isSameSubject(c.situation, c.subject, f)
}
