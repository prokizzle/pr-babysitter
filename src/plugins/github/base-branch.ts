// Whether a merge into the base branch gets any further. The branch of another PR waits for that PR, and leads
// nowhere once it has ended: GitHub keeps the branch unless the repo is set to delete it.
import { z } from 'zod'
import type { PrFacts } from '../../protocol/forge.js'
import { allPages, pageOf, splitRepo, type Gh } from './gh.js'
import type { PullRequest } from './pull-request.js'
import { PRS_OF_BRANCH } from './queries.js'

// Under one of these rules nobody can push work to the branch directly. Others, such as the one against force pushes,
// say nothing about what the branch is for.
const ONLY_BY_PR: ReadonlySet<string> = new Set([
  'PULL_REQUEST', 'MERGE_QUEUE', 'UPDATE', 'LOCK_BRANCH', 'REQUIRED_STATUS_CHECKS', 'REQUIRED_WORKFLOW_STATUS_CHECKS', 'WORKFLOWS',
])

const HEADS = 'refs/heads/'
// They hold for the branch of every PR too, whatever they ask for, so they do not tell which branch stays.
const EVERY_BRANCH: ReadonlySet<string> = new Set(['*', '**', '**/*'].flatMap((p) => [p, `${HEADS}${p}`]).concat('~ALL'))

type BaseRef = NonNullable<PullRequest['baseRef']>

const isKeptByClassic = (rule: BaseRef['refUpdateRule'], branch: string): boolean => {
  if (rule === null) return false
  if (rule.pattern === branch) return true
  const asks = rule.requiredApprovingReviewCount !== null || (rule.requiredStatusCheckContexts ?? []).length > 0
  return asks && !EVERY_BRANCH.has(rule.pattern)
}

// `include` is unknown for a ruleset that the organization does not show.
const isKeptByRuleset = ({ type, repositoryRuleset }: NonNullable<BaseRef['rules']>['nodes'][number], branch: string): boolean => {
  const include = repositoryRuleset?.conditions.refName?.include ?? []
  if (include.includes(`${HEADS}${branch}`)) return true
  return ONLY_BY_PR.has(type) && include.length > 0 && !include.some((p) => EVERY_BRANCH.has(p))
}

// The default branch, and one that is protected by a rule that names it, or by a narrower pattern under which work
// only comes in by a PR. Only a yes is known for sure, and a no at worst makes the PR wait.
export const isLasting = ({ baseRefName: branch, defaultBranch, baseRef }: PullRequest): boolean =>
  branch === defaultBranch ||
  isKeptByClassic(baseRef?.refUpdateRule ?? null, branch) ||
  (baseRef?.rules?.nodes ?? []).some((rule) => isKeptByRuleset(rule, branch))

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
