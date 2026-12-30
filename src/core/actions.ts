// What the program can do next for a PR.
import type { JobKind } from './history.js'
import type { Tier } from './settings-schema.js'

export interface JobRequest {
  readonly kind: JobKind
  readonly problem: string
  readonly tier: Tier
  readonly input: unknown
  // other: a different vendor than the one that made the choice.
  readonly vendor: 'any' | 'other'
  readonly attempt: number
}
