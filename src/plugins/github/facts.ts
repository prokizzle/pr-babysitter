// Everything about one PR. What the merge gate reads piece by piece carries its own failure. A failure of
// anything else is an error, so that no fact is a guess.
import type { Actor, Comment, PrFacts, PrRef, Push, Read, Review } from '../../protocol/forge.js'
import { readBasePr } from './base-branch.js'
import { readChecks } from './checks.js'
import { readConversation } from './conversation.js'
import { dependencyUpdate } from './dependency-bots.js'
import { readFiles, readPatchId } from './diff.js'
import { attempt, createGh, GhError } from './gh.js'
import { withMissingPatches } from './missing-patches.js'
import type { Environment } from './process.js'
import { ownFacts, readFreshness, readPullRequest } from './pull-request.js'
import { readPushes } from './pushes.js'
import { readRequests } from './requests.js'
import { createRights, type Rights } from './rights.js'
import { readSupersededBy } from './superseded.js'

// A bot's rights matter only if the PR is its own.
const personWithRights = async (a: Actor, canWrite: Rights): Promise<Actor> =>
  a.kind === 'person' ? { ...a, canWrite: await canWrite(a.login) } : a

const withRights = async <T extends Review | Comment>(
  read: Read<readonly T[]>,
  canWrite: Rights,
): Promise<Read<readonly T[]>> => {
  if (!read.ok) return read
  return attempt(Promise.all(
    read.value.map(async (item) => ({ ...item, author: await personWithRights(item.author, canWrite) })),
  ))
}

const pushesWithRights = async (pushes: readonly Push[], canWrite: Rights): Promise<Read<readonly Push[]>> =>
  attempt(Promise.all(pushes.map(async (p) => ({ ...p, by: await personWithRights(p.by, canWrite) }))))

export const readFacts = async (env: Environment, ref: PrRef, signal: AbortSignal): Promise<PrFacts> => {
  const { repo, pr } = ref
  const gh = createGh(env, signal)
  const canWrite = createRights(gh, repo)
  const { viewer, pull } = await readPullRequest(gh, repo, pr)
  const own = ownFacts(pull)
  const [checks, said, requested, files, pushed, patchId, supersededBy, basePr] = await Promise.all([
    attempt(readChecks(gh, repo, pr)),
    readConversation(gh, repo, pr, viewer),
    attempt(readRequests(gh, repo, pr, Date.parse(own.updatedAt))),
    attempt(readFiles(gh, repo, pr, pull.changedFiles).then((files) => withMissingPatches(env, ref, own, files, signal))),
    attempt(readPushes(gh, pull.headRepository?.nameWithOwner ?? null, own.headBranch, own.headSha)),
    readPatchId(gh, repo, pr, env, signal),
    readSupersededBy(gh, repo, pr, canWrite),
    readBasePr(gh, repo, pull),
  ])
  const facts = {
    ...own,
    author: { ...own.author, canWrite: await canWrite(own.author.login) },
    autoMerge: own.autoMerge && { ...own.autoMerge, by: await personWithRights(own.autoMerge.by, canWrite) },
    checks,
    reviews: await withRights(said.reviews, canWrite),
    threads: said.threads,
    comments: await withRights(said.comments, canWrite),
    requested,
    files,
    pushes: pushed.ok ? await pushesWithRights(pushed.value.pushes, canWrite) : pushed,
    lastPushAt: pushed.ok ? pushed.value.lastPushAt : null,
    patchId,
    supersededBy,
    basePr,
    dependencyUpdate: { ok: true, value: dependencyUpdate(pull) } as const,
  }
  const { headSha, behindBase } = await readFreshness(gh, repo, pr, own.headSha)
  if (headSha !== own.headSha) throw new GhError(`PR ${pr} changed while it was read`)
  return { ...facts, behindBase }
}
