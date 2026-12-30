// Rows 9, 11, 12 and 17 of the table in decide.ts: hard calls, and questions to the owner.
import { changeRequest } from './changes.js'
import {
  ask,
  block,
  bringUpToDate,
  failureOf,
  forge,
  job,
  wait,
  waitForPerson,
  type AgentRow,
  type Context,
  type DecideInput,
  type Decision,
  type PassedOver,
  type Row,
} from './decision.js'
import { assessedIrreversible, assessmentKey, assessmentReason, irreversibleLines } from './gate-input.js'
import {
  activeCall,
  checkJob,
  decideJob,
  majorSubject,
  needsCode,
  newCall,
  nextHardCallStep,
  questionSubject,
  updatesIn,
  type HardCallStep,
} from './hard-calls.js'
import type { HardCall, Question, Round } from './history.js'
import { touchesRiskyPlace } from './irreversible.js'
import { openQuestions } from './people.js'
import { attemptsAt, conflictProblem, hasAttemptsLeft, isConflict, roomForChanges, tooManyChanges } from './problem.js'
import {
  answerTo,
  answerToCall,
  callQuestion,
  IRREVERSIBLE,
  irreversibleQuestion,
  isLasting,
  refusal,
} from './questions.js'
import { isPusherUnknown } from './settle.js'
import { lastRefresh } from './work.js'

// Row 9
export const openQuestion: Row = ({ i: { history } }) => {
  const question = history.questions.find((q) => q.state === 'open')
  return question === undefined ? null : waitForPerson(`the owner to answer question ${question.id}`)
}

const stepOf = ({ history, settings }: DecideInput, call: HardCall): HardCallStep => {
  // An answer that needs no code is carried out here. The others are in the state of the call already.
  const answer = call.state === 'asked' && !needsCode(call.situation) ? answerToCall(history, call) : null
  return nextHardCallStep(call, settings.modes[call.situation].mode, settings.secondOpinionRetries, answer)
}

type Asking = Extract<HardCallStep, { do: 'prepare_and_ask' }>

// The owner answers faster if the code is there. null: it cannot be made, so the choice alone has to do.
const prepare = (c: Context, call: HardCall, choice: string): Decision | PassedOver | null => {
  const { history } = c.i
  const isAboutConflict = isConflict(call.problem)
  const last = lastRefresh(c.i)
  if (isAboutConflict && last !== null && last.stopped === null) return null
  // git can have gone on to a later commit since. That one has its own attempts.
  const problem = isAboutConflict && last?.stopped != null ? conflictProblem(last.stopped.at) : call.problem
  // Nobody has decided yet, so the answer has to come first if there were too many changes.
  if (!hasAttemptsLeft(history, problem) || roomForChanges(history, problem) !== 'yes') return null
  if (isAboutConflict && last === null) return bringUpToDate(c.i, 'its conflicts are solved as proposed, for the owner to look at')
  return job(c, changeRequest(c.i, problem, call.facts, [choice]), 'to prepare a change for the owner')
}

const prepareOrAsk = (c: Context, call: HardCall, step: Asking): Decision | PassedOver => {
  const { facts } = c.i
  if (needsCode(call.situation)) {
    if (!facts.canPush)
      return block(`needs a commit for a hard call (${call.situation}), but its branch cannot be pushed to`)
    const prepared = prepare(c, call, step.round.choice)
    if (prepared !== null) return prepared
  }
  return ask(c.i, callQuestion(facts, call, step.round, step.why, false))
}

const commentOf = ({ facts }: DecideInput, subject: string | null): string | undefined =>
  facts.comments.ok ? facts.comments.value.find((c) => questionSubject(c.id, c.version) === subject)?.id : undefined

const carryOut = (i: DecideInput, call: HardCall, { choice, proceed }: Round): Decision => {
  // Any other choice about such a PR changes only what is remembered.
  if (call.situation === 'superseded_pr' && proceed === true) {
    const why = `#${call.subject} replaces this PR`
    return forge({ type: 'close', text: `${why}, so it is closed.` }, why)
  }
  const commentId = commentOf(i, call.subject)
  return call.situation === 'question_from_person' && commentId !== undefined
    ? forge({ type: 'reply', commentId, text: choice, resolve: false }, 'the question has an answer')
    : wait('its hard call to be stored', i.now)
}

const nextIn = (c: Context, call: HardCall): Decision | PassedOver => {
  const step = stepOf(c.i, call)
  const why = `for a hard call: ${call.situation}`
  switch (step.do) {
    case 'decide':
      return job(c, decideJob(call, c.i.settings, step.objection), why)
    case 'check':
      return job(c, checkJob(call, c.i.settings), why)
    case 'prepare_and_ask':
      return prepareOrAsk(c, call, step)
    case 'block':
      return block(step.why)
    case 'apply':
      return carryOut(c.i, call, step.round)
  }
}

// Row 11
export const activeHardCall: AgentRow = (c) => {
  const call = activeCall(c.i.history)
  return call === undefined ? null : nextIn(c, call)
}

const openPersonsQuestion = ({ facts, known, history }: DecideInput): HardCall | null => {
  if (!facts.comments.ok) return null
  const comments = facts.comments.value
  const asked = openQuestions(facts, known).flatMap((w) =>
    comments.filter((c) => c.id === w.commentId).map((c) => ({ ...w, subject: questionSubject(c.id, c.version) })))
  // If the owner wants no answer posted, the PR waits until a person gives one.
  const isRefused = (subject: string) =>
    history.questions.some((o) => o.subject === subject && o.answer?.choice === 'reject')
  const next = asked.find((q) => !isRefused(q.subject))
  if (next === undefined) return null
  return newCall(history, {
    situation: 'question_from_person',
    subject: next.subject,
    problem: `question_from_person ${next.commentId}`,
    facts: `${next.by} asked: "${next.quote}"`,
  })
}

const major = (c: Context): HardCall | null => {
  const { facts, history } = c.i
  if (failureOf(c, 'dependency_approval') === undefined || !facts.dependencyUpdate.ok) return null
  const version = (v: string | null) => v ?? 'an unknown version'
  const changes = updatesIn(facts).map((d) => `${d.name} from ${version(d.from)} to ${version(d.to)}`)
  return newCall(history, {
    situation: 'major_dependency_update',
    subject: majorSubject(facts),
    problem: 'major_dependency_update',
    facts: changes.length > 0 ? `It updates ${changes.join(', ')}` : 'What it updates could not be read',
  })
}

// Whether the PR is to stay open although another one says that it replaces it.
const staysOpen = ({ facts, history }: DecideInput): boolean => {
  const subject = String(facts.supersededBy)
  return history.hardCalls.some((c) =>
    c.situation === 'superseded_pr' && c.subject === subject && c.state === 'applied')
}

const superseded = (i: DecideInput): HardCall | null => {
  const { supersededBy } = i.facts
  if (supersededBy === null || staysOpen(i)) return null
  return newCall(i.history, {
    situation: 'superseded_pr',
    subject: String(supersededBy),
    problem: 'superseded_pr',
    facts: `#${supersededBy} says that it replaces this PR`,
  })
}

const refusedWhy = ({ history, facts }: DecideInput, refused: Question): string => {
  const no = `the owner said no in question ${refused.id} (${refused.situation.replaceAll('_', ' ')})`
  // The owner may have pushed to end it, and would not see why that did not help.
  return !isLasting(refused) && isPusherUnknown(history, facts)
    ? `${no}. It is not known yet who pushed the newest commits, so they do not end that no`
    : no
}

// Row 12. After row 7, a missing permission can only be the one for a major update.
export const newHardCall: AgentRow = (c) => {
  const refused = refusal(c.i.history, c.i.facts)
  if (refused !== undefined) return block(refusedWhy(c.i, refused))
  const call = major(c) ?? openPersonsQuestion(c.i) ?? superseded(c.i)
  return call === null ? null : nextIn(c, call)
}

const needsAssessment = ({ facts, settings, history, allowedIrreversible }: DecideInput): boolean =>
  settings.alwaysStop.irreversible_change &&
  !allowedIrreversible &&
  facts.files.ok &&
  touchesRiskyPlace(facts.files.value) &&
  irreversibleLines(facts).length === 0 &&
  assessedIrreversible(facts, history) === null

const whatIsLost = ({ facts, history }: DecideInput): readonly string[] => {
  const found = irreversibleLines(facts)
  return found.length > 0 ? found.map(({ path, line }) => `In ${path}: ${line}`) : [assessmentReason(facts, history)]
}

const irreversible = (c: Context): Decision | PassedOver => {
  const { facts, history, settings } = c.i
  // An answer would change nothing.
  if (settings.merge === 'never') return waitForPerson('the owner to merge it: a change in it cannot be undone', null, 'merge-ready')
  const what = whatIsLost(c.i)
  const answer = answerTo(history, IRREVERSIBLE, facts)
  if (answer?.choice !== 'instead') return ask(c.i, irreversibleQuestion(facts, what))
  const room = roomForChanges(history, IRREVERSIBLE)
  if (room === 'no') return block(tooManyChanges(history))
  if (room === 'decide') return ask(c.i, irreversibleQuestion(facts, [`It is still there: ${tooManyChanges(history)}`, ...what]))
  return hasAttemptsLeft(history, IRREVERSIBLE)
    ? job(c, changeRequest(c.i, IRREVERSIBLE, what.join('\n'), [answer.text ?? '']), 'to change what cannot be undone')
    : block('contains a change that cannot be undone, and could not be changed as the owner said')
}

// Row 17. The owner is asked last, so that later fixes do not make the program ask again.
export const irreversibleChange: AgentRow = (c) => {
  const { facts, history } = c.i
  const isLast = c.passedOver === null && c.gate.every((g) => g.code === 'irreversible')
  if (!isLast) return null
  if (c.gate.length > 0) return irreversible(c)
  if (!needsAssessment(c.i)) return null
  const input = { patch: assessmentKey(facts) }
  return job(c, {
    kind: 'assess_irreversible',
    problem: IRREVERSIBLE,
    tier: 'cheap',
    input,
    vendor: 'any',
    attempt: attemptsAt(history, IRREVERSIBLE) + 1,
  }, 'to see whether a change can be undone')
}

// Why a PR may not merge that the gate does not know. The forge would merge it all the same while it is armed.
export const openDecision = (i: DecideInput): string | null => {
  const { history, facts } = i
  const question = history.questions.find((q) => q.state === 'open')
  if (question !== undefined) return `question ${question.id} is open`
  const call = activeCall(history) ?? superseded(i)
  if (call !== null) return `a hard call is open: ${call.situation}`
  if (refusal(history, facts) !== undefined) return 'the owner said no'
  return needsAssessment(i) ? 'nobody knows yet whether its change can be undone' : null
}
