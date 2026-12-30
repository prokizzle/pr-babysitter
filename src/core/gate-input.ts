// Puts together what the merge gate looks at: facts, memory and settings.
import { z } from 'zod'
import type { PrFacts, PrSummary, RepoProfile } from './facts.js'
import { majorSubject } from './hard-calls.js'
import type { PrHistory } from './history.js'
import { findIrreversible } from './irreversible.js'
import type { GateInput } from './merge-gate.js'
import type { Known } from './people.js'
import { answerTo, IRREVERSIBLE } from './questions.js'
import type { RepoSettings } from './settings-schema.js'

export interface RepoView {
  readonly profile: RepoProfile
  // From openHeadsOf.
  readonly openHeads: ReadonlyMap<string, number>
  // Those of the PRs that somebody waits for which have merged.
  readonly mergedPrs: ReadonlySet<number>
}

// A fork can give its branch any name, also that of a base branch, so forks are left out.
export const openHeadsOf = (prs: readonly PrSummary[]): ReadonlyMap<string, number> =>
  new Map(prs.filter((p) => !p.fromFork).map((p) => [p.headBranch, p.number]))

export const knownFrom = (h: PrHistory, mergedPrs: ReadonlySet<number>): Known => ({
  readings: h.readings,
  ours: h.ours,
  handled: h.handled,
  settledByProgram: h.settledByProgram,
  resolvedOnce: h.resolvedOnce,
  mergedPrs,
  ourArmings: h.ourArmings,
  armingUnfinished: h.armingUnfinished,
  ourPushes: h.ourPushes,
})

const assessment = z.object({ irreversible: z.boolean(), reason: z.string().optional() })

// The key of an assess_irreversible result in the history: one for each patch.
export const assessmentKey = (f: PrFacts): string => f.patchId ?? f.headSha

const assessmentOf = (f: PrFacts, h: PrHistory): z.output<typeof assessment> | null => {
  const result = h.results.get(assessmentKey(f))
  if (result?.kind !== 'assess_irreversible') return null
  const output = assessment.safeParse(result.output)
  return output.success ? output.data : null
}

// What an agent said about this patch. null: none was asked, or its answer cannot be read.
export const assessedIrreversible = (f: PrFacts, h: PrHistory): boolean | null => assessmentOf(f, h)?.irreversible ?? null
export const assessmentReason = (f: PrFacts, h: PrHistory): string => assessmentOf(f, h)?.reason ?? ''

// Only for the same set of changes. A new target version needs a new decision.
const isMajorAllowed = (f: PrFacts, h: PrHistory): boolean => {
  const answer = answerTo(h, 'major_dependency_update', f)
  if (answer !== null) return answer.choice === 'approve'
  const subject = majorSubject(f)
  return h.hardCalls.some((c) =>
    c.situation === 'major_dependency_update' &&
    c.state === 'applied' &&
    c.subject === subject &&
    c.rounds.at(-1)?.proceed === true)
}

export const irreversibleLines = ({ files }: PrFacts) => (files.ok ? findIrreversible(files.value) : [])

export const toGateInput = (
  f: PrFacts,
  h: PrHistory,
  s: RepoSettings,
  repo: RepoView,
  now: number,
): GateInput => ({
  facts: f,
  settings: s,
  profile: repo.profile,
  known: knownFrom(h, repo.mergedPrs),
  headSeenAt: h.headSeen?.sha === f.headSha ? h.headSeen.at : now,
  openHeads: repo.openHeads,
  irreversible:
    irreversibleLines(f).length > 0 || assessedIrreversible(f, h) === true,
  allowedIrreversible: answerTo(h, IRREVERSIBLE, f)?.choice === 'approve',
  allowedMajorUpdate: isMajorAllowed(f, h),
  now,
})
