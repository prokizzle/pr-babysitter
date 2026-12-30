// Tells when the default branch of a repo starts to fail, and when it no longer does.
import type { Overview } from '../core/ports.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'

const [RED, GREEN] = ['default_branch.red', 'default_branch.green'] as const

export const noteHealth = (journal: Journal, clock: Clock, repo: string, health: Overview['health']): void => {
  if (health === null) return
  const tell = (type: string, reason: string) =>
    void journal.append({ at: clock.now(), repo, pr: null, type, actionId: null, reason, data: health })
  const last = journal.since(0, [RED, GREEN]).filter((e) => e.repo === repo).at(-1)
  if (health.red.length === 0) {
    // Without a run that is done, or while one still runs, nobody knows. Then it stays as it was.
    if (last?.type === RED && health.completed && !health.pending) tell(GREEN, `${health.branch} no longer fails`)
    return
  }
  if (last?.type === RED && JSON.stringify(last.data).includes(health.sha)) return
  tell(RED, `${health.branch} fails: ${health.red.map((r) => r.workflow).join(', ')}`)
}
