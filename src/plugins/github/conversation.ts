// Everything that was said on a PR: reviews, comments and threads. The three belong together, because
// a reply in a thread also shows up as a review of its own.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Actor, Comment, Read, Review, Thread } from '../../protocol/forge.js'
import { restActor } from './actors.js'
import { allPages, attempt, GhError, pageOf, splitRepo, type Gh } from './gh.js'
import { markerIn } from './marker.js'
import { time } from './overview.js'
import { THREADS } from './queries.js'

const id = z.int()
const text = z.string()
// The body can be null in old data.
const body = text.nullable().transform((b) => b ?? '')

const VOTES = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes_requested',
  COMMENTED: 'commented',
  // It no longer counts as a vote, but its words stay.
  DISMISSED: 'commented',
} as const

// A draft of the viewer. Nobody else sees it, so it was not said yet.
const draft = z.object({ id, state: z.literal('PENDING') })
const sentReview = z.object({
  id,
  user: restActor,
  body,
  state: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']),
  commit_id: text.nullable(),
  submitted_at: time,
})
type SentReview = z.output<typeof sentReview>

const commentFields = { id, user: restActor, body, created_at: time, updated_at: text }
const plainComment = z.object(commentFields)
const inlineComment = z.object({
  ...commentFields,
  pull_request_review_id: id.nullable(),
  in_reply_to_id: id.nullish(),
})
type Inline = z.output<typeof inlineComment>

const thread = z.object({
  id: text,
  isResolved: z.boolean(),
  path: text.nullable(),
  line: id.nullable(),
  comments: z.object({ nodes: z.array(z.object({ fullDatabaseId: text, state: text })).min(1) }),
})
type RawThread = z.output<typeof thread>
const threadsOfPr = z.object({
  repository: z.object({ pullRequest: z.object({ reviewThreads: pageOf(thread) }) }),
})

interface Said {
  readonly reviews: readonly SentReview[]
  readonly inline: readonly Inline[]
}

const readReviews = async (gh: Gh, path: string) => {
  const all = await gh.list(`${path}/reviews?per_page=100`, z.discriminatedUnion('state', [draft, sentReview]))
  return {
    sent: all.filter((r) => r.state !== 'PENDING'),
    drafts: new Set(all.filter((r) => r.state === 'PENDING').map((r) => r.id)),
  }
}

const readSaid = async (gh: Gh, path: string): Promise<Said> => {
  const [{ sent, drafts }, inline] = await Promise.all([
    readReviews(gh, path),
    gh.list(`${path}/comments?per_page=100`, inlineComment),
  ])
  return { reviews: sent, inline: inline.filter((c) => !drafts.has(c.pull_request_review_id ?? -1)) }
}

const isByViewer = (author: Actor, viewer: string): boolean => author.login === viewer
const markerOf = (author: Actor, words: string, viewer: string): string | null =>
  isByViewer(author, viewer) ? markerIn(words) : null

// GitHub makes a comment-only review for each reply in a thread. The program replies as the owner, so
// such a review would look like the owner's answer to a review request.
const isOnlyOurReply = (r: SentReview, inline: readonly Inline[], viewer: string): boolean =>
  r.state === 'COMMENTED' &&
  r.body.trim() === '' &&
  isByViewer(r.user, viewer) &&
  inline
    .filter((c) => c.pull_request_review_id === r.id)
    .every((c) => markerOf(c.user, c.body, viewer) !== null)

const toReviews = ({ reviews, inline }: Said, viewer: string): readonly Review[] =>
  reviews
    .filter((r) => !isOnlyOurReply(r, inline, viewer))
    .map((r) => ({
      id: `review-${r.id}`,
      author: r.user,
      vote: VOTES[r.state],
      sha: r.commit_id ?? '',
      at: r.submitted_at,
    }))

const idOfInline = (c: Inline): string => `inline-${c.id}`
const rootOf = (c: Inline): number => c.in_reply_to_id ?? c.id

const groupThreads = (raw: readonly RawThread[], inline: readonly Inline[]): readonly Thread[] =>
  raw
    .filter((t) => t.comments.nodes[0]?.state !== 'PENDING')
    .map((t) => {
      const first = inline.find((c) => String(c.id) === t.comments.nodes[0]?.fullDatabaseId)
      if (first === undefined) throw new GhError(`the comments of thread ${t.id} are missing`)
      const comments = inline
        .filter((c) => rootOf(c) === rootOf(first))
        .toSorted((a, b) => a.created_at - b.created_at || a.id - b.id)
      return { id: t.id, resolved: t.isResolved, path: t.path, line: t.line, comments: comments.map(idOfInline) }
    })

// The two come from separate reads. A comment that no thread has could be in one that is still open.
const toThreads = (raw: readonly RawThread[], inline: readonly Inline[]): readonly Thread[] => {
  const threads = groupThreads(raw, inline)
  const inThread = new Set(threads.flatMap((t) => t.comments))
  const alone = inline.map(idOfInline).find((id) => !inThread.has(id))
  if (alone !== undefined) throw new GhError(`the thread of comment ${alone} is missing`)
  return threads
}

const toComments = (
  { reviews, inline }: Said,
  plain: readonly z.output<typeof plainComment>[],
  threads: Read<readonly Thread[]>,
  viewer: string,
): readonly Comment[] => {
  const sentAt = new Map(reviews.map((r) => [r.id, r.submitted_at]))
  const threadOf = new Map((threads.ok ? threads.value : []).flatMap((t) => t.comments.map((c) => [c, t.id] as const)))
  const comment = (from: string, c: { readonly user: Actor; readonly body: string }) => ({
    id: from,
    author: c.user,
    body: c.body,
    threadId: threadOf.get(from) ?? null,
    markerId: markerOf(c.user, c.body, viewer),
  })
  return [
    ...plain.map((c) => ({ ...comment(`issue-${c.id}`, c), at: c.created_at, version: c.updated_at })),
    ...reviews
      .filter((r) => r.body.trim() !== '')
      .map((r) => ({
        ...comment(`review-${r.id}`, r),
        // The program writes no reviews, so a mark in one was copied.
        markerId: null,
        at: r.submitted_at,
        // GitHub does not tell when a review text was edited.
        version: createHash('sha256').update(r.body).digest('hex'),
      })),
    ...inline.map((c) => ({
      ...comment(idOfInline(c), c),
      // GitHub gives the time of the draft, which can be long before anybody could read it.
      at: Math.max(c.created_at, sentAt.get(c.pull_request_review_id ?? -1) ?? 0),
      version: c.updated_at,
    })),
  ].toSorted((a, b) => a.at - b.at)
}

const readThreads = (gh: Gh, repo: string, pr: number): Promise<readonly RawThread[]> =>
  allPages(async (after) => {
    const answer = await gh.graphql(THREADS, { ...splitRepo(repo), number: pr, after }, threadsOfPr)
    return answer.repository.pullRequest.reviewThreads
  })

export interface Conversation {
  readonly reviews: Read<readonly Review[]>
  readonly threads: Read<readonly Thread[]>
  readonly comments: Read<readonly Comment[]>
}

export const readConversation = async (
  gh: Gh,
  repo: string,
  pr: number,
  viewer: string,
): Promise<Conversation> => {
  const [said, plain, raw] = await Promise.all([
    attempt(readSaid(gh, `repos/${repo}/pulls/${pr}`)),
    attempt(gh.list(`repos/${repo}/issues/${pr}/comments?per_page=100`, plainComment)),
    attempt(readThreads(gh, repo, pr)),
  ])
  if (!said.ok) return { reviews: said, threads: said, comments: said }
  const threads = raw.ok ? await attempt(async () => toThreads(raw.value, said.value.inline)) : raw
  return {
    reviews: { ok: true, value: toReviews(said.value, viewer) },
    threads,
    comments: plain.ok ? { ok: true, value: toComments(said.value, plain.value, threads, viewer) } : plain,
  }
}
