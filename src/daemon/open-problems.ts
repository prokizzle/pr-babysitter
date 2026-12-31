// What is wrong now, for the status and the daily summary. A notice of it comes only once.
import { usesFor } from '../core/agent-use.js'
import type { JournalEvent } from '../core/history.js'
import type { OpenProblem } from '../core/status.js'
import type { Journal } from '../journal/journal.js'
import { agentOfKey, isStillWrong, NONE_USABLE, type Now } from './agent-problems.js'
import { agentsInUse, type AgentTarget } from './agents.js'
import type { ConfigStore } from './config-store.js'
import { keyOf, openEvents } from './problems.js'

export interface Needs extends Now {
  // Whether an agent runs for a PR, or is to try again.
  readonly isWanted: boolean
  // Whether no agent that may do the work can be used, as far as anybody knows.
  readonly isNoneUsable: boolean
}

/** Those of the program and of the repos that are watched. A repo that was removed can leave one open for good. */
export const problemsNow = (journal: Journal, config: Pick<ConfigStore, 'current'>, now: Needs): readonly OpenProblem[] => {
  const { repos, owner } = config.current()
  const names = ['', ...repos.map((r) => r.repo)]
  const inUse = agentsInUse(owner.global)
  const open = openEvents(journal, (repo) => names.includes(repo))
  const own = open.filter((e) => e.repo === '').map((e) => keyOf(e) ?? '')
  // What is wrong with an automatic one is told only in the problem of all of them.
  const isInDoubt = ({ name, use }: AgentTarget): boolean =>
    own.some((key) => agentOfKey(key)?.name === name) || (use === 'auto' && own.includes(NONE_USABLE))
  // A PR that wants an agent has none as long as each one that can do any job has a problem. If one of them has none,
  // it does the work.
  const hasNone = now.isWanted && inUse.filter((a) => usesFor(a.use) === 'everything').every(isInDoubt)
  const isWaiting = now.isWaiting || hasNone
  // Nobody looks again at an agent that was turned off.
  const matters = (e: JournalEvent): boolean => {
    const key = keyOf(e) ?? ''
    // A login that ended during a run can be good again, and only a job would show it.
    if (key === NONE_USABLE) return inUse.some((a) => a.use === 'auto') && (isWaiting || now.isNoneUsable)
    const agent = agentOfKey(key)
    if (agent === null) return true
    const target = inUse.find((a) => a.name === agent.name)
    // It was told while the owner still named the agent.
    if (target === undefined || (target.use === 'auto' && agent.about !== 'service')) return false
    return isStillWrong(journal, e, agent, { at: now.at, isWaiting })
  }
  return open
    .filter((e) => e.repo !== '' || matters(e))
    .map(({ repo, pr, reason, at }) => ({ repo, pr, reason, since: at }))
}
