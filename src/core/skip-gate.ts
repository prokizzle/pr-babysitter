// Whether a PR needs another look, judged by the cheap fields that every check fetches.
import type { PrSummary } from './facts.js'
import { canonical, sha256 } from './hash.js'

export type Outcome = 'merge-ready' | 'refactored' | 'updated' | 'blocked' | 'skipped'

export interface LastPass {
  readonly signature: string
  readonly headSha: string
  readonly baseBranch: string
  readonly outcome: Outcome
  // -1: this pass did not count them.
  readonly unresolved: number
  readonly retryAt: number | null
}

export interface Path {
  readonly path: 'skip' | 'fast' | 'full'
  readonly reason: string
}

const COMMENTS_WERE_READ: readonly Outcome[] = ['updated', 'refactored', 'merge-ready']

// Anybody can choose these words, so only their hash is stored.
const wordsOf = ({ title, labels }: PrSummary): string =>
  sha256(canonical([title, labels.ok ? labels.value.toSorted() : null]))

// If this is unchanged, a new pass would come to the same conclusion as the last one.
export const signature = (p: PrSummary): string =>
  [
    p.headSha,
    p.baseBranch,
    p.draft,
    p.mergeable,
    p.reviewDecision,
    p.armed,
    `${p.failed}/${p.pending}/${p.total}`,
    wordsOf(p),
    p.updatedAt,
  ].join('|')

const skip = (reason: string): Path => ({ path: 'skip', reason })
const full = (reason: string): Path => ({ path: 'full', reason })

// Nothing in the summary needs work, and the last pass read the comments on this same commit and base.
const isHealthy = (p: PrSummary, last: LastPass): boolean =>
  p.headSha === last.headSha &&
  p.baseBranch === last.baseBranch &&
  p.failed === 0 &&
  p.mergeable !== 'no' &&
  p.reviewDecision !== 'changes_requested' &&
  COMMENTS_WERE_READ.includes(last.outcome)

const pathAfter = (p: PrSummary, last: LastPass): Path => {
  const same = signature(p) === last.signature
  const healthy = isHealthy(p, last)
  // The forge can merge an armed PR at any moment, so new words on it are read right away.
  if (p.armed && !last.signature.endsWith(`|${p.updatedAt}`))
    return full('auto-merge is on and there is new activity')
  if (p.armed && healthy && (p.pending > 0 || same))
    return skip('auto-merge is on and waits for the forge')
  if (same && last.outcome === 'blocked') return skip('still blocked, nothing changed')
  if (same && last.outcome === 'merge-ready') return skip('merge-ready, nothing changed')
  if (p.total === 0) return full('no checks: either none exist or none have started')
  if (healthy && p.pending === 0 && last.unresolved === 0)
    return { path: 'fast', reason: 'same commit, green, nothing unresolved' }
  return full('something changed, or the last pass was not finished')
}

export const skipGate = (p: PrSummary, last: LastPass | null, now: number): Path => {
  const usual = p.draft
    ? skip('not ready: draft')
    : last === null
      ? full('not seen before')
      : pathAfter(p, last)
  const isDue = last !== null && last.retryAt !== null && last.retryAt <= now
  return usual.path === 'skip' && isDue ? full('the time to try again has come') : usual
}
