// Whether a merge into the base branch gets any further. The branch of another PR waits for that PR, and leads
// nowhere once it has ended: GitHub keeps the branch unless the repo is set to delete it.
import { z } from 'zod'
import type { PrFacts } from '../../protocol/forge.js'
import { allPages, pageOf, splitRepo, type Gh } from './gh.js'
import type { PullRequest } from './pull-request.js'
import { PRS_OF_BRANCH } from './queries.js'

// Under one of these rules nobody can push work to the branch directly, so it is no branch of a PR. Others, such as
// the one against force pushes, often hold for every branch of a repo.
const ONLY_BY_PR: ReadonlySet<string> = new Set([
  'PULL_REQUEST', 'MERGE_QUEUE', 'UPDATE', 'LOCK_BRANCH', 'REQUIRED_STATUS_CHECKS', 'REQUIRED_WORKFLOW_STATUS_CHECKS', 'WORKFLOWS',
])

// The default branch, and a protected one: by a rule that names it, or by one that work branches cannot have. Only a
// yes is known for sure, and a no at worst makes the PR wait.
export const isLasting = ({ baseRefName: branch, defaultBranch, baseRef }: PullRequest): boolean => {
  if (branch === defaultBranch) return true
  const rule = baseRef?.refUpdateRule ?? null
  const isProtected = rule !== null &&
    (rule.pattern === branch || rule.requiredApprovingReviewCount !== null || (rule.requiredStatusCheckContexts ?? []).length > 0)
  return isProtected || (baseRef?.rules?.nodes ?? []).some(({ type, repositoryRuleset }) =>
    ONLY_BY_PR.has(type) || repositoryRuleset?.conditions.refName?.include.includes(`refs/heads/${branch}`) === true)
}

const answer = z.object({
  repository: z.object({
    pullRequests: pageOf(z.object({
      number: z.int(),
      state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
      isCrossRepository: z.boolean(),
    })),
  }),
})

// A fork can give its branch any name, also that of a base branch, so its PRs say nothing.
export const readBasePr = async (gh: Gh, repo: string, pull: PullRequest): Promise<PrFacts['basePr']> => {
  if (isLasting(pull)) return null
  const variables = { ...splitRepo(repo), branch: pull.baseRefName }
  const all = await allPages(async (after) =>
    (await gh.graphql(PRS_OF_BRANCH, { ...variables, after }, answer)).repository.pullRequests)
  const own = all.filter((p) => !p.isCrossRepository)
  const newest = own.find((p) => p.state === 'OPEN') ?? own[0]
  return newest === undefined ? null : { number: newest.number, isOpen: newest.state === 'OPEN' }
}
