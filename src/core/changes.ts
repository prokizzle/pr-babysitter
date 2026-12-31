// The requests for agents that write: what they are asked, how often, and when somebody has to decide first.
import type { JobRequest } from './actions.js'
import { ask, block, job, type Context, type DecideInput, type Decision, type PassedOver } from './decision.js'
import { gapsFor } from './diagnosis.js'
import type { PrHistory } from './history.js'
import { afterAttempts, changeJob, decideJob, decisionsFor, newCall } from './hard-calls.js'
import { credentialKey, earlierKey, keptAt, structureKey } from './kept.js'
import { openBotComments } from './people.js'
import { commentIdsOf, conflictProblem, roomForChanges, tooManyChanges } from './problem.js'
import { brief } from './question-text.js'
import { answersAboutLogin, credentialQuestion } from './questions.js'
import type { Situation } from './settings-schema.js'
import { changesToMake, lastRefresh } from './work.js'

// Only the words of people whose requests start work, and those of bots in open threads, ever reach an agent that writes.
const commentsFor = (i: DecideInput, problem: string) => {
  const ids = commentIdsOf(problem)
  return [...changesToMake(i), ...openBotComments(i.facts, i.known)].filter((c) => ids.includes(c.id)).map(({ id, version }) => ({ id, version }))
}

// A change with all that its agent has to know. What is known alone makes it, so the same request keeps its ID.
export const changeRequest = (i: DecideInput, problem: string, facts: string, decisions: readonly string[]): JobRequest => {
  const { history: h } = i
  const stopped = lastRefresh(i)?.stopped
  return {
    ...changeJob(h, problem, facts, decisions),
    input: {
      facts, decisions, earlier: keptAt(h, earlierKey(problem))?.why ?? null, comments: commentsFor(i, problem),
      conflicts: stopped && problem === conflictProblem(stopped.at) ? stopped.files : [],
      gaps: gapsFor(h, i.facts, problem),
    },
  }
}

// The strongest model changes the structure first. Then comes the fix, with a commit of its own.
const refactorFirst = (i: DecideInput, { problem, facts }: Wanted, structure: string): JobRequest => {
  const then = changeRequest(i, problem, `${facts}\nThe structure was changed before, because: ${structure}`, [])
  const why = `${facts}\nWhy the structure has to change first: ${structure}`
  return { ...then, kind: 'refactor', tier: 'strong', input: { facts: why, decisions: [], then } }
}

export interface Wanted {
  readonly problem: string
  // Which decision it needs if the tries are used up.
  readonly situation: Situation
  readonly facts: string
  readonly what: string
  // Why no small change can do it. null: nobody said so.
  readonly structure: string | null
  // Nobody knows what to change, so somebody has to decide before the first try.
  readonly isOpen: boolean
}

const hardCallFor = (c: Context, { situation, problem, facts }: Wanted, more: readonly string[]): Decision | PassedOver => {
  const { history, settings } = c.i
  const earlier = keptAt(history, earlierKey(problem))
  const call = newCall(history, {
    situation, problem, subject: null, facts: [facts, ...more, ...(earlier === null ? [] : [earlier.why])].join('\n'),
  })
  return job(c, decideJob(call, settings, null), `for a hard call: ${situation}`)
}

// The owner can choose not to be asked. `then` is what makes the program look again after the login was added.
export const loginStop = (i: DecideInput, problem: string, missing: string, then: string): Decision =>
  i.settings.alwaysStop.missing_credentials
    ? ask(i, credentialQuestion(i.facts, problem, missing))
    : block(`needs a login or secret that babysit does not have: ${brief(missing).replace(/[.\s]+$/, '')}. Add it, and ${then}`)

// What only the owner can end, such as a check command that breaks every try.
const whyBefore = (h: PrHistory, problem: string): string => {
  const earlier = keptAt(h, earlierKey(problem))
  return earlier === null ? '' : `. An earlier try ended with: ${brief(earlier.why)}`
}

export const planChange = (c: Context, w: Wanted): Decision | PassedOver => {
  const { history: h } = c.i
  const decisions = decisionsFor(h, w.problem)
  const isDecided = decisions.length > 0
  // An agent said so, and the owner has not answered since.
  const missing = keptAt(h, credentialKey(w.problem))
  if (missing !== null && missing.n === answersAboutLogin(h, w.problem)) return loginStop(c.i, w.problem, missing.why, 'push a commit')
  const structure = keptAt(h, structureKey(w.problem))?.why ?? w.structure
  const isRefactorDue = structure !== null && !isDecided
  // The fix after a refactor is a change of its own.
  const room = roomForChanges(h, w.problem, isRefactorDue ? 2 : 1)
  if (room === 'no') return block(tooManyChanges(h))
  if (room === 'decide')
    return hardCallFor(c, { ...w, situation: 'undiagnosed_ci' }, [`${tooManyChanges(h)}.`, ...decisions.map((d) => `This was decided before: ${d}`)])
  const next = w.isOpen && !isDecided ? 'hard_call' : afterAttempts(h, w.problem)
  if (next === 'block') return block(`two more tries after a decision did not help ${w.what}${whyBefore(h, w.problem)}`)
  if (next === 'hard_call') return hardCallFor(c, w, [])
  return job(c, isRefactorDue ? refactorFirst(c.i, w, structure) : changeRequest(c.i, w.problem, w.facts, decisions), w.what)
}
