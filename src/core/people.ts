// What people said on a PR, and what of it is still open.
import type { Actor, Comment, PrFacts, Reading, Review, Thread } from './facts.js'

export interface Known {
  readonly readings: readonly Reading[]
  // Marker IDs of the comments that the program wrote.
  readonly ours: ReadonlySet<string>
  // Comment ID to the version that was dealt with.
  readonly handled: ReadonlyMap<string, string>
  // Comment ID to the version of the question that the program's stored decision answered.
  readonly settledByProgram: ReadonlyMap<string, string>
  // Values of resolutionKey, written when the program resolves a thread.
  readonly resolvedOnce: ReadonlySet<string>
  readonly mergedPrs: ReadonlySet<number>
  readonly ourArmings: ReadonlySet<number>
  readonly armingUnfinished: boolean
  readonly ourPushes: ReadonlySet<string>
}

export interface OpenWords {
  readonly by: string
  readonly quote: string
  readonly commentId: string
}

// The ID of the stand-in that a failed read yields, so that no list is empty by mistake.
// It names nothing on the forge: never act on it.
export const UNREADABLE = 'unreadable'

const nobody = (kind: Actor['kind']): Actor => ({ login: 'unknown', kind, canWrite: false })

const unreadableComment = (reason: string): Comment => ({
  id: UNREADABLE,
  author: nobody('person'),
  body: `could not read the comments: ${reason}`,
  at: 0,
  version: '',
  threadId: null,
  markerId: null,
})

// An edit makes the words as new as the edit. A version that is a hash says nothing about time.
const wordsAt = ({ at, version }: Comment): number =>
  /^\d{4}-\d{2}-\d{2}T/.test(version) ? Math.max(at, Date.parse(version)) : at

// The forge can store a new comment a moment after it gave it its time.
const POSTED_WITHIN = 5000
// The program never edits what it posted. Whoever does so puts own words in, and the hidden marker stays.
const isOurs = (c: Comment, k: Known): boolean =>
  c.markerId !== null && k.ours.has(c.markerId) && wordsAt(c) - c.at <= POSTED_WITHIN
const isPersons = (c: Comment, k: Known): boolean => c.author.kind === 'person' && !isOurs(c, k)
const isHandled = (c: Comment, k: Known): boolean => k.handled.get(c.id) === c.version
const readingOf = (c: Comment, k: Known): Reading | undefined =>
  k.readings.findLast((r) => r.commentId === c.id && r.version === c.version)

interface Said {
  readonly comment: Comment
  readonly reading: Reading
}

const readWords = (comments: readonly Comment[], k: Known): readonly Said[] =>
  comments
    .filter((c) => isPersons(c, k))
    .flatMap((comment) => {
      const reading = readingOf(comment, k)
      return reading === undefined ? [] : [{ comment, reading }]
    })

const isSettledByReply = ({ comment }: Said, all: readonly Said[]): boolean =>
  all.some(
    ({ comment: reply, reading }) =>
      reading.settles.includes(comment.id) &&
      reply.at > wordsAt(comment) &&
      (reply.author.login === comment.author.login || reply.author.canWrite),
  )

const personArmedAfter = ({ comment }: Said, f: PrFacts, k: Known): boolean =>
  f.autoMerge !== null &&
  f.autoMerge.by.kind === 'person' &&
  !k.armingUnfinished &&
  !k.ourArmings.has(f.autoMerge.at) &&
  f.autoMerge.at > wordsAt(comment)

const open = (kind: Reading['kind'], comments: readonly Comment[], k: Known): readonly Said[] => {
  const all = readWords(comments, k)
  return all.filter((said) => said.reading.kind === kind && !isSettledByReply(said, all))
}

const words = ({ comment, reading }: Said): OpenWords => ({
  by: comment.author.login,
  quote: reading.quote,
  commentId: comment.id,
})

const unreadableWords = (reason: string): readonly OpenWords[] => {
  const { author, body, id } = unreadableComment(reason)
  return [{ by: author.login, quote: body, commentId: id }]
}

export const unreadComments = (f: PrFacts, k: Known): readonly Comment[] =>
  f.comments.ok
    ? f.comments.value.filter((c) => isPersons(c, k) && readingOf(c, k) === undefined)
    : [unreadableComment(f.comments.reason)]

export const openHolds = (f: PrFacts, k: Known): readonly OpenWords[] => {
  if (!f.comments.ok) return unreadableWords(f.comments.reason)
  return open('hold', f.comments.value, k)
    .filter(({ reading }) => reading.waitsForPr === null || !k.mergedPrs.has(reading.waitsForPr))
    .filter((said) => !personArmedAfter(said, f, k))
    .map(words)
}

export const openQuestions = (f: PrFacts, k: Known): readonly OpenWords[] => {
  if (!f.comments.ok) return unreadableWords(f.comments.reason)
  return open('question', f.comments.value, k)
    .filter(({ comment }) => k.settledByProgram.get(comment.id) !== comment.version)
    .map(words)
}

// listOnly: requests by people whose requests start no work.
export const openChanges = (
  f: PrFacts,
  k: Known,
): { readonly act: readonly Comment[]; readonly listOnly: readonly Comment[] } => {
  if (!f.comments.ok) return { act: [], listOnly: [unreadableComment(f.comments.reason)] }
  const threads = f.threads.ok ? f.threads.value : []
  const resolved = new Set(threads.filter((t) => t.resolved).map((t) => t.id))
  const changes = open('change', f.comments.value, k)
    .map(({ comment }) => comment)
    .filter((c) => !isHandled(c, k) && !(c.threadId !== null && resolved.has(c.threadId)))
  const startsWork = (c: Comment) => c.author.canWrite || c.author.login === f.author.login
  return { act: changes.filter(startsWork), listOnly: changes.filter((c) => !startsWork(c)) }
}

// For the line of the PR in `status`. Empty if nobody asked for what may not start work.
export const requestWords = (f: PrFacts, k: Known): string => {
  const names = f.comments.ok ? openChanges(f, k).listOnly.map((c) => c.author.login) : []
  return names.length === 0 ? '' : ` (${[...new Set(names)].join(', ')} asked for a change, which starts no work)`
}

const commentsById = (f: PrFacts): ReadonlyMap<string, Comment> =>
  new Map(f.comments.ok ? f.comments.value.map((c) => [c.id, c]) : [])

// The thread as others left it. Our own replies are left out: posting one is no reason to resolve again.
export const resolutionKey = (t: Thread, f: PrFacts, k: Known): string => {
  const byId = commentsById(f)
  const others = t.comments.flatMap((id) => {
    const comment = byId.get(id)
    if (comment === undefined) return [[id, null]]
    return isOurs(comment, k) ? [] : [[id, comment.version]]
  })
  return JSON.stringify([t.id, others])
}

// Comments by bots in unresolved threads that were not dealt with in their current version. Outside a thread
// they are often status reports that change after every push, so those are never open. The exception is the
// text of a review that asks for changes. It has the ID of its review.
export const openBotComments = (f: PrFacts, k: Known): readonly Comment[] => {
  if (!f.threads.ok || !f.comments.ok) return []
  const asking = new Set([
    ...f.threads.value.filter((t) => !t.resolved).flatMap((t) => t.comments),
    ...blockingReviews(f, 'bot').map((r) => r.id),
  ])
  return f.comments.value.filter(
    (c) => c.author.kind === 'bot' && asking.has(c.id) && !isOurs(c, k) && !isHandled(c, k),
  )
}

// Unresolved, with nothing left to do in them.
export const finishedThreads = (f: PrFacts, k: Known): readonly Thread[] => {
  if (!f.threads.ok || !f.comments.ok) return []
  const byId = commentsById(f)
  const { act, listOnly } = openChanges(f, k)
  const stillOpen = new Set([
    ...unreadComments(f, k).map((c) => c.id),
    ...[...openHolds(f, k), ...openQuestions(f, k)].map((w) => w.commentId),
    ...[...act, ...listOnly, ...openBotComments(f, k)].map((c) => c.id),
  ])
  const isDone = (id: string): boolean => {
    const comment = byId.get(id)
    if (comment === undefined) return false
    return isOurs(comment, k) || isHandled(comment, k) || !stillOpen.has(id)
  }
  return f.threads.value.filter(
    (t) =>
      !t.resolved &&
      t.comments.length > 0 &&
      t.comments.every(isDone) &&
      !k.resolvedOnce.has(resolutionKey(t, f, k)),
  )
}

// Each reviewer's latest approval or request for changes. A comment-only review is not a vote.
export const latestVotes = (
  reviews: readonly Review[],
  kind: Actor['kind'],
): readonly Review[] => {
  const votes = reviews
    .filter((r) => r.author.kind === kind && r.vote !== 'commented')
    .toSorted((a, b) => a.at - b.at)
  return [...new Map(votes.map((r) => [r.author.login, r])).values()]
}

export const blockingReviews = (f: PrFacts, kind: Actor['kind']): readonly Review[] =>
  f.reviews.ok
    ? latestVotes(f.reviews.value, kind).filter((r) => r.vote === 'changes_requested')
    : [{ id: UNREADABLE, author: nobody(kind), vote: 'changes_requested', sha: f.headSha, at: 0 }]

// People and teams with an unanswered review request. Any later review is an answer.
export const waitingReviewers = (f: PrFacts): readonly string[] => {
  if (!f.requested.ok) return [`could not read the review requests: ${f.requested.reason}`]
  // Replies in a thread can count as reviews, so the author could otherwise answer for a team.
  const reviews = (f.reviews.ok ? f.reviews.value : []).filter(
    (r) => r.author.login !== f.author.login,
  )
  return f.requested.value
    .filter((r) => r.kind !== 'bot')
    .filter(({ kind, name, members, at }) => {
      const who = kind === 'team' ? members : [name]
      return !reviews.some((r) => who.includes(r.author.login) && r.at > at)
    })
    .map((r) => r.name)
}
