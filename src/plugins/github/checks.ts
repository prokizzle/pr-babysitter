// What counts as passed, pending and failed. An unknown word never counts as passed.
import { z } from 'zod'
import type { Check } from '../../protocol/forge.js'
import { allPages, pageOf, splitRepo, type Gh } from './gh.js'
import { CHECKS } from './queries.js'

type State = Check['state']

const PASSED: ReadonlySet<string> = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const PENDING: ReadonlySet<string> = new Set(['PENDING', 'EXPECTED'])
// Besides those, the states of a run that has not ended.
const UNFINISHED: ReadonlySet<string> = new Set([...PENDING, 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED'])

const count = z.int().nonnegative()
const counted = z.array(z.object({ state: z.string(), count })).nullable()

export const rollup = z
  .object({
    contexts: z.object({ totalCount: count, checkRunCountsByState: counted, statusContextCountsByState: counted }),
  })
  .nullable()

const sum = (counts: z.output<typeof counted>, states: ReadonlySet<string>): number =>
  (counts ?? []).filter((c) => states.has(c.state)).reduce((total, c) => total + c.count, 0)

export const countChecks = (
  checks: z.output<typeof rollup>,
): { readonly failed: number; readonly pending: number; readonly total: number } => {
  if (checks === null) return { failed: 0, pending: 0, total: 0 }
  const { totalCount: total, checkRunCountsByState: runs, statusContextCountsByState: statuses } = checks.contexts
  const pending = sum(runs, UNFINISHED) + sum(statuses, PENDING)
  const passed = sum(runs, PASSED) + sum(statuses, PASSED)
  // Everything else, also what GitHub counts only in the total.
  return { failed: Math.max(0, total - pending - passed), pending, total }
}

const checkRun = z.object({
  __typename: z.literal('CheckRun'),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  detailsUrl: z.string().nullable(),
  checkSuite: z
    .object({
      workflowRun: z
        .object({ databaseId: z.int(), runAttempt: count, workflow: z.object({ name: z.string() }) })
        .nullable(),
    })
    .nullable(),
})
const statusContext = z.object({
  __typename: z.literal('StatusContext'),
  context: z.string(),
  state: z.string(),
  targetUrl: z.string().nullable(),
})
const context = z.discriminatedUnion('__typename', [checkRun, statusContext])

const checksOfPr = z.object({
  repository: z.object({
    pullRequest: z.object({ statusCheckRollup: z.object({ contexts: pageOf(context) }).nullable() }),
  }),
})

const stateOf = (word: string | null, isFinished: boolean): State => {
  if (!isFinished) return 'pending'
  return word !== null && PASSED.has(word) ? 'passed' : 'failed'
}

const toCheck = (c: z.output<typeof context>): Check => {
  if (c.__typename === 'StatusContext') {
    const state = stateOf(c.state, !PENDING.has(c.state))
    return { name: c.context, state, runId: null, attempt: null, link: c.targetUrl }
  }
  const run = c.checkSuite?.workflowRun ?? null
  return {
    name: run === null ? c.name : `${run.workflow.name} / ${c.name}`,
    state: stateOf(c.conclusion, c.status === 'COMPLETED'),
    runId: run === null ? null : String(run.databaseId),
    attempt: run?.runAttempt ?? null,
    link: c.detailsUrl,
  }
}

const NO_CHECKS = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }

export const readChecks = async (gh: Gh, repo: string, pr: number): Promise<readonly Check[]> => {
  const all = await allPages(async (after) => {
    const answer = await gh.graphql(CHECKS, { ...splitRepo(repo), number: pr, after }, checksOfPr)
    return answer.repository.pullRequest.statusCheckRollup?.contexts ?? NO_CHECKS
  })
  return all.map(toCheck)
}
