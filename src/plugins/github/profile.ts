// How a repo works. It changes rarely, so the program asks for it rarely.
import { z } from 'zod'
import type { Clone, RepoProfile } from '../../protocol/forge.js'
import { graphqlActor } from './actors.js'
import { splitRepo, type Gh } from './gh.js'
import { PROFILE } from './queries.js'

const flag = z.boolean()

const rule = z.object({ parameters: z.object({ allowedMergeMethods: z.array(z.string()).nullish() }).nullable() })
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
    squashMergeAllowed: flag,
    rebaseMergeAllowed: flag,
    mergeCommitAllowed: flag,
    mergeQueue: z.object({ id: z.string() }).nullable(),
    defaultBranchRef: z.object({ rules: z.object({ nodes: z.array(rule) }).nullable() }).nullable(),
    pullRequests: z.object({ nodes: z.array(recentPr) }),
    object: z.object({ entries: z.array(workflowFile) }).nullable(),
  }),
})
type Repo = z.output<typeof answer>['repository']

const methodsOf = (r: Repo): RepoProfile['methods'] => {
  const limits = (r.defaultBranchRef?.rules?.nodes ?? []).flatMap((n) => {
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
  const recent = repository.pullRequests.nodes
  const reviewers = recent.flatMap((p) => p.reviews?.nodes.map((r) => r.author) ?? [])
  return {
    viewer: viewer.login,
    methods: methodsOf(repository),
    reviewBots: [...new Set(reviewers.filter((a) => a.kind === 'bot').map((a) => a.login))],
    runsChecksOnPrs: (repository.object?.entries ?? []).some(mayRunOnPrs),
    recentPrsHadChecks: recent.some((p) => (p.statusCheckRollup?.contexts.totalCount ?? 0) > 0),
    mergeQueue: repository.mergeQueue !== null,
  }
}
