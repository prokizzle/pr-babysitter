// What is wrong now, for the status and the daily summary. A notice of it comes only once.
import type { JournalEvent } from '../core/history.js'
import type { OpenProblem } from '../core/status.js'
import type { Journal } from '../journal/journal.js'
import { agentOfKey, isStillWrong, type Now } from './agent-problems.js'
import { agentsInUse } from './agents.js'
import type { ConfigStore } from './config-store.js'
import { keyOf, openEvents } from './problems.js'

/** Those of the program and of the repos that are watched. A repo that was removed can leave one open for good. */
export const problemsNow = (journal: Journal, config: Pick<ConfigStore, 'current'>, now: Now): readonly OpenProblem[] => {
  const { repos, owner } = config.current()
  const names = ['', ...repos.map((r) => r.repo)]
  const agents = agentsInUse(owner.global).map((a) => a.name)
  // Nobody looks again at an agent that was turned off.
  const matters = (e: JournalEvent): boolean => {
    const agent = agentOfKey(keyOf(e) ?? '')
    return agent === null || (agents.includes(agent.name) && isStillWrong(journal, e, agent, now))
  }
  return openEvents(journal, (repo) => names.includes(repo))
    .filter((e) => e.repo !== '' || matters(e))
    .map(({ repo, pr, reason, at }) => ({ repo, pr, reason, since: at }))
}
