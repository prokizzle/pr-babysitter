// What the program can do next for a PR.
import { onlyReads } from './agent-use.js'
import type { PrFacts } from './facts.js'
import { knownFrom } from './gate-input.js'
import { canonical, sha256 } from './hash.js'
import type { JobKind, PrHistory, Question } from './history.js'
import { resolutionKey } from './people.js'
import type { ForgeAction } from './ports.js'
import { attemptsAt, CHANGES } from './problem.js'
import type { Tier } from './settings-schema.js'
import type { Outcome } from './skip-gate.js'

// Hexadecimal digits: 128 bits.
const ID_LENGTH = 32

export interface JobRequest {
  readonly kind: JobKind
  readonly problem: string
  readonly tier: Tier
  readonly input: unknown
  // other: a different vendor than the one that made the choice.
  readonly vendor: 'any' | 'other'
  readonly attempt: number
}

export type NewQuestion = Pick<
  Question,
  'situation' | 'subject' | 'problem' | 'text' | 'proposal' | 'patchId' | 'headSha' | 'canBeAlways'
>

export type Action =
  // An outcome of null leaves the last pass as it was.
  | {
      readonly type: 'none'
      readonly outcome: Outcome | null
      readonly waitsFor: string
      readonly retryAt: number | null
    }
  | { readonly type: 'block'; readonly why: string; readonly retryAt: number | null }
  | { readonly type: 'forge'; readonly action: ForgeAction }
  // Start, rebase and push.
  | { readonly type: 'refresh' }
  | { readonly type: 'job'; readonly job: JobRequest }
  | {
      readonly type: 'work'
      readonly workId: string
      readonly step: 'verify' | 'review' | 'push' | 'answer'
    }
  | { readonly type: 'ask'; readonly question: NewQuestion }
  | { readonly type: 'clean_up'; readonly discard: boolean; readonly why: string }

const targetOfForge = (action: ForgeAction): unknown => {
  switch (action.type) {
    case 'reply':
      return [action.type, action.commentId]
    case 'close':
    case 'note_scope':
      return [action.type]
    default:
      return action
  }
}

// What the action is about, without its wording, which can change while the action stays the same.
const targetOf = (a: Action): unknown => {
  switch (a.type) {
    case 'forge':
      return targetOfForge(a.action)
    case 'job':
      return [a.job.kind, a.job.problem]
    case 'work':
      return [a.workId, a.step]
    case 'ask':
      return [a.question.situation, a.question.subject, a.question.problem, a.question.patchId]
    case 'none':
    case 'block':
    case 'refresh':
    case 'clean_up':
      return null
  }
}

// The same inputs always give the same ID, also after a restart, so that nothing is done twice.
export const actionId = (
  repo: string,
  pr: number,
  a: Action,
  headSha: string,
  cause: string,
): string => {
  const name = a.type === 'forge' ? a.action.type : a.type
  // As JSON, so that no part can run into the next one.
  const parts = canonical([repo, pr, a.type, targetOf(a), headSha, cause])
  return `${name}-${sha256(parts).slice(0, ID_LENGTH)}`
}

const causeOfForge = (action: ForgeAction, f: PrFacts, h: PrHistory): string => {
  switch (action.type) {
    case 'disarm':
      // A place in a merge queue has no time of its own.
      return String(f.autoMerge?.at ?? h.lastDisarmId ?? '')
    case 'merge':
      return h.lastDisarmId ?? ''
    case 'resolve': {
      // New words in the thread make it a new one to resolve.
      const threads = f.threads.ok ? f.threads.value : []
      const thread = threads.find((t) => t.id === action.threadId)
      return thread === undefined ? '' : resolutionKey(thread, f, knownFrom(h, new Set()))
    }
    case 'reply': {
      // An edited comment needs a new answer.
      const comments = f.comments.ok ? f.comments.value : []
      return comments.find((c) => c.id === action.commentId)?.version ?? ''
    }
    case 'note_scope':
      return h.work?.id ?? ''
    default:
      return ''
  }
}

// What makes an action that was done before a new one.
export const causeOf = (a: Action, f: PrFacts, h: PrHistory): string => {
  switch (a.type) {
    case 'forge':
      return causeOfForge(a.action, f, h)
    case 'refresh':
      return f.baseSha
    case 'job':
      return canonical([a.job.attempt, sha256(canonical(a.job.input)), onlyReads(a.job.kind) ? null : attemptsAt(h, CHANGES)])
    case 'work':
      // The attempts of a problem can start again at the same head. These cannot.
      return String(attemptsAt(h, CHANGES))
    case 'clean_up':
      return h.workspace?.path ?? h.work?.id ?? ''
    case 'ask':
      // What closed can come back at the same commit, and is asked again then.
      return String(h.questions.length)
    default:
      return ''
  }
}
