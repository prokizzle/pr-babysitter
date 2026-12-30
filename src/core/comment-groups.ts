// Which comments an agent reads together, and what its answer is worth. Words of people with write access are never in
// one prompt with words of anyone else, so that no stranger can talk an agent out of seeing a maintainer's hold.
import type { JobRequest } from './actions.js'
import type { Comment, PrFacts, Reading } from './facts.js'
import type { PrHistory } from './history.js'
import { onlyPrNamedIn } from './named-pr.js'
import { openHolds, openQuestions, unreadComments, type Known } from './people.js'

export interface CommentRef {
  readonly id: string
  readonly version: string
}

export interface CommentGroup {
  readonly asked: readonly Comment[]
  // Read before. A new comment can settle one of them.
  readonly earlier: readonly Comment[]
  // What is open by anybody else, without a word of it.
  readonly outside: readonly { readonly id: string; readonly author: string; readonly at: number; readonly kind: 'hold' | 'question' }[]
  // Of the PR.
  readonly url: string
}

// What an agent returns for one comment.
export interface Answered extends Reading {
  // Nothing but the merge of `waitsForPr` ends the wait. Code cannot see another condition in the words.
  readonly isOnlyCondition: boolean
}

const LONGEST_QUOTE = 300

// null: all people with write access.
const groupOf = ({ author }: Comment): string | null => (author.canWrite ? null : author.login)

const problemOf = (group: string | null): string => JSON.stringify(['read_comments', group])

// One request for each group with unread comments. `attempts` is that of the history.
export const readCommentsJobs = (f: PrFacts, k: Known, attempts: PrHistory['attempts'] = new Map()): readonly JobRequest[] => {
  if (!f.comments.ok) return []
  const groups = [...Map.groupBy(unreadComments(f, k), groupOf)]
  // Those who can write first, however much others say.
  return groups.toSorted(([a], [b]) => Number(a !== null) - Number(b !== null)).map(([group, comments]) => ({
    kind: 'read_comments',
    problem: problemOf(group),
    tier: 'cheap',
    input: { comments: comments.map(({ id, version }) => ({ id, version })) },
    vendor: 'any',
    attempt: (attempts.get(problemOf(group)) ?? 0) + 1,
  }))
}

// Throws if the request does not fit the PR, or would mix groups.
export const groupFor = (f: PrFacts, k: Known, refs: readonly CommentRef[]): CommentGroup => {
  const comments = f.comments.ok ? f.comments.value : []
  const asked = refs.map(({ id, version }) => {
    const comment = comments.find((c) => c.id === id && c.version === version)
    if (comment === undefined) throw new Error(`the comment ${id} is no longer there in this version`)
    return comment
  })
  const [group, ...others] = new Set(asked.map(groupOf))
  if (group === undefined) throw new Error('no comment was asked about')
  if (others.length > 0) throw new Error('comments of more than one group cannot be read together')
  const isRead = (c: Comment): boolean => k.readings.some((r) => r.commentId === c.id && r.version === c.version)
  const holds = new Set(openHolds(f, k).map((w) => w.commentId))
  const questions = new Set(openQuestions(f, k).map((w) => w.commentId))
  const kindOf = (id: string): 'hold' | 'question' | null => (holds.has(id) ? 'hold' : questions.has(id) ? 'question' : null)
  return {
    asked,
    earlier: comments.filter((c) => c.author.kind === 'person' && groupOf(c) === group && isRead(c) && !asked.includes(c)),
    outside: comments.filter((c) => groupOf(c) !== group).flatMap(({ id, author, at }) => {
      const kind = kindOf(id)
      return kind === null ? [] : [{ id, author: author.login, at, kind }]
    }),
    url: f.url,
  }
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

const asHold = ({ id, version, body }: Comment): Answered => ({
  commentId: id, version, kind: 'hold', quote: oneLine(body).slice(0, LONGEST_QUOTE), settles: [], waitsForPr: null, isOnlyCondition: false,
})

// One reading for each comment that was asked about. A comment without a clear reading that quotes it counts as a hold.
export const checkedReadings = ({ asked, earlier, outside, url }: CommentGroup, readings: readonly Answered[]): readonly Answered[] => {
  const shown = new Set([...asked, ...earlier, ...outside].map((c) => c.id))
  return asked.map((comment) => {
    const [reading, ...more] = readings.filter((r) => r.commentId === comment.id)
    const quote = oneLine(reading?.quote ?? '')
    if (reading === undefined || more.length > 0 || quote === '' || !oneLine(comment.body).includes(quote)) return asHold(comment)
    const { kind, settles, waitsForPr, isOnlyCondition } = reading
    const isSure = isOnlyCondition && waitsForPr !== null && onlyPrNamedIn(comment.body, url) === waitsForPr
    return {
      commentId: comment.id,
      version: comment.version,
      kind,
      quote,
      settles: settles.filter((id) => id !== comment.id && shown.has(id)),
      // Without one, the wait lasts until a person ends it.
      waitsForPr: isSure ? waitsForPr : null,
      isOnlyCondition,
    }
  })
}
