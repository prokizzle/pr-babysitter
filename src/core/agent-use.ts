// What the owner lets an agent do.
import type { JobKind } from './history.js'
import type { Tier } from './settings-schema.js'

// `auto`: the program chooses, from who can be used and who does well. The others are the owner's word, and win over it.
export const AGENT_USES = ['auto', 'off', 'second-opinion', 'everything'] as const
export type AgentUse = (typeof AGENT_USES)[number]

/** The most that it may do. */
export const usesFor = (use: AgentUse): Exclude<AgentUse, 'auto'> => (use === 'auto' ? 'everything' : use)

// They look at the work of another agent. They only read, so neither may ever be given a worktree to write in.
const SECOND_OPINIONS: readonly JobKind[] = ['check_decision', 'review_change']

export const mayUse = (use: AgentUse, kind: JobKind): boolean =>
  usesFor(use) === 'everything' || (use === 'second-opinion' && SECOND_OPINIONS.includes(kind))

/** Whether any job that it may do is of this tier. No second opinion is a cheap job. */
export const mayUseTier = (use: AgentUse, tier: Tier): boolean =>
  usesFor(use) === 'everything' || (use === 'second-opinion' && tier !== 'cheap')

// The others change files in the PR's worktree. A new kind only reads until it is named here.
const WRITERS: readonly JobKind[] = ['change', 'refactor']

// A job that only reads is never given a worktree to write in.
export const onlyReads = (kind: JobKind): boolean => !WRITERS.includes(kind)
