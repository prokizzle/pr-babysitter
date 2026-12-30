// Whose code may run on the owner's Mac and be merged.
import { peopleWhoPushed } from './dependencies.js'
import type { PrFacts } from './facts.js'
import { latestVotes } from './people.js'
import type { RepoSettings } from './settings-schema.js'

export type Trust =
  | { readonly trusted: true }
  | { readonly trusted: false; readonly needs: string }

const isApproved = (f: PrFacts): boolean =>
  f.reviews.ok &&
  latestVotes(f.reviews.value, 'person').some(
    (r) => r.vote === 'approved' && r.sha === f.headSha && r.author.canWrite,
  )

// Whether the PR is trusted because of who made it. What cannot be known is not trusted.
const isTrustedByOrigin = (
  f: PrFacts,
  dependencyUpdates: RepoSettings['dependencyUpdates'],
  ourPushes: ReadonlySet<string>,
): boolean => {
  if (f.fromFork || !f.dependencyUpdate.ok) return false
  if (f.dependencyUpdate.value === null) return f.author.canWrite
  const people = peopleWhoPushed(f, ourPushes)
  if (!people.ok) return false
  if (people.value.length > 0) return people.value.every((p) => p.canWrite)
  return dependencyUpdates !== 'approve'
}

export const trust = (
  f: PrFacts,
  dependencyUpdates: RepoSettings['dependencyUpdates'],
  ourPushes: ReadonlySet<string>,
): Trust => {
  if (isTrustedByOrigin(f, dependencyUpdates, ourPushes) || isApproved(f)) return { trusted: true }
  const unread = f.reviews.ok ? '' : ` (could not read the reviews: ${f.reviews.reason})`
  return {
    trusted: false,
    needs: `an approval of ${f.headSha} by a person with write access${unread}`,
  }
}
