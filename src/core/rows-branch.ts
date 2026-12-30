// Row 14 of the table in decide.ts: what is left to do on the branch of a PR.
import { loginStop, planChange } from './changes.js'
import { block, bringUpToDate, forge, job, wait, type AgentRow, type Context, type Decision, type PassedOver } from './decision.js'
import { diagnosisOf, factsOfCheck, failedChecks, outageDelay, outageKey, problemOfCheck, type Diagnosis, type FailedCheck } from './diagnosis.js'
import type { Comment } from './facts.js'
import { decisionsFor } from './hard-calls.js'
import { openBotComments } from './people.js'
import { attemptsAt, commentIdsOf, commentsProblem, conflictProblem, hasAttemptsLeft } from './problem.js'
import { answersAboutLogin } from './questions.js'
import { changesToMake, hasConflict, hasFailedCheck, lastRefresh } from './work.js'

type Result = Decision | PassedOver | null

// What there is to do, in this order. null: nothing.
const whatIsLeft = ({ i }: Context): string | null => {
  if (hasConflict(i)) return `for conflicts with ${i.facts.baseBranch}`
  const [change] = changesToMake(i)
  if (change !== undefined) return `for a change by ${change.author.login}`
  const [comment] = openBotComments(i.facts, i.known)
  if (comment !== undefined) return `for a comment by ${comment.author.login}`
  return hasFailedCheck(i) ? 'for a failed check' : null
}

const conflict = (c: Context, what: string): Result => {
  const last = lastRefresh(c.i)
  if (last === null) return bringUpToDate(c.i, `has conflicts with ${c.i.facts.baseBranch}`)
  if (last.stopped === null) return block(`the forge sees conflicts with ${c.i.facts.baseBranch}, and a rebase did not solve them: ${last.detail}`)
  const facts = `Bringing the PR up to date with ${c.i.facts.baseBranch} stopped at conflicts in ${last.stopped.files.join(', ')}.`
  return planChange(c, { problem: conflictProblem(last.stopped.at), situation: 'semantic_conflict', facts, what, structure: null, isOpen: false })
}

// One job for all of them. Those that somebody decided about keep their own, or the decision would not be found.
const together = ({ i: { history } }: Context, comments: readonly Comment[]): readonly Comment[] => {
  const open = comments.map((c) => c.id)
  const decided = history.hardCalls
    .filter((c) => c.state === 'applied')
    .map((c) => commentIdsOf(c.problem))
    .find((ids) => ids.length > 0 && ids.every((id) => open.includes(id)))
  return decided === undefined ? comments : comments.filter((c) => decided.includes(c.id))
}

const requested = (c: Context, all: readonly Comment[], what: string): Result => {
  const comments = together(c, all)
  const problem = commentsProblem(comments.map((m) => m.id))
  const facts = comments.map((m) => `${m.author.login} wrote: "${m.body}"`).join('\n')
  return planChange(c, { problem, situation: 'product_decision', facts, what, structure: null, isOpen: false })
}

// Only a check whose log was read comes here, and a log belongs to a run.
const runAgain = ({ runId, attempt }: FailedCheck, why: string): Decision =>
  forge({ type: 'rerun_failed', runId: String(runId), attempt: attempt ?? 1 }, why)

const outage = ({ i }: Context, check: FailedCheck, d: Diagnosis): Decision => {
  const due = d.at + outageDelay(attemptsAt(i.history, outageKey(check.name)))
  return due > i.now ? wait(`a service that ${check.name} needs: ${d.failure}`, due) : runAgain(check, `a service was down for ${check.name}`)
}

// null: the owner said how to do without it.
const missingLogin = ({ i }: Context, check: FailedCheck, d: Diagnosis, problem: string): Decision | null => {
  if (decisionsFor(i.history, problem).length > 0) return null
  const isAdded = answersAboutLogin(i.history, problem) > 0 && attemptsAt(i.history, problem) === 0
  return isAdded
    ? runAgain(check, `the login that ${check.name} needs is there now`)
    : loginStop(i, problem, d.failure, `run the check ${check.name} again`)
}

const failedCheck = (c: Context, what: string): Result => {
  const { history } = c.i
  const [check] = failedChecks(c.i.facts)
  // It is not in the list yet, or its run goes on. The gate stops the PR.
  if (check === undefined) return null
  const known = diagnosisOf(history, check)
  if ('look' in known) return job(c, known.look, what)
  const { diagnosis: d } = known
  if (d.kind === 'outage') return outage(c, check, d)
  const problem = problemOfCheck(check, d)
  const login = d.kind === 'credentials' ? missingLogin(c, check, d, problem) : null
  if (login !== null) return login
  if (d.flake && hasAttemptsLeft(history, problem)) return runAgain(check, `${check.name} fails only sometimes`)
  const structure = d.needsRefactor ? d.cause : null
  return planChange(c, { problem, situation: 'undiagnosed_ci', facts: factsOfCheck(check, d), what, structure, isOpen: d.kind === 'unknown' })
}

// Row 14
export const branchWork: AgentRow = (c) => {
  const { facts, known } = c.i
  // A change could be for a thread that is resolved. The gate stops the PR.
  if (!facts.threads.ok) return null
  const what = whatIsLeft(c)
  if (what === null) return null
  // The work of an agent would be lost.
  if (!facts.canPush) return block(`needs a commit ${what}, but its branch cannot be pushed to`)
  if (hasConflict(c.i)) return conflict(c, what)
  const changes = changesToMake(c.i)
  if (changes.length > 0) return requested(c, changes, what)
  const comments = openBotComments(facts, known)
  return comments.length > 0 ? requested(c, comments, what) : failedCheck(c, what)
}
