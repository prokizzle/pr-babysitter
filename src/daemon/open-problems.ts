// What is wrong now, for the status and the daily summary. A notice of it comes only once.
import type { OpenProblem } from '../core/status.js'
import type { Journal } from '../journal/journal.js'
import { agentOfKey } from './agent-choice.js'
import { agentsInUse } from './agents.js'
import type { ConfigStore } from './config-store.js'
import { keyOf, openEvents } from './problems.js'

/** Those of the program and of the repos that are watched. A repo that was removed can leave one open for good. */
export const problemsNow = (journal: Journal, config: Pick<ConfigStore, 'current'>): readonly OpenProblem[] => {
  const { repos, owner } = config.current()
  const names = ['', ...repos.map((r) => r.repo)]
  const agents = agentsInUse(owner.global).map((a) => a.name)
  // Nobody looks again at an agent that was turned off.
  const isOfOld = (key: string | null): boolean => {
    const agent = key === null ? null : agentOfKey(key)
    return agent !== null && !agents.includes(agent)
  }
  return openEvents(journal, (repo) => names.includes(repo))
    .filter((e) => e.repo !== '' || !isOfOld(keyOf(e)))
    .map(({ repo, pr, reason, at }) => ({ repo, pr, reason, since: at }))
}
