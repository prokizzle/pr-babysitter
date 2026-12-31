// Builders for one decision. The default PR is known to the program, settled and green, so it merges.
import type { Action } from '../../src/core/actions.js'
import { decide, type DecideInput } from '../../src/core/decide.js'
import type { PrFacts, RepoProfile } from '../../src/core/facts.js'
import { toGateInput } from '../../src/core/gate-input.js'
import { emptyHistory, type HardCall, type PrHistory, type Question, type Round, type Work } from '../../src/core/history.js'
import type { RepoSettings } from '../../src/core/settings-schema.js'
import { settle } from '../../src/core/settle.js'
import { signature, type LastPass } from '../../src/core/skip-gate.js'
import { aPr, aProfile, HEAD, NOW, someSettings } from './facts.js'

export interface Situation {
  readonly facts?: Partial<PrFacts>
  readonly history?: Partial<PrHistory>
  readonly settings?: Partial<RepoSettings>
  readonly profile?: Partial<RepoProfile>
  readonly rest?: Partial<Omit<DecideInput, 'facts' | 'history' | 'settings' | 'profile'>>
}

export const aHistory = (over: Partial<PrHistory> = {}): PrHistory => ({ ...emptyHistory(), seenBefore: true, ...over })

export const aDecideInput = (s: Situation = {}): DecideInput => {
  const history = aHistory(s.history)
  const repo = { profile: aProfile(s.profile), mergedPrs: new Set<number>() }
  return {
    ...toGateInput(aPr(s.facts), history, someSettings(s.settings), repo, NOW),
    history,
    paused: false,
    watchOnly: false,
    path: 'full',
    jobs: { allowed: true },
    ...s.rest,
  }
}

export const on = (s: Situation = {}) => decide(aDecideInput(s))
export const actionOn = (s: Situation = {}): Action => on(s).action

export const aWork = (over: Partial<Work> = {}): Work => ({
  id: 'work-1', problem: 'comments', job: 'change', headSha: HEAD, state: 'returned', needsAnswer: false, then: null, output: null,
  ...over,
})
export const aWorkspace = (over: Partial<NonNullable<PrHistory['workspace']>> = {}): NonNullable<PrHistory['workspace']> => ({
  path: '/worktrees/pr-7', headSha: HEAD, baseBranch: 'main', gitFile: 'gitdir: /x', gitLinks: new Map(), gitState: null, isSpent: false, ...over,
})
export const aRefresh = (over: Partial<NonNullable<PrHistory['refreshed']>> = {}): NonNullable<PrHistory['refreshed']> => ({
  headSha: HEAD, baseSha: aPr().baseSha, status: 'ok', detail: 'what the script said', retryAt: null, stopped: null, ...over,
})
export const aRound = (over: Partial<Round> = {}): Round => ({
  choice: 'keep both sides', reason: 'both are used', alternatives: ['keep one'], confidence: 'high', cannotFix: false, proceed: null, verdict: null, ...over,
})
export const aHardCall = (over: Partial<HardCall> = {}): HardCall => ({
  id: 'call-1', subject: null, situation: 'product_decision', problem: 'comments', facts: 'facts', rounds: [], state: 'open', ...over,
})
export const aQuestion = (over: Partial<Question> = {}): Question => ({
  id: 'question-1', subject: null, situation: 'product_decision', problem: 'comments', text: 'which one?', proposal: null,
  patchId: 'patch-1', headSha: HEAD, canBeAlways: true, state: 'open', answer: null, ...over,
})
export const aLastPass = (facts: Partial<PrFacts> = {}): LastPass => ({
  signature: signature(aPr(facts)), headSha: HEAD, baseBranch: 'main', outcome: 'blocked', unresolved: 0, retryAt: null,
})

// One look as the daemon does it: what is remembered is brought up to date first, and then the core decides.
export const look = (s: Situation = {}) => {
  const before = aHistory(s.history)
  const settled = settle(before, aPr(s.facts), someSettings(s.settings))
  const history = { ...before, ...settled.patch }
  return { ...on({ ...s, history }), history, notes: settled.notes }
}
