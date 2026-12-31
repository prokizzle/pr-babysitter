// What `status` shows, and the short sentence that it has for each PR.
import type { Action } from './actions.js'
import type { AgentsNow } from './agent-order.js'
import type { decide } from './decide.js'
import type { PrFacts } from './facts.js'

export interface PrLine {
  readonly pr: number
  readonly title: string
  readonly line: string
  // What the daily summary lists. null: it moves, or it waits for something that comes by itself.
  readonly stuck: 'blocked' | 'person' | null
  // Its facts could not be read since the program began, so `line` says too little.
  readonly neverRead: boolean
}

// Each needs another repair. program: something of babysit itself failed, such as its journal.
export const REPO_PROBLEMS = ['forge', 'program', 'clone', 'rate_limit', 'repo_file'] as const
export interface RepoProblem {
  readonly kind: (typeof REPO_PROBLEMS)[number]
  readonly what: string
}

export interface RepoStatus {
  readonly repo: string
  readonly mode: 'act' | 'watch-only'
  readonly paused: boolean
  // null: something moves.
  readonly quietSince: number | null
  readonly problem: string | null
  readonly problemKind: RepoProblem['kind'] | null
  // The end of the last check that looked at every PR. null: there was none since the program began.
  readonly checkedAt: number | null
  // No check since the program began has come to its end, so `prs` can be empty or say too little.
  readonly neverRead: boolean
  readonly working: number
  readonly needYou: number
  readonly prs: readonly PrLine[]
}

// It was told once, and is not over.
export interface OpenProblem {
  // '': the program itself.
  readonly repo: string
  readonly pr: number | null
  readonly reason: string
  readonly since: number
}

export interface StatusView {
  readonly repos: readonly RepoStatus[]
  readonly problems: readonly OpenProblem[]
  // Which agent does the work, and why. null: the program has none.
  readonly agents: AgentsNow | null
  readonly today: {
    readonly merged: number
    readonly hardCalls: number
    readonly questions: number
    readonly usd: number
    readonly estimated: boolean
  }
}

type RowDecision = ReturnType<typeof decide>

const conditionOf = (f: PrFacts): string => {
  if (f.draft) return ''
  if (f.failed > 0) return 'checks fail, '
  if (f.mergeable === 'no') return 'conflicts, '
  if (f.pending > 0) return 'checks run, '
  return f.total === 0 ? 'no checks, ' : 'green, '
}

// The row that passes on the words of the merge gate, which are sentences of their own.
const GATE_ROW = 19
const IS_SENTENCE = /^(?:waits for|could not) /

const waiting = (waitsFor: string, row: number): string => {
  if (IS_SENTENCE.test(waitsFor)) return waitsFor
  return row === GATE_ROW ? waitsFor.replace(/^pending: /, 'waits for checks: ') : `waits for ${waitsFor}`
}

// 'merge' or 'dismiss_bot_review', as the journal has it.
export const nameOf = (a: Action): string => (a.type === 'forge' ? a.action.type : a.type)
const inWords = (name: string): string => name.replaceAll('_', ' ')

export const statusLine = ({ action, reason, row }: RowDecision, f: PrFacts): string => {
  if (action.type === 'block') return `blocked: ${action.why}`
  const what = action.type === 'none' ? waiting(action.waitsFor, row) : `${inWords(nameOf(action))}: ${reason}`
  return `${conditionOf(f)}${what}`
}

export const failureLine = (name: string, detail: string): string =>
  `${inWords(name)} failed and is tried again later: ${detail}`
