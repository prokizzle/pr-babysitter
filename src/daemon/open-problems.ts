// What is wrong now, for the status and the daily summary. A notice of it comes only once.
import type { JournalEvent } from '../core/history.js'
import type { OpenProblem } from '../core/status.js'
import type { Journal } from '../journal/journal.js'
import { agentOfKey, isStillWrong, type Now } from './agent-problems.js'
import { agentsInUse } from './agents.js'
import type { ConfigStore } from './config-store.js'
import { keyOf, openEvents } from './problems.js'

export interface Needs extends Now {
  // Whether an agent runs for a PR, or is to try again.
  readonly isWanted: boolean
}

/** Those of the program and of the repos that are watched. A repo that was removed can leave one open for good. */
export const problemsNow = (journal: Journal, config: Pick<ConfigStore, 'current'>, now: Needs): readonly OpenProblem[] => {
  const { repos, owner } = config.current()
  const names = ['', ...repos.map((r) => r.repo)]
  const inUse = agentsInUse(owner.global)
  const agents = inUse.map((a) => a.name)
  const open = openEvents(journal, (repo) => names.includes(repo))
  const isInDoubt = (name: string): boolean => open.some((e) => e.repo === '' && agentOfKey(keyOf(e) ?? '')?.name === name)
  // A PR that wants an agent has none as long as each one that can do any job has a problem. If one of them has none,
  // it does the work.
  const hasNone = now.isWanted && inUse.filter((a) => a.use === 'everything').every((a) => isInDoubt(a.name))
  const isWaiting = now.isWaiting || hasNone
  // Nobody looks again at an agent that was turned off.
  const matters = (e: JournalEvent): boolean => {
    const agent = agentOfKey(keyOf(e) ?? '')
    return agent === null || (agents.includes(agent.name) && isStillWrong(journal, e, agent, { at: now.at, isWaiting }))
  }
  return open
    .filter((e) => e.repo !== '' || matters(e))
    .map(({ repo, pr, reason, at }) => ({ repo, pr, reason, since: at }))
}
