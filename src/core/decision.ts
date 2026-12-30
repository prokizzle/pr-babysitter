// What a decision is made from, what comes out, and the words that the rows of the table share.
import type { Action, JobRequest } from './actions.js'
import type { PrHistory } from './history.js'
import type { GateCode, GateFailure, GateInput } from './merge-gate.js'
import type { ForgeAction } from './ports.js'
import type { Outcome } from './skip-gate.js'

export interface DecideInput extends GateInput {
  readonly history: PrHistory
  readonly paused: boolean
  readonly watchOnly: boolean
  readonly path: 'fast' | 'full'
  // Whether an agent may start now.
  readonly jobs:
    | { readonly allowed: true }
    | { readonly allowed: false; readonly retryAt: number | null }
}

export interface Decision {
  readonly action: Action
  readonly reason: string
  // The next move is a person's.
  readonly by?: 'person'
}

// A row that wants an agent while none may start. The rows after it that need no agent still run.
export interface PassedOver {
  readonly passedOver: string
  // When an agent may start again. null: not known.
  readonly retryAt: number | null
}

export interface Context {
  readonly i: DecideInput
  // Every reason not to merge. A rule whose read failed is not in it, only `unreadable` is, so a row
  // that looks here never acts on the stand-in for a failed read.
  readonly gate: readonly GateFailure[]
  // The first row that was passed over.
  readonly passedOver: PassedOver | null
}

export type Row<T = Decision | null> = (c: Context) => T
// A row that may want an agent.
export type AgentRow = Row<Decision | PassedOver | null>

// A review, an approval or a resolved thread can be missing from the PR's signature.
export const PERSON_RETRY_AFTER = 15 * 60_000

export const wait = (
  waitsFor: string,
  retryAt: number | null = null,
  outcome: Outcome | null = 'blocked',
): Decision => ({
  action: { type: 'none', outcome, waitsFor, retryAt },
  reason: `waits for: ${waitsFor}`,
})
export const waitForPerson = (...words: Parameters<typeof wait>): Decision => ({ ...wait(...words), by: 'person' })
export const block = (why: string, retryAt: number | null = null): Decision => ({
  action: { type: 'block', why, retryAt },
  reason: why,
})
export const forge = (action: ForgeAction, reason: string): Decision => ({
  action: { type: 'forge', action },
  reason,
})
export const discard = (why: string): Decision => ({
  action: { type: 'clean_up', discard: true, why },
  reason: why,
})

export const waitForAgent = ({ passedOver, retryAt }: PassedOver): Decision =>
  wait(`an agent, which it needs ${passedOver}`, retryAt)
// Stage B: a job instead of the block.
export const needsAgent = ({ i }: Context, what: string): Decision | PassedOver =>
  i.jobs.allowed
    ? block(`needs an agent ${what}`)
    : { passedOver: what, retryAt: i.jobs.retryAt }

export const job = ({ i }: Context, request: JobRequest, what: string): Decision | PassedOver =>
  i.jobs.allowed
    ? { action: { type: 'job', job: request }, reason: `needs an agent ${what}` }
    : { passedOver: what, retryAt: i.jobs.retryAt }

export const failureOf = ({ gate }: Context, code: GateCode): GateFailure | undefined =>
  gate.find((g) => g.code === code)
