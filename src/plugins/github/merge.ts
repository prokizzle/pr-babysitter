// Merging, and turning auto-merge on and off. What GitHub says about the PR afterwards decides whether it
// is done, not what `gh` says: an answer can get lost.
import { z } from 'zod'
import type { ActResult, ForgeAction, PrRef } from '../../protocol/forge.js'
import { reasonOf, splitRepo, type Gh } from './gh.js'
import { time } from './overview.js'
import { DEQUEUE, MERGE_STATE } from './queries.js'

type Merge = Extract<ForgeAction, { readonly type: 'merge' }>

const pullRequest = z.object({
  id: z.string(),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  headRefOid: z.string(),
  isInMergeQueue: z.boolean(),
  autoMergeRequest: z.object({ enabledAt: time, enabledBy: z.object({ login: z.string() }).nullable() }).nullable(),
})
const answer = z.object({
  viewer: z.object({ login: z.string() }),
  repository: z.object({ pullRequest }),
})

export type MergeState = z.output<typeof pullRequest> & { readonly viewer: string }

export const readMergeState = async (gh: Gh, { repo, pr }: PrRef): Promise<MergeState> => {
  const { viewer, repository } = await gh.graphql(MERGE_STATE, { ...splitRepo(repo), number: pr }, answer)
  return { ...repository.pullRequest, viewer: viewer.login }
}

export const done = (detail: string, armedAt: number | null = null): ActResult => ({ done: true, detail, armedAt })
export const notDone = (detail: string): ActResult => ({ done: false, detail, armedAt: null })

const HOW: Readonly<Record<Merge['how'], readonly string[]>> = {
  now: [],
  admin: ['--admin'],
  when_allowed: ['--auto'],
}

// null: GitHub neither merged the PR nor will do so by itself.
const outcome = (s: MergeState, how: Merge['how']): ActResult | null => {
  if (s.state === 'MERGED') return done('the PR is merged')
  if (s.state === 'CLOSED') return null
  if (s.isInMergeQueue) return done('the PR is in the merge queue')
  if (how !== 'when_allowed' || s.autoMergeRequest === null) return null
  const { enabledAt, enabledBy } = s.autoMergeRequest
  // Another person's arming has a meaning of its own, so the program must not take it for its own.
  return enabledBy?.login === s.viewer
    ? done('auto-merge is on', enabledAt)
    : done(`auto-merge was already turned on by ${enabledBy?.login ?? 'somebody else'}`)
}

// With a merge queue, `gh pr merge` turns auto-merge on also without `--auto`. Its time must be kept whatever was
// asked for, or the program's own arming would later look like one by the owner.
const armedSince = (before: MergeState, s: MergeState): number | null => {
  if (s.state !== 'OPEN' || s.autoMergeRequest === null) return null
  const { enabledAt, enabledBy } = s.autoMergeRequest
  return enabledBy?.login === s.viewer && enabledAt !== before.autoMergeRequest?.enabledAt ? enabledAt : null
}

const complaintOf = async (command: Promise<unknown>): Promise<string | null> => {
  try {
    await command
    return null
  } catch (error) {
    return reasonOf(error)
  }
}

const target = ({ repo, pr }: PrRef): readonly string[] => ['pr', 'merge', String(pr), '--repo', repo]
const disableAuto = (gh: Gh, ref: PrRef): Promise<string | null> =>
  complaintOf(gh.command([...target(ref), '--disable-auto']))

// Nobody asked for auto-merge here, so it must not stay on until the next pass: the Mac can sleep by then. If it may
// still be on, its time goes back, so that the program knows it as its own and can turn it off later.
const turnOffAgain = async (gh: Gh, ref: PrRef, how: Merge['how'], armedAt: number): Promise<ActResult> => {
  const mayBeOn = (why: string): ActResult => ({
    done: false,
    detail: `GitHub does not allow the merge yet, and auto-merge may still be on: ${why}`,
    armedAt,
  })
  const complaint = await disableAuto(gh, ref)
  try {
    const now = await readMergeState(gh, ref)
    const isStillOn = now.state === 'OPEN' && now.autoMergeRequest?.enabledAt === armedAt
    if (isStillOn && !now.isInMergeQueue) return mayBeOn(complaint ?? 'GitHub did not turn it off')
    const result = outcome(now, how) ?? notDone('GitHub does not allow the merge yet')
    return isStillOn ? { ...result, armedAt } : result
  } catch (error) {
    return mayBeOn(reasonOf(error))
  }
}

export const merge = async (gh: Gh, ref: PrRef, { how, method, sha }: Merge): Promise<ActResult> => {
  const before = await readMergeState(gh, ref)
  if (before.state === 'CLOSED') return notDone('the PR is closed')
  // Also if auto-merge is on already: it would merge a commit that the program did not look at.
  if (before.state === 'OPEN' && before.headRefOid !== sha)
    return notDone(`the PR is at ${before.headRefOid}, not at ${sha}`)
  const already = outcome(before, how)
  if (already !== null) return already
  const complaint = await complaintOf(
    gh.command([...target(ref), `--${method}`, '--match-head-commit', sha, ...HOW[how]]),
  )
  const after = await readMergeState(gh, ref)
  const armedAt = armedSince(before, after)
  if (armedAt !== null)
    return how === 'when_allowed' || after.isInMergeQueue
      ? done('auto-merge is on', armedAt)
      : turnOffAgain(gh, ref, how, armedAt)
  return outcome(after, how) ?? notDone(complaint ?? 'GitHub did not merge the PR')
}

const isArmed = (s: MergeState): boolean =>
  s.state === 'OPEN' && (s.isInMergeQueue || s.autoMergeRequest !== null)

export const disarm = async (gh: Gh, ref: PrRef): Promise<ActResult> => {
  const before = await readMergeState(gh, ref)
  if (!isArmed(before)) return done('auto-merge is off')
  const complaint = await (before.isInMergeQueue
    ? complaintOf(gh.graphql(DEQUEUE, { id: before.id }, z.unknown()))
    : disableAuto(gh, ref))
  return isArmed(await readMergeState(gh, ref))
    ? notDone(complaint ?? 'GitHub did not turn auto-merge off')
    : done('auto-merge is off')
}
