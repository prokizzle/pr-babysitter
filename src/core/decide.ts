// Turns facts, settings and history into the one next action for a PR.
import type { AgentRow, DecideInput, Decision, PassedOver } from './decision.js'
import { mergeGate } from './merge-gate.js'
import {
  jobRunning,
  mustDisarm,
  notOpen,
  notTrusted,
  pausedOrDraft,
  pushedWork,
  wrongWorktree,
} from './rows-access.js'
import {
  alreadyArmed,
  approvalRequired,
  botReview,
  finishedThread,
  gateFailed,
  merge,
  neverMerges,
  passedOverRow,
} from './rows-merge.js'
import { activeHardCall, irreversibleChange, newHardCall, openQuestion } from './rows-calls.js'
import { branchWork } from './rows-branch.js'
import { behindBase, unpushedWork, unreadComments } from './rows-work.js'

export type { DecideInput, Decision } from './decision.js'

// The order is the rule: the first row that matches decides. Row 23 takes what is left.
const ROWS: readonly (readonly [number, AgentRow])[] = [
  [1, notOpen],
  [2, pausedOrDraft],
  [3, mustDisarm],
  [4, jobRunning],
  [5, pushedWork],
  [6, wrongWorktree],
  [7, notTrusted],
  [8, unreadComments],
  [9, openQuestion],
  [10, unpushedWork],
  [11, activeHardCall],
  [12, newHardCall],
  [13, behindBase],
  [14, branchWork],
  [15, finishedThread],
  [16, botReview],
  [17, irreversibleChange],
  [18, passedOverRow],
  [19, gateFailed],
  [20, neverMerges],
  [21, approvalRequired],
  [22, alreadyArmed],
]

// `row` says which row decided. A pass that got past row 13 has seen the PR.
export const decide = (i: DecideInput): Decision & { readonly row: number } => {
  const gate = mergeGate(i)
  let passedOver: PassedOver | null = null
  for (const [row, rule] of ROWS) {
    const result = rule({ i, gate, passedOver })
    if (result === null) continue
    if (!('passedOver' in result)) return { ...result, row }
    passedOver ??= result
  }
  return { ...merge({ i, gate, passedOver }), row: 23 }
}
