// The PR's own fields, and what depends only on them.
import { z } from 'zod'
import type { PrFacts } from '../../protocol/forge.js'
import { actorOf, graphqlAccount } from './actors.js'
import { splitRepo, type Gh, type GraphqlError } from './gh.js'
import { summaryFields, time, toSummary } from './overview.js'
import { FRESHNESS, PULL_REQUEST } from './queries.js'

const text = z.string()
const CAN_WRITE: ReadonlySet<string | null> = new Set(['WRITE', 'MAINTAIN', 'ADMIN'])
const STATES = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' } as const

const rule = z.object({
  type: text,
  // null as well if the viewer may not see it.
  repositoryRuleset: z.object({ conditions: z.object({ refName: z.object({ include: z.array(text) }).nullable() }) }).nullable(),
  parameters: z.object({ strictRequiredStatusChecksPolicy: z.boolean().optional() }).nullable(),
})
const baseRef = z.object({
  target: z.object({ oid: text }),
  // null as well if the viewer may not see it.
  branchProtectionRule: z.object({ requiresStrictStatusChecks: z.boolean() }).nullable(),
  // The same for everybody who can read the repo.
  refUpdateRule: z.object({
    pattern: text,
    requiredApprovingReviewCount: z.int().nullable(),
    requiredStatusCheckContexts: z.array(text.nullable()).nullable(),
  }).nullable(),
  rules: z.object({ pageInfo: z.object({ hasNextPage: z.boolean() }), nodes: z.array(rule) }).nullable(),
})

const pullRequest = z.object({
  ...summaryFields,
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  createdAt: time,
  body: text,
  changedFiles: z.int(),
  baseRefOid: text,
  mergeStateStatus: text,
  maintainerCanModify: z.boolean(),
  author: graphqlAccount,
  // null: the fork was deleted.
  headRepository: z.object({ nameWithOwner: text, viewerPermission: text.nullable() }).nullable(),
  // null: the branch was deleted.
  baseRef: baseRef.nullable(),
  timelineItems: z.object({ nodes: z.array(z.object({ createdAt: time })) }),
})
export type PullRequest = z.output<typeof pullRequest> & {
  readonly canWriteToBase: boolean
  readonly defaultBranch: string | null
}

const answer = z.object({
  viewer: z.object({ login: text }),
  repository: z.object({
    viewerPermission: text.nullable(),
    defaultBranchRef: z.object({ name: text }).nullable(),
    pullRequest,
  }),
})

// An organization can keep its rulesets to itself. Then only less is known about the branch.
const isOfRuleset = ({ path }: GraphqlError): boolean => path?.includes('repositoryRuleset') === true

export const readPullRequest = async (
  gh: Gh,
  repo: string,
  pr: number,
): Promise<{ readonly viewer: string; readonly pull: PullRequest }> => {
  const { viewer, repository } = await gh.graphql(PULL_REQUEST, { ...splitRepo(repo), number: pr }, answer, isOfRuleset)
  const canWriteToBase = CAN_WRITE.has(repository.viewerPermission)
  const defaultBranch = repository.defaultBranchRef?.name ?? null
  return { viewer: viewer.login, pull: { ...repository.pullRequest, canWriteToBase, defaultBranch } }
}

// Only a yes is known for sure. More rules than were read could hold one.
const mustBeCurrent = ({ mergeStateStatus, baseRef: base }: PullRequest): boolean =>
  mergeStateStatus === 'BEHIND' ||
  base?.branchProtectionRule?.requiresStrictStatusChecks === true ||
  base?.rules?.pageInfo.hasNextPage === true ||
  (base?.rules?.nodes.some((r) => r.parameters?.strictRequiredStatusChecksPolicy === true) ?? false)

// On a fork, `maintainerCanModify` lets in only those who can write to the base repo. Without that right the
// program has no business on a fork at all, also if it is the viewer's own.
const canPush = (p: PullRequest): boolean => {
  const { headRepository: head, isCrossRepository, maintainerCanModify, canWriteToBase } = p
  if (head === null) return false
  const canWriteToHead = CAN_WRITE.has(head.viewerPermission)
  return isCrossRepository ? canWriteToBase && (canWriteToHead || maintainerCanModify) : canWriteToHead
}

export type OwnFacts = ReturnType<typeof ownFacts>

export const ownFacts = (p: PullRequest) => {
  const armed = p.autoMergeRequest
  return {
    ...toSummary(p),
    state: STATES[p.state],
    author: actorOf(p.author),
    baseSha: p.baseRef?.target.oid ?? p.baseRefOid,
    mustBeCurrent: mustBeCurrent(p),
    canPush: canPush(p),
    readySince: Math.max(p.createdAt, ...p.timelineItems.nodes.map((n) => n.createdAt)),
    autoMerge:
      armed === null
        ? null
        : {
            at: armed.enabledAt,
            // A person's arming settles older holds. If nobody knows who it was, it must not.
            by: armed.enabledBy ?? ({ login: 'ghost', kind: 'bot', canWrite: false } as const),
          },
  } satisfies Partial<PrFacts>
}

const freshness = z.object({
  repository: z.object({
    pullRequest: z.object({
      headRefOid: text,
      baseRef: z.object({ compare: z.object({ behindBy: z.int() }).nullable() }).nullable(),
    }),
  }),
})

// Comes last, so that a push during the other reads does not go unseen.
export const readFreshness = async (
  gh: Gh,
  repo: string,
  pr: number,
  sha: string,
): Promise<{ readonly headSha: string; readonly behindBase: boolean }> => {
  const { repository } = await gh.graphql(FRESHNESS, { ...splitRepo(repo), number: pr, sha }, freshness)
  const { headRefOid: headSha, baseRef: base } = repository.pullRequest
  // Not comparable counts as behind. Without a base branch there is nothing to be behind of.
  return { headSha, behindBase: base !== null && base.compare?.behindBy !== 0 }
}
