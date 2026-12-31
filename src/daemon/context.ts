// What the parts of the engine share while they work on one repo.
import type { RepoProfile } from '../core/facts.js'
import type { Clone, Forge } from '../core/ports.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import type { Outcome } from '../core/skip-gate.js'
import type { PrLine } from '../core/status.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import type { ConfigStore } from './config-store.js'
import type { Agents, Crew } from './crew.js'
import type { Log } from './plugin-host.js'
import type { Problems } from './problems.js'

export interface EngineDeps {
  readonly forge: Forge
  readonly journal: Journal
  readonly config: ConfigStore
  readonly clock: Clock
  readonly log: Log
  // Without them, a PR that needs one waits.
  readonly agents?: Agents
  // By default the owner's own.
  readonly zone?: string
}

export interface RepoContext extends Omit<EngineDeps, 'config' | 'zone' | 'agents'> {
  readonly crew: Crew | null
  readonly clone: Clone
  // For worktrees.
  readonly folder: string
  readonly profile: RepoProfile
  readonly problems: Problems
  readonly signal: AbortSignal
  // As they are now: the owner can change them during a pass.
  current(): {
    readonly settings: RepoSettings
    readonly agents: GlobalSettings['agents']
    readonly paused: boolean
    readonly watchOnly: boolean
  }
  // Whether somebody asked for a new look at this PR since its pass began.
  isForgotten(pr: number): boolean
  // The PR has merged or was closed since it was last looked at.
  onEnd(pr: number): void
}

// How a pass over a PR ended.
export interface Ended {
  // null: the last pass stays as it was.
  readonly outcome: Outcome | null
  readonly retryAt: number | null
  // For the owner to read.
  readonly line: string
  readonly needsOwner: boolean
  readonly stuck: PrLine['stuck']
  // It can go on when an agent has time.
  readonly waitsForAgent?: boolean
  // Only an agent can bring it on: one runs for it, or its last try failed.
  readonly wantsAgent?: boolean
}

// The forge did not answer, or not in a way that can be used. It says nothing about the PR.
export class ForgeError extends Error {}

export const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export const asked = async <T>(call: Promise<T>): Promise<T> => {
  try {
    return await call
  } catch (error) {
    throw new ForgeError(reasonOf(error), { cause: error })
  }
}
