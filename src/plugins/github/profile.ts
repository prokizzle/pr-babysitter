// How a repo works. It changes rarely, so the program asks for it rarely.
import { z } from 'zod'
import type { Clone, RepoProfile } from '../../protocol/forge.js'
import { graphqlActor } from './actors.js'
import { allPages, pageOf, splitRepo, type Gh } from './gh.js'
import { BRANCH_RULES, PROFILE } from './queries.js'
import { isWriter, noAccess } from './rights.js'

const flag = z.boolean()

const rule = z.object({ parameters: z.object({ allowedMergeMethods: z.array(z.string()).nullish() }).nullable() })
const rulesOfBranch = z.object({ rules: pageOf(rule).nullable() })
const recentPr = z.object({
  statusCheckRollup: z.object({ contexts: z.object({ totalCount: z.int() }) }).nullable(),
  reviews: z.object({ nodes: z.array(z.object({ author: graphqlActor })) }).nullable(),
})
const workflowFile = z.object({
  // Empty for a folder.
  object: z.object({ text: z.string().nullish(), isTruncated: flag.optional() }).nullable(),
})

const answer = z.object({
  viewer: z.object({ login: z.string() }),
  repository: z.object({
    viewerPermission: z.string().nullable(),
    squashMergeAllowed: flag,
    rebaseMergeAllowed: flag,
    mergeCommitAllowed: flag,
    mergeQueue: z.object({ id: z.string() }).nullable(),
    defaultBranchRef: rulesOfBranch.nullable(),
    pullRequests: z.object({ nodes: z.array(recentPr) }),
    object: z.object({ entries: z.array(workflowFile) }).nullable(),
  }),
})
type Repo = z.output<typeof answer>['repository']
type Rule = z.output<typeof rule>

// Once there is a first page, one that is missing is an error.
const nextRules = z.object({
  repository: z.object({ defaultBranchRef: z.object({ rules: pageOf(rule) }) }),
})

// The profile brings the first page, so nearly every repo takes one request.
const readRules = async (gh: Gh, repo: string, { defaultBranchRef }: Repo): Promise<readonly Rule[]> => {
  const first = defaultBranchRef?.rules ?? null
  if (first === null) return []
  return allPages(async (after) =>
    after === null
      ? first
      : (await gh.graphql(BRANCH_RULES, { ...splitRepo(repo), after }, nextRules)).repository.defaultBranchRef.rules)
}

const methodsOf = (r: Repo, rules: readonly Rule[]): RepoProfile['methods'] => {
  const limits = rules.flatMap((n) => {
    const allowed = n.parameters?.allowedMergeMethods
    return allowed == null ? [] : [allowed]
  })
  const all = [
    ['squash', r.squashMergeAllowed],
    ['rebase', r.rebaseMergeAllowed],
    ['merge', r.mergeCommitAllowed],
  ] as const
  return all
    .filter(([name, isOn]) => isOn && limits.every((allowed) => allowed.includes(name.toUpperCase())))
    .map(([name]) => name)
}

const RUNS_ON_PRS = /\b(?:pull_request|pull_request_target|merge_group)\b/
const withoutComments = (text: string): string => text.replace(/(^|\s)#.*$/gm, '$1')

// A wrong yes makes the program wait for checks. A wrong no could let it merge before they start, so a file
// that cannot be read is a yes.
const mayRunOnPrs = (file: z.output<typeof workflowFile>): boolean => {
  const { object } = file
  if (object === null) return true
  if (object.text === undefined) return false
  return object.text === null || object.isTruncated === true || RUNS_ON_PRS.test(withoutComments(object.text))
}

export const readProfile = async (gh: Gh, { repo }: Clone): Promise<RepoProfile> => {
  const { viewer, repository } = await gh.graphql(PROFILE, splitRepo(repo), answer)
  // Here and not only for each PR, so that the gaps between two tries grow.
  if (!isWriter(repository.viewerPermission)) throw noAccess(repo)
  const recent = repository.pullRequests.nodes
  const reviewers = recent.flatMap((p) => p.reviews?.nodes.map((r) => r.author) ?? [])
  return {
    viewer: viewer.login,
    methods: methodsOf(repository, await readRules(gh, repo, repository)),
    reviewBots: [...new Set(reviewers.filter((a) => a.kind === 'bot').map((a) => a.login))],
    runsChecksOnPrs: (repository.object?.entries ?? []).some(mayRunOnPrs),
    recentPrsHadChecks: recent.some((p) => (p.statusCheckRollup?.contexts.totalCount ?? 0) > 0),
    mergeQueue: repository.mergeQueue !== null,
  }
}
