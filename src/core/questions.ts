// Questions to the owner: which one to ask, how long it stands, and what an answer does.
import { z } from 'zod'
import type { NewQuestion } from './actions.js'
import type { PrFacts } from './facts.js'
import type { Answer, HardCall, PrHistory, Question, Round } from './history.js'
import { bothViews, isSameSubject, nextHardCallStep, withAttempts } from './hard-calls.js'
import { isGone, withDecision } from './problem.js'
import { callWords, credentialWords, irreversibleWords, weakenedWords, type Words } from './question-text.js'
import { SITUATIONS, type Situation, type StandingRule } from './settings-schema.js'

type About = Question['situation']

export const IRREVERSIBLE = 'irreversible_change'
const WITH_SUBJECT: readonly About[] = ['question_from_person', 'major_dependency_update', 'superseded_pr']

const isSituation = (about: About): about is Situation => SITUATIONS.some((s) => s === about)
const hasSubject = (about: About): about is Situation => WITH_SUBJECT.includes(about)

type Asked = Pick<Question, 'situation' | 'subject' | 'patchId' | 'headSha'>

// The same change in substance: a rebase alone does not count.
export const isSamePatch = (q: Asked, f: Pick<PrFacts, 'patchId' | 'headSha'>): boolean =>
  q.patchId === null || f.patchId === null ? q.headSha === f.headSha : q.patchId === f.patchId

const isSameThing = (q: Asked, f: PrFacts): boolean =>
  hasSubject(q.situation) ? isSameSubject(q.situation, q.subject, f) : isSamePatch(q, f)

export const stillApplies = (q: Question, f: PrFacts): boolean =>
  f.state === 'open' && isSameThing(q, f) && !isGone(q.problem, f)

const question = (
  f: PrFacts,
  about: Pick<NewQuestion, 'situation' | 'problem'> & { readonly subject?: string | null },
  { text, proposal }: Words,
): NewQuestion => ({
  situation: about.situation,
  subject: about.subject ?? null,
  problem: about.problem,
  text,
  proposal,
  patchId: f.patchId,
  headSha: f.headSha,
  canBeAlways: isSituation(about.situation),
})

export const callQuestion = (f: PrFacts, c: HardCall, round: Round, why: string, isPrepared: boolean): NewQuestion =>
  question(f, c, callWords(f, { ...c, round, why, isPrepared }))

export const irreversibleQuestion = (f: PrFacts, what: readonly string[]): NewQuestion =>
  question(f, { situation: IRREVERSIBLE, problem: IRREVERSIBLE }, irreversibleWords(f, what))

export const credentialQuestion = (f: PrFacts, problem: string, credential: string): NewQuestion =>
  question(f, { situation: 'missing_credentials', problem }, credentialWords(f, credential))

// What the output of finished work says about the checks that it makes easier to pass, one sentence for each.
const weakened = z.object({ weakened: z.array(z.string()) })

// For finished work that may not be pushed without an answer. A weakened check is asked about even if a hard call made
// the change: then the answer is for both.
export const workQuestion = (f: PrFacts, h: PrHistory, work: NonNullable<PrHistory['work']>): NewQuestion => {
  const output = weakened.safeParse(work.output)
  const where = output.success ? output.data.weakened : []
  const call = h.hardCalls.find((c) => c.state === 'asked' && c.problem === work.problem)
  const round = call?.rounds.at(-1)
  if (call !== undefined && round !== undefined && where.length === 0)
    return callQuestion(f, call, round, bothViews(round), true)
  const choice = round === undefined ? null : `It does this: ${round.choice}`
  return question(f, { situation: 'weakened_check', problem: work.problem }, weakenedWords(f, where, choice))
}

const isRefused = ({ state, answer }: Question): boolean => state === 'answered' && answer?.choice === 'reject'

// The answer to this question that still counts. null: there is none.
export const answerTo = (h: PrHistory, situation: About, f: PrFacts): Answer | null =>
  h.questions.findLast((q) => q.state === 'answered' && q.situation === situation && isSameThing(q, f))?.answer ?? null

// How often the owner answered that a login or secret is missing for this.
export const answersAboutLogin = (h: PrHistory, problem: string): number =>
  h.questions.filter((q) => q.state === 'answered' && q.situation === 'missing_credentials' && q.problem === problem).length

// The answer to the question about this call.
export const answerToCall = (h: PrHistory, c: HardCall): Answer | null =>
  h.questions.findLast((q) => q.state === 'answered' && q.problem === c.problem && q.subject === c.subject)?.answer ?? null

// Whether the owner said no to exactly this before. Then it is never asked again.
export const wasRefused = (h: PrHistory, n: NewQuestion, f: PrFacts): boolean =>
  h.questions.some((q) =>
    q.answer?.choice === 'reject' &&
    q.situation === n.situation &&
    q.problem === n.problem &&
    q.subject === n.subject &&
    isSameThing(q, f))

// After these, the PR goes on: it is handled as usual, or waits for the person who asked.
const REFUSAL_GOES_ON: readonly About[] = ['superseded_pr', 'question_from_person']
// These answers count for as long as the thing itself is the same. The others end when somebody pushes new commits.
const LASTING: readonly About[] = [...WITH_SUBJECT, IRREVERSIBLE]
export const isLasting = ({ situation }: Question): boolean => LASTING.includes(situation)

// A question that the owner said no to and that stops the PR.
export const refusal = (h: PrHistory, f: PrFacts): Question | undefined =>
  h.questions.find((q) =>
    isRefused(q) && !REFUSAL_GOES_ON.includes(q.situation) && (!isLasting(q) || isSameThing(q, f)))

// `asked` is the ID of the action that asked it. A short ID, because the owner has to type it.
const SHORT = 8
export const questionFrom = (asked: string, n: NewQuestion): Question => ({
  ...n, id: `q${asked.replace(/^.*-/, '').slice(0, SHORT)}`, state: 'open', answer: null,
})

const isExternal = ({ situation }: HardCall): boolean => situation === 'question_from_person' || situation === 'superseded_pr'

// The state of a call after the owner's answer. What others will see is still to be done, so such a call stays as it is.
const callAfter = (c: HardCall, a: Answer): HardCall => {
  const step = nextHardCallStep(c, 'ask-me', 0, a)
  if (step.do !== 'apply') return { ...c, state: 'closed' }
  const rounds = [...c.rounds.slice(0, -1), step.round]
  if (isExternal(c) && step.round.proceed !== false) return { ...c, rounds }
  const isStopped = c.situation === 'major_dependency_update' && step.round.proceed !== true
  return { ...c, rounds, state: isStopped ? 'blocked' : 'applied' }
}

const refusedAnswer = (q: Question, a: Answer): string | null => {
  if (q.state !== 'open') return `question ${q.id} is ${q.state}`
  if (a.choice === 'instead' && (a.text ?? '').trim() === '') return 'say what to do instead'
  if (a.choice === 'approve' && q.situation === 'question_from_person' && q.proposal === null)
    return 'there is no reply to approve; write one with instead'
  const rule = a.scope === 'always' ? ruleFrom(q, a, '', '') : null
  return rule !== null && 'refused' in rule ? rule.refused : null
}

type Answered = { readonly patch: Partial<PrHistory> } | { readonly refused: string }

// What an answer changes in the memory of the PR. The standing rule of an `always` is stored apart, from `ruleFrom`.
export const withAnswer = (h: PrHistory, id: string, a: Answer): Answered => {
  const q = h.questions.find((other) => other.id === id)
  if (q === undefined) return { refused: `there is no question ${id}` }
  const refused = refusedAnswer(q, a)
  if (refused !== null) return { refused }
  const held = h.work !== null && h.work.needsAnswer && h.work.problem === q.problem ? h.work : null
  const isKept = held !== null && a.choice === 'approve'
  const isAboutCall = (c: HardCall) => c.state === 'asked' && c.problem === q.problem && c.subject === q.subject
  // An approval alone, such as that a login is there now, decides nothing about the way to go on.
  const isDecision = a.choice === 'instead' || h.hardCalls.some(isAboutCall)
  const attempts = isDecision ? withDecision(h.attempts, q.problem) : h.attempts
  return {
    patch: {
      questions: h.questions.map((other) => (other === q ? { ...q, state: 'answered', answer: a } : other)),
      hardCalls: h.hardCalls.map((c) => (isAboutCall(c) ? callAfter(c, a) : c)),
      ...(held === null ? {} : { work: isKept ? { ...held, needsAnswer: false } : { ...held, state: 'dropped' as const } }),
      // The answer gives a new round. What is pushed now is its first attempt.
      attempts: a.choice === 'reject' ? h.attempts : withAttempts({ ...h, attempts }, q.problem, isKept ? 1 : 0),
    },
  }
}

const settingFor = (about: About): string =>
  about === 'weakened_check'
    ? 'a weakened check is always a question, and no rule or setting changes that'
    : `a rule cannot turn off a stop. To never be asked about this, set in config.toml: [always_stop] ${about} = false`

export const ruleId = (question: string): string => `rule-${question}`

export const ruleFrom = (
  q: Question,
  a: Answer,
  repo: string,
  day: string,
): StandingRule | { readonly refused: string } => {
  const { situation } = q
  if (!isSituation(situation)) return { refused: settingFor(situation) }
  if (a.mode === null) return { refused: 'a rule needs a mode: decide, second-opinion or ask-me' }
  const guidance = (a.text ?? '').trim()
  return {
    id: ruleId(q.id),
    repo,
    situation,
    mode: a.mode,
    guidance: guidance === '' ? null : guidance,
    date: day,
    question: q.id,
  }
}
