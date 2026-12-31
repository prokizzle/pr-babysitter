// The cheap look at a repo: all open PRs, and whether the default branch is red.
import { z } from 'zod'
import type { Clone, Overview, PrSummary } from '../../protocol/forge.js'
import { graphqlActor } from './actors.js'
import { countChecks, rollup } from './checks.js'
import { allPages, GhError, pageOf, reasonOf, splitRepo, type Gh } from './gh.js'
import { RateLimited, usedUpLimit } from './limits.js'
import { OVERVIEW } from './queries.js'

type Rate = Overview['rate']
type Health = Overview['health']

const REVIEW_DECISIONS: ReadonlyMap<string | null, PrSummary['reviewDecision']> = new Map([
  [null, 'none'],
  ['APPROVED', 'approved'],
  ['CHANGES_REQUESTED', 'changes_requested'],
])
const MERGEABLE: ReadonlyMap<string, PrSummary['mergeable']> = new Map([
  ['MERGEABLE', 'yes'],
  ['CONFLICTING', 'no'],
])

export const time = z.iso.datetime({ offset: true }).transform((text) => Date.parse(text))
const text = z.string()

export const summaryFields = {
  number: z.int(),
  title: text,
  url: text,
  headRefOid: text,
  headRefName: text,
  baseRefName: text,
  isDraft: z.boolean(),
  isCrossRepository: z.boolean(),
  isInMergeQueue: z.boolean(),
  mergeable: text,
  reviewDecision: text.nullable(),
  updatedAt: text,
  autoMergeRequest: z.object({ enabledAt: time, enabledBy: graphqlActor.nullable() }).nullable(),
  labels: z.object({ pageInfo: z.object({ hasNextPage: z.boolean() }), nodes: z.array(z.object({ name: text })) }).nullable(),
  statusCheckRollup: rollup,
}
const summaryShape = z.object(summaryFields)

// One that is not shown could ask to wait.
const toLabels = (labels: z.output<typeof summaryShape>['labels']): PrSummary['labels'] => {
  if (labels === null) return { ok: false, reason: 'GitHub did not show them' }
  if (labels.pageInfo.hasNextPage) return { ok: false, reason: 'there are more than 100. Remove some' }
  return { ok: true, value: labels.nodes.map((l) => l.name) }
}

export const toSummary = (p: z.output<typeof summaryShape>): PrSummary => ({
  number: p.number,
  title: p.title,
  url: p.url,
  headSha: p.headRefOid,
  headBranch: p.headRefName,
  baseBranch: p.baseRefName,
  draft: p.isDraft,
  fromFork: p.isCrossRepository,
  mergeable: MERGEABLE.get(p.mergeable) ?? 'unknown',
  reviewDecision: REVIEW_DECISIONS.get(p.reviewDecision) ?? 'required',
  // GitHub merges a PR in the merge queue by itself too, and shows no auto-merge for it.
  armed: p.autoMergeRequest !== null || p.isInMergeQueue,
  ...countChecks(p.statusCheckRollup),
  labels: toLabels(p.labels),
  updatedAt: p.updatedAt,
})

const overviewShape = z.object({
  rateLimit: z.object({ limit: z.int(), remaining: z.int(), resetAt: time }),
  repository: z.object({
    defaultBranchRef: z.object({ name: z.string().min(1), target: z.object({ oid: z.string().min(1) }) }).nullable(),
    pullRequests: pageOf(summaryShape),
  }),
})
type Answer = z.output<typeof overviewShape>

// GitHub gives up after 10 seconds. A page of PRs with very many checks can take longer.
const PAGE_SIZES = [100, 50, 20] as const
const isTooMuch = (error: unknown): boolean =>
  error instanceof GhError && (error.status === 502 || error.status === 504)

// `sizes` remembers what a repo can take, so that it is not asked for too much every minute.
const readPrs = async (gh: Gh, repo: string, sizes: Map<string, number>) => {
  let last: Answer | null = null
  const ask = async (after: string | null, size: number): Promise<Answer> => {
    try {
      return await gh.graphql(OVERVIEW, { ...splitRepo(repo), size, after }, overviewShape)
    } catch (error) {
      const smaller = PAGE_SIZES.find((s) => s < size)
      if (smaller === undefined || !isTooMuch(error)) throw error
      sizes.set(repo, smaller)
      return ask(after, smaller)
    }
  }
  const nodes = await allPages(async (after) => {
    last = await ask(after, sizes.get(repo) ?? PAGE_SIZES[0])
    return last.repository.pullRequests
  })
  return { prs: nodes.map(toSummary), last: last as Answer | null }
}

const RUNS_PER_PAGE = 100
const FINE: ReadonlySet<string | null> = new Set(['success', 'skipped', 'neutral'])

const runShape = z.object({
  id: z.int(),
  name: text.nullable(),
  workflow_id: z.int().nullable(),
  status: text.nullable(),
  conclusion: text.nullable(),
  created_at: time,
  html_url: text,
})
type Run = z.output<typeof runShape>
const runsShape = z.object({ total_count: z.int(), workflow_runs: z.array(runShape) })

const rateIn = (headers: ReadonlyMap<string, string>): Rate | null => {
  const [limit, remaining, reset] = ['limit', 'remaining', 'reset'].map((name) =>
    Number(headers.get(`x-ratelimit-${name}`) ?? Number.NaN))
  if (!Number.isInteger(limit) || !Number.isInteger(remaining) || !Number.isInteger(reset)) return null
  return { limit: Number(limit), remaining: Number(remaining), resetsAt: Number(reset) * 1000 }
}

// The latest push run of each workflow on the head of the default branch. Workflows are told apart by
// their ID, because two of them can have the same name.
const latestRuns = (runs: readonly Run[]): readonly Run[] => {
  const byAge = runs.toSorted((a, b) => a.created_at - b.created_at || a.id - b.id)
  return [...new Map(byAge.map((r) => [r.workflow_id ?? r.name, r])).values()]
}

const healthOf = (branch: string, sha: string, runs: readonly Run[]): Health => {
  const latest = latestRuns(runs)
  const done = latest.filter((r) => r.status === 'completed')
  const red = done.filter((r) => !FINE.has(r.conclusion)).map((r) => ({ workflow: r.name ?? 'a workflow', url: r.html_url }))
  return { branch, sha, red, pending: done.length < latest.length, completed: done.length > 0 }
}

const readHealth = async (
  gh: Gh,
  repo: string,
  branch: string,
  sha: string,
): Promise<{ readonly health: Health; readonly rate: Rate | null }> => {
  const query = `head_sha=${sha}&branch=${encodeURIComponent(branch)}&event=push&per_page=${RUNS_PER_PAGE}`
  let runs: readonly Run[] = []
  for (let page = 1; ; page += 1) {
    const { value, headers } = await gh.get(`repos/${repo}/actions/runs?${query}&page=${page}`, runsShape)
    runs = [...runs, ...value.workflow_runs]
    if (value.workflow_runs.length < RUNS_PER_PAGE || runs.length >= value.total_count)
      return { health: healthOf(branch, sha, runs), rate: rateIn(headers) }
  }
}

// Both have their own limit, and the program needs both.
const scarcer = (a: Rate, b: Rate | null): Rate =>
  b !== null && b.remaining / b.limit < a.remaining / a.limit ? b : a

export const createOverview = () => {
  const sizes = new Map<string, number>()
  return async (gh: Gh, { repo }: Clone): Promise<Overview> => {
    const { prs, last } = await readPrs(gh, repo, sizes).catch(async (error: unknown) => {
      const limit = await usedUpLimit(gh)
      throw limit === null ? error : new RateLimited(limit.resetsAt)
    })
    if (last === null) throw new GhError('GitHub gave no answer')
    const { limit, remaining, resetAt } = last.rateLimit
    const rate = { limit, remaining, resetsAt: resetAt }
    const branch = last.repository.defaultBranchRef
    if (branch === null) return { prs, health: null, rate }
    const push = await readHealth(gh, repo, branch.name, branch.target.oid).catch(async (error: unknown) => {
      console.error(`could not read the runs on ${branch.name} of ${repo}: ${reasonOf(error)}`)
      return { health: null, rate: await usedUpLimit(gh) }
    })
    return { prs, health: push.health, rate: scarcer(rate, push.rate) }
  }
}
