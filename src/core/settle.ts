// Brings hard calls and questions up to date with a new look at the PR, before anything is decided. Only what is
// remembered changes here. What others will see is an action.
import { dependencyLevel } from './dependencies.js'
import type { PrFacts } from './facts.js'
import { knownFrom } from './gate-input.js'
import { bothViews, callStillApplies, isActive, needsCode, nextHardCallStep, questionSubject } from './hard-calls.js'
import type { HardCall, JobKind, PrHistory, Question, Work } from './history.js'
import { openQuestions } from './people.js'
import { isGone, isTakenBack, withDecision } from './problem.js'
import { callQuestion, IRREVERSIBLE, isLasting, isSamePatch, stillApplies } from './questions.js'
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

// What the head brings since the last one that was judged. Only a person, or the bot whose PR it is, brings new commits.
// A formatter that pushes after every push must not count, or the attempts would never end. A push that brings no
// change in substance is only a rebase.
const judgeHead = ({ h, f }: Pick<Input, 'h' | 'f'>): 'new_commits' | 'nothing_new' | 'unknown' => {
  const last = h.judgedHead
  if (last === null || last.sha === f.headSha || h.ourPushes.has(f.headSha)) return 'nothing_new'
  if (last.patchId !== null && last.patchId === f.patchId) return 'nothing_new'
  const by = f.pushes.ok ? f.pushes.value.find((p) => p.sha === f.headSha)?.by : undefined
  if (by === undefined) return 'unknown'
  return by.kind === 'person' || by.login === f.author.login ? 'new_commits' : 'nothing_new'
}

// Whether somebody pushed something new and nobody can say who.
export const isPusherUnknown = (h: PrHistory, f: PrFacts): boolean => judgeHead({ h, f }) === 'unknown'

const ABOUT_THE_OLD_CODE: readonly JobKind[] = ['change', 'diagnose_ci', 'review_change']

// A head can be judged long after it was first seen. What was asked about that same change by then stays.
const startOver = (h: PrHistory, f: PrFacts): PrHistory => {
  const isCurrent = (q: Question): boolean => q.state !== 'closed' && isSamePatch(q, f)
  const isAskedNow = (c: HardCall): boolean =>
    h.questions.some((q) => isCurrent(q) && q.problem === c.problem && q.subject === c.subject)
  return {
    ...h,
    attempts: new Map(),
    results: new Map([...h.results].filter(([, r]) => !ABOUT_THE_OLD_CODE.includes(r.kind))),
    hardCalls: h.hardCalls.map((c) => (needsCode(c.situation) && !isAskedNow(c) ? { ...c, state: 'closed' } : c)),
    questions: h.questions.map((q) =>
      q.state === 'answered' && !isLasting(q) && !isCurrent(q) ? { ...q, state: 'closed' } : q),
  }
}

const withHeadJudged = (i: Input): PrHistory => {
  const { h, f } = i
  const verdict = judgeHead(i)
  // Until it is known who pushed, a refusal holds and no attempt is given back. A later look judges the head again.
  if (verdict === 'unknown') return h
  const isKnown = h.judgedHead?.sha === f.headSha && h.judgedHead.patchId === f.patchId
  const judged = isKnown ? h : { ...h, judgedHead: { sha: f.headSha, patchId: f.patchId } }
  return verdict === 'new_commits' ? startOver(judged, f) : judged
}

const isAnswered = (subject: string | null, { h, f }: Input): boolean => {
  if (!f.comments.ok) return false
  const open = new Set(openQuestions(f, knownFrom(h, new Set())).map((q) => q.commentId))
  return !f.comments.value.some((c) => open.has(c.id) && questionSubject(c.id, c.version) === subject)
}

// A setting or a push can make a question pointless.
const isPointless = (situation: Question['situation'], subject: string | null, i: Input): boolean => {
  if (situation === 'question_from_person') return isAnswered(subject, i)
  if (situation === IRREVERSIBLE || situation === 'missing_credentials') return !i.s.alwaysStop[situation]
  if (situation !== 'major_dependency_update') return false
  return i.s.dependencyUpdates === 'all' || dependencyLevel(i.f, i.h.ourPushes) !== 'major'
}

const isOver = (problem: string, { h, f }: Input): boolean =>
  f.state !== 'open' || isGone(problem, f) || isTakenBack(problem, f, knownFrom(h, new Set()))

// Finished work that waits for the owner. After a push by somebody else, or a new base branch, it can no longer be
// pushed.
const heldWork = ({ h: { work, workspace }, f }: Input): Work | null => {
  if (work === null || !work.needsAnswer || work.state === 'dropped') return null
  const isStale = work.headSha !== f.headSha || (workspace !== null && workspace.baseBranch !== f.baseBranch)
  return isStale ? null : work
}

// Without the work that it was asked with, a question may not promise to push it. What the owner decided about a hard
// call still counts, so that question stays. The next change can weaken another check, so that one is asked again.
const withoutWork = (q: Question, i: Input): Question => {
  if (q.state !== 'open' || heldWork(i)?.problem === q.problem) return q
  if (q.situation === 'weakened_check') return { ...q, state: 'closed' }
  const call = i.h.hardCalls.find((c) => c.state === 'asked' && c.problem === q.problem && needsCode(c.situation))
  const round = call?.rounds.at(-1)
  if (call === undefined || round === undefined) return q
  const { text } = callQuestion(i.f, call, round, bothViews(round), false)
  return text === q.text ? q : { ...q, text }
}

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

// The changes that follow from what was decided now.
const attemptsAfter = ({ h }: Input, after: readonly HardCall[]): PrHistory['attempts'] =>
  after
    .filter((c, n) => c.state === 'applied' && h.hardCalls[n]?.state === 'open' && needsCode(c.situation))
    .reduce((attempts, c) => withDecision(attempts, c.problem), h.attempts)

const closeHeldWork = (i: Input, questions: readonly Question[]): PrHistory['work'] => {
  const { work } = i.h
  if (work === null || !work.needsAnswer || work.state === 'dropped') return work
  if (heldWork(i) === null) return { ...work, state: 'dropped' }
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

// Doing it again changes nothing.
export const settle = (h: PrHistory, f: PrFacts, s: RepoSettings): Settled => {
  const old: Input = { h, f, s }
  const i: Input = { ...old, h: withHeadJudged(old) }
  const questions = i.h.questions.map((q) => withoutWork(closeQuestion(q, i), i))
  const hardCalls = i.h.hardCalls.map((c) => advance(closeCall(c, i), i))
  const work = closeHeldWork(i, questions)
  const attempts = attemptsAfter(i, hardCalls)
  return {
    patch: {
      ...(i.h.judgedHead === h.judgedHead ? {} : { judgedHead: i.h.judgedHead }),
      ...(attempts === h.attempts ? {} : { attempts }),
      ...(i.h.results === h.results ? {} : { results: i.h.results }),
      ...(isSame(questions, h.questions) ? {} : { questions }),
      ...(isSame(hardCalls, h.hardCalls) ? {} : { hardCalls }),
      ...(work === h.work ? {} : { work }),
    },
    notes: [...decidedNotes(old, hardCalls), ...closedNotes(old, questions)],
  }
}
