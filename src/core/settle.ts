// Brings hard calls and questions up to date with a new look at the PR, before anything is decided. Only what is
// remembered changes here. What others will see is an action.
import { dependencyLevel } from './dependencies.js'
import type { PrFacts } from './facts.js'
import { knownFrom } from './gate-input.js'
import { callStillApplies, isActive, needsCode, nextHardCallStep, questionSubject } from './hard-calls.js'
import type { HardCall, PrHistory, Question } from './history.js'
import { openQuestions } from './people.js'
import { isGone, isTakenBack } from './problem.js'
import { IRREVERSIBLE, isLasting, stillApplies } from './questions.js'
import type { RepoSettings } from './settings-schema.js'

export interface Note {
  readonly type: 'hard_call.decided' | 'question.closed'
  readonly reason: string
  readonly data: object
}

export interface Settled {
  // Empty if nothing changed.
  readonly patch: Partial<PrHistory>
  readonly notes: readonly Note[]
}

interface Input {
  readonly h: PrHistory
  readonly f: PrFacts
  readonly s: RepoSettings
}

// New commits by a person, or by the bot whose PR it is. A formatter that pushes after every push must not count, or
// the attempts would never end. A push that brings no change in substance is only a rebase.
const hasNewCommits = ({ h, f }: Input): boolean => {
  if (h.headSeen === null || h.headSeen.sha === f.headSha || h.ourPushes.has(f.headSha)) return false
  if (h.questions.some((q) => q.state !== 'closed' && q.patchId !== null && q.patchId === f.patchId)) return false
  const by = f.pushes.ok ? f.pushes.value.find((p) => p.sha === f.headSha)?.by : undefined
  return by === undefined || by.kind === 'person' || by.login === f.author.login
}

const startOver = (i: Input): PrHistory => {
  const { h } = i
  if (!hasNewCommits(i)) return h
  return {
    ...h,
    attempts: new Map(),
    hardCalls: h.hardCalls.map((c) => (needsCode(c.situation) ? { ...c, state: 'closed' } : c)),
    questions: h.questions.map((q) => (q.state === 'answered' && !isLasting(q) ? { ...q, state: 'closed' } : q)),
  }
}

const isAnswered = (subject: string | null, { h, f }: Input): boolean => {
  if (!f.comments.ok) return false
  const open = new Set(openQuestions(f, knownFrom(h, new Set())).map((q) => q.commentId))
  return !f.comments.value.some((c) => open.has(c.id) && questionSubject(c.id, c.version) === subject)
}

// A setting or a push can make a question pointless.
const isPointless = (situation: Question['situation'], subject: string | null, i: Input): boolean => {
  if (situation === 'question_from_person') return isAnswered(subject, i)
  if (situation === IRREVERSIBLE) return !i.s.alwaysStop.irreversible_change
  if (situation !== 'major_dependency_update') return false
  return i.s.dependencyUpdates === 'all' || dependencyLevel(i.f, i.h.ourPushes) !== 'major'
}

const isOver = (problem: string, { h, f }: Input): boolean =>
  f.state !== 'open' || isGone(problem, f) || isTakenBack(problem, f, knownFrom(h, new Set()))

const closeQuestion = (q: Question, i: Input): Question => {
  const stands = stillApplies(q, i.f) && !isOver(q.problem, i) && !isPointless(q.situation, q.subject, i)
  return q.state === 'open' && !stands ? { ...q, state: 'closed' } : q
}

// The program posted the answer, or closed the PR as decided.
const wasCarriedOut = (c: HardCall, { h, f }: Input): boolean => {
  if (c.situation === 'superseded_pr') return f.state === 'closed' && c.rounds.at(-1)?.proceed === true
  if (c.situation !== 'question_from_person') return false
  return [...h.settledByProgram].some(([id, version]) => questionSubject(id, version) === c.subject)
}

const closeCall = (c: HardCall, i: Input): HardCall => {
  if (!isActive(c)) return c
  if (wasCarriedOut(c, i)) return { ...c, state: 'applied' }
  const stands = callStillApplies(c, i.f) && !isOver(c.problem, i) && !isPointless(c.situation, c.subject, i)
  return stands ? c : { ...c, state: 'closed' }
}

// The part of the next step that only the memory needs.
const advance = (c: HardCall, { s }: Input): HardCall => {
  if (c.state !== 'open') return c
  const step = nextHardCallStep(c, s.modes[c.situation].mode, s.secondOpinionRetries, null)
  if (step.do === 'prepare_and_ask') return { ...c, state: 'asked' }
  if (step.do === 'block') return { ...c, state: 'blocked' }
  if (step.do !== 'apply' || c.situation === 'question_from_person') return c
  if (c.situation === 'major_dependency_update')
    return { ...c, state: step.round.proceed === true ? 'applied' : 'blocked' }
  return c.situation === 'superseded_pr' && step.round.proceed === true ? c : { ...c, state: 'applied' }
}

const closeHeldWork = (i: Input, questions: readonly Question[]): PrHistory['work'] => {
  const { work } = i.h
  if (work === null || !work.needsAnswer || work.state === 'dropped') return work
  const lostQuestion = questions.some((q, n) =>
    q.state === 'closed' && i.h.questions[n]?.state === 'open' && q.problem === work.problem)
  return lostQuestion || isOver(work.problem, i) ? { ...work, state: 'dropped' } : work
}

const decidedNotes = (i: Input, after: readonly HardCall[]): readonly Note[] =>
  after.flatMap((c, n) => {
    const before = i.h.hardCalls[n]
    const round = c.rounds.at(-1)
    // One that was asked was decided by the owner.
    const isNew = before?.state === 'open' && (c.state === 'applied' || c.state === 'blocked')
    if (!isNew || round === undefined) return []
    const { id, situation, problem } = c
    const reason = `${situation.replaceAll('_', ' ')}: ${round.choice}. ${round.reason}`
    return [{ type: 'hard_call.decided', reason, data: { id, situation, problem, round } }]
  })

const closedNotes = ({ h, f }: Input, after: readonly Question[]): readonly Note[] => {
  const reason = f.state === 'open' ? 'what it was about is gone or has changed' : `the PR is ${f.state}`
  return after.flatMap(({ id, state }, n) =>
    state === 'closed' && h.questions[n]?.state === 'open' ? [{ type: 'question.closed', reason, data: { id } }] : [])
}

const isSame = <T>(a: readonly T[], b: readonly T[]): boolean => a.every((item, n) => item === b[n])

// Doing it again changes nothing, as long as `headSeen` is brought up to date with it.
export const settle = (h: PrHistory, f: PrFacts, s: RepoSettings): Settled => {
  const old: Input = { h, f, s }
  const i: Input = { ...old, h: startOver(old) }
  const questions = i.h.questions.map((q) => closeQuestion(q, i))
  const hardCalls = i.h.hardCalls.map((c) => advance(closeCall(c, i), i))
  const work = closeHeldWork(i, questions)
  return {
    patch: {
      ...(i.h.attempts === h.attempts ? {} : { attempts: i.h.attempts }),
      ...(isSame(questions, h.questions) ? {} : { questions }),
      ...(isSame(hardCalls, h.hardCalls) ? {} : { hardCalls }),
      ...(work === h.work ? {} : { work }),
    },
    notes: [...decidedNotes(old, hardCalls), ...closedNotes(old, questions)],
  }
}
