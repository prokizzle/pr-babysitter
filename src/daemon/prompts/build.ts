// The prompt for each kind of job.
import { onlyReads } from '../../core/agent-use.js'
import type { JobKind } from '../../core/history.js'
import { assessIrreversiblePrompt } from './assess-irreversible.js'
import { changePrompt } from './change.js'
import { checkDecisionPrompt } from './check-decision.js'
import { createFence, joined, type Fence, type Material } from './common.js'
import { decidePrompt } from './decide-call.js'
import { diagnoseCiPrompt } from './diagnose-ci.js'
import { readCommentsPrompt } from './read-comments.js'
import { refactorPrompt } from './refactor.js'
import { reviewChangePrompt } from './review-change.js'

export type { Material } from './common.js'

const PROMPTS: Readonly<Record<JobKind, (m: Material, fence: Fence) => string>> = {
  read_comments: readCommentsPrompt,
  diagnose_ci: diagnoseCiPrompt,
  change: changePrompt,
  refactor: refactorPrompt,
  decide: decidePrompt,
  check_decision: checkDecisionPrompt,
  review_change: reviewChangePrompt,
  assess_irreversible: assessIrreversiblePrompt,
}

const again = ({ kind, isAgain }: Material): string => {
  if (!isAgain) return ''
  const start = 'An earlier try did not return what was asked for. Return every field, and nothing else.'
  return onlyReads(kind) ? start : `${start} It may have changed files already: look at what is there, finish it, and list all changed files in your commits.`
}

// `token` has to be random, and new for each call. Throws if the request does not fit the PR.
export const buildPrompt = (m: Material, token: string): string => joined(PROMPTS[m.kind](m, createFence(token)), again(m))
