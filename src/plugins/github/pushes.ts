// Who pushed what to the PR's branch, and when. A commit's own date says nothing: an old commit that was
// pushed a minute ago is new.
import { z } from 'zod'
import type { Push } from '../../protocol/forge.js'
import { restActor } from './actors.js'
import { GhError, type Gh } from './gh.js'
import { time } from './overview.js'

const entry = z.object({
  after: z.string(),
  timestamp: time,
  activity_type: z.string(),
  actor: restActor,
})

export interface Pushes {
  readonly pushes: readonly Push[]
  readonly lastPushAt: number
}

// GitHub refuses this list for some repositories. `headRepo` is null for a deleted fork.
export const readPushes = async (
  gh: Gh,
  headRepo: string | null,
  branch: string,
  headSha: string,
): Promise<Pushes> => {
  if (headRepo === null) throw new GhError('the repository of the branch is gone')
  const path = `repos/${headRepo}/activity?ref=refs/heads/${encodeURIComponent(branch)}&per_page=100`
  const newestFirst = (await gh.list(path, entry)).toSorted((a, b) => b.timestamp - a.timestamp)
  // What came before belongs to an earlier branch of the same name.
  const created = newestFirst.findIndex((e) => e.activity_type === 'branch_creation')
  const ofBranch = (created === -1 ? newestFirst : newestFirst.slice(0, created + 1)).filter(
    (e) => e.activity_type !== 'branch_deletion',
  )
  const last = ofBranch.find((e) => e.after === headSha)
  if (last === undefined) throw new GhError('GitHub does not list the push of the latest commit')
  return { pushes: ofBranch.map((e) => ({ by: e.actor, sha: e.after })), lastPushAt: last.timestamp }
}
