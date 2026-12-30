// Who was asked for a review, and when.
import { z } from 'zod'
import type { ReviewRequest } from '../../protocol/forge.js'
import { actorOf } from './actors.js'
import { allPages, GhError, pageOf, splitRepo, type Gh, type Page } from './gh.js'
import { time } from './overview.js'
import { REVIEW_REQUEST_EVENTS, REVIEW_REQUESTS, TEAM_MEMBERS } from './queries.js'

const text = z.string()
const team = { id: text, combinedSlug: text }
const reviewer = z.discriminatedUnion('__typename', [
  z.object({ __typename: z.enum(['User', 'Mannequin']), login: text }),
  z.object({ __typename: z.literal('Bot'), login: text, databaseId: z.int().nullish() }),
  z.object({ __typename: z.literal('Team'), ...team }),
  z.object({ __typename: z.literal('EnterpriseTeam'), ...team }),
])
type Reviewer = z.output<typeof reviewer>

// null: the viewer may not see who it is, or the account is gone.
const request = z.object({ requestedReviewer: reviewer.nullable() })
const requestsOfPr = z.object({
  repository: z.object({ pullRequest: z.object({ reviewRequests: pageOf(request) }) }),
})
const eventsOfPr = z.object({
  repository: z.object({
    pullRequest: z.object({ timelineItems: pageOf(request.extend({ createdAt: time })) }),
  }),
})
const membersOfTeam = z.object({
  node: z.object({ members: pageOf(z.object({ login: text })) }),
})

const kindOf = (r: Reviewer): ReviewRequest['kind'] => {
  if ('combinedSlug' in r) return 'team'
  return r.__typename === 'Bot' ? 'bot' : 'person'
}
const nameOf = (r: Reviewer): string => ('combinedSlug' in r ? r.combinedSlug : actorOf(r).login)
const keyOf = (r: Reviewer): string => `${kindOf(r)} ${nameOf(r)}`

// GitHub does not list the members of a team of the enterprise here. Without members, no review answers
// the request until GitHub itself drops it.
const membersOf = async (gh: Gh, r: Reviewer): Promise<readonly string[]> => {
  if (r.__typename !== 'Team') return []
  const members = await allPages(async (after) =>
    (await gh.graphql(TEAM_MEMBERS, { id: r.id, after }, membersOfTeam)).node.members)
  return members.map((m) => m.login)
}

// `otherwise` is the time for a request without an event.
export const readRequests = async (
  gh: Gh,
  repo: string,
  pr: number,
  otherwise: number,
): Promise<readonly ReviewRequest[]> => {
  const variables = { ...splitRepo(repo), number: pr }
  const requested = await allPages(
    async (after) =>
      (await gh.graphql(REVIEW_REQUESTS, { ...variables, after }, requestsOfPr)).repository.pullRequest.reviewRequests,
  )
  if (requested.length === 0) return []
  const events = await allPages(
    async (after): Promise<Page<z.output<typeof request> & { readonly createdAt: number }>> =>
      (await gh.graphql(REVIEW_REQUEST_EVENTS, { ...variables, after }, eventsOfPr)).repository.pullRequest
        .timelineItems,
  )
  const times = (key: string): readonly number[] =>
    events.flatMap((e) => (e.requestedReviewer !== null && keyOf(e.requestedReviewer) === key ? [e.createdAt] : []))
  return Promise.all(
    requested.map(async ({ requestedReviewer: r }) => {
      if (r === null) throw new GhError('GitHub does not show who one of the requested reviewers is')
      const asked = times(keyOf(r))
      return {
        name: nameOf(r),
        kind: kindOf(r),
        members: await membersOf(gh, r),
        at: asked.length === 0 ? otherwise : Math.max(...asked),
      }
    }),
  )
}
