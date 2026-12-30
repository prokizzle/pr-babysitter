// What the owner lets an agent do.
import type { JobKind } from './history.js'

export const AGENT_USES = ['off', 'second-opinion', 'everything'] as const
export type AgentUse = (typeof AGENT_USES)[number]

// They look at the work of another agent. They only read, so neither may ever be given a worktree to write in.
const SECOND_OPINIONS: readonly JobKind[] = ['check_decision', 'review_change']

export const mayUse = (use: AgentUse, kind: JobKind): boolean =>
  use === 'everything' || (use === 'second-opinion' && SECOND_OPINIONS.includes(kind))

// The others change files in the PR's worktree. A new kind only reads until it is named here.
const WRITERS: readonly JobKind[] = ['change', 'refactor']

// A job that only reads is never given a worktree to write in.
export const onlyReads = (kind: JobKind): boolean => !WRITERS.includes(kind)
