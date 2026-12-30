// Carries out one action. Each one first looks whether it was already done, because the program repeats an
// action if it does not know how it ended.
import { z } from 'zod'
import type { ActResult, ForgeAction, PrRef } from '../../protocol/forge.js'
import { restActor } from './actors.js'
import { readConversation, type Conversation } from './conversation.js'
import { GhError, type Gh } from './gh.js'
import { hasMarker, withMarker } from './marker.js'
import { disarm, done, merge, notDone, readMergeState } from './merge.js'
import { RESOLVE_THREAD, THREAD } from './queries.js'

type Action<T extends ForgeAction['type']> = Extract<ForgeAction, { readonly type: T }>

const threadAnswer = z.object({
  node: z
    .object({
      isResolved: z.boolean(),
      pullRequest: z.object({ number: z.int(), repository: z.object({ nameWithOwner: z.string() }) }),
    })
    .nullable(),
})
const resolvedAnswer = z.object({
  resolveReviewThread: z.object({ thread: z.object({ isResolved: z.literal(true) }) }),
})

const resolve = async (gh: Gh, { repo, pr }: PrRef, id: string): Promise<ActResult> => {
  const { node } = await gh.graphql(THREAD, { id }, threadAnswer)
  const isOfPr =
    node?.pullRequest.number === pr && node.pullRequest.repository.nameWithOwner.toLowerCase() === repo.toLowerCase()
  if (node === null || !isOfPr) return notDone(`there is no thread ${id} on PR ${pr}`)
  if (node.isResolved) return done('the thread is resolved')
  await gh.graphql(RESOLVE_THREAD, { id }, resolvedAnswer)
  return done('the thread is resolved')
}

const pullPath = ({ repo, pr }: PrRef): string => `repos/${repo}/pulls/${pr}`
const commentsPath = ({ repo, pr }: PrRef): string => `repos/${repo}/issues/${pr}/comments`

// Everything has to be read. Otherwise the program could say the same thing twice.
const readAll = async (gh: Gh, { repo, pr }: PrRef, viewer: string) => {
  const { comments, threads }: Conversation = await readConversation(gh, repo, pr, viewer)
  if (!comments.ok) throw new GhError(comments.reason)
  if (!threads.ok) throw new GhError(threads.reason)
  return { comments: comments.value, threads: threads.value }
}

const reply = async (gh: Gh, ref: PrRef, actionId: string, a: Action<'reply'>): Promise<ActResult> => {
  const body = withMarker(a.text, actionId)
  const { viewer } = await readMergeState(gh, ref)
  const { comments, threads } = await readAll(gh, ref, viewer)
  const target = comments.find((c) => c.id === a.commentId)
  if (target === undefined) return notDone(`the comment ${a.commentId} is gone`)
  const thread = threads.find((t) => t.id === target.threadId)
  if (!comments.some((c) => c.markerId === actionId)) {
    // GitHub takes a reply only to the first comment of a thread.
    const first = thread?.comments[0]?.replace(/^inline-/, '')
    const path = first === undefined ? commentsPath(ref) : `${pullPath(ref)}/comments/${first}/replies`
    await gh.send('POST', path, { body })
  }
  return a.resolve && thread !== undefined ? resolve(gh, ref, thread.id) : done('the reply is posted')
}

const review = z.object({ user: restActor, state: z.string() })

const dismissBotReview = async (gh: Gh, ref: PrRef, a: Action<'dismiss_bot_review'>): Promise<ActResult> => {
  const id = /^review-(\d+)$/.exec(a.reviewId)?.[1]
  if (id === undefined) return notDone(`${a.reviewId} is not a review`)
  const path = `${pullPath(ref)}/reviews/${id}`
  const { user, state } = (await gh.get(path, review)).value
  if (user.kind !== 'bot') return notDone(`the review is by a person, ${user.login}: only they can take it back`)
  if (state !== 'CHANGES_REQUESTED') return done('the review does not block')
  const { headRefOid } = await readMergeState(gh, ref)
  if (headRefOid !== a.sha) return notDone(`the PR is at ${headRefOid}, not at ${a.sha}`)
  await gh.send('PUT', `${path}/dismissals`, { message: `All review comments addressed in ${a.sha.slice(0, 7)}` })
  return done('the review is dismissed')
}

const run = z.object({ run_attempt: z.int(), status: z.string().nullable() })

const rerunFailed = async (gh: Gh, { repo }: PrRef, a: Action<'rerun_failed'>): Promise<ActResult> => {
  if (!/^\d+$/.test(a.runId)) return notDone(`"${a.runId}" is not the ID of a run`)
  const path = `repos/${repo}/actions/runs/${a.runId}`
  const { run_attempt: attempt, status } = (await gh.get(path, run)).value
  if (attempt !== a.attempt) return done(`the run is already at attempt ${attempt}`)
  if (status !== 'completed') return notDone('the run has not ended')
  await gh.send('POST', `${path}/rerun-failed-jobs`, {})
  return done('the failed jobs run again')
}

const close = async (gh: Gh, ref: PrRef, actionId: string, text: string): Promise<ActResult> => {
  const body = withMarker(text, actionId)
  const { state, viewer } = await readMergeState(gh, ref)
  if (state !== 'OPEN') return done(`the PR is ${state.toLowerCase()}`)
  const { comments } = await readAll(gh, ref, viewer)
  if (!comments.some((c) => c.markerId === actionId)) await gh.send('POST', commentsPath(ref), { body })
  await gh.send('PATCH', pullPath(ref), { state: 'closed' })
  return done('the PR is closed')
}

const noteScope = async (gh: Gh, ref: PrRef, actionId: string, text: string): Promise<ActResult> => {
  const note = withMarker(`## Scope expanded\n\n${text}`, actionId)
  const { value } = await gh.get(pullPath(ref), z.object({ body: z.string().nullable() }))
  const before = (value.body ?? '').trimEnd()
  if (hasMarker(before, actionId)) return done('the note is there')
  await gh.send('PATCH', pullPath(ref), { body: before === '' ? note : `${before}\n\n${note}` })
  return done('the note is added')
}

export const act = (
  gh: Gh,
  { actionId, action, ...ref }: PrRef & { readonly actionId: string; readonly action: ForgeAction },
): Promise<ActResult> => {
  switch (action.type) {
    case 'reply':
      return reply(gh, ref, actionId, action)
    case 'resolve':
      return resolve(gh, ref, action.threadId)
    case 'dismiss_bot_review':
      return dismissBotReview(gh, ref, action)
    case 'rerun_failed':
      return rerunFailed(gh, ref, action)
    case 'merge':
      return merge(gh, ref, action)
    case 'disarm':
      return disarm(gh, ref)
    case 'close':
      return close(gh, ref, actionId, action.text)
    case 'note_scope':
      return noteScope(gh, ref, actionId, action.text)
  }
}
