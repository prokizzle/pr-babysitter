// A newer PR that says it replaces this one.
import { z } from 'zod'
import { actorOf, graphqlAccount } from './actors.js'
import { allPages, pageOf, splitRepo, type Gh } from './gh.js'
import { REFERENCES } from './queries.js'
import type { Rights } from './rights.js'

const pull = z.object({
  __typename: z.literal('PullRequest'),
  number: z.int(),
  state: z.string(),
  title: z.string(),
  body: z.string(),
  author: graphqlAccount,
  repository: z.object({ nameWithOwner: z.string() }),
})
const reference = z.object({ source: z.union([pull, z.object({ __typename: z.string() })]) })
type Pull = z.output<typeof pull>

const referencesOfPr = z.object({
  repository: z.object({ pullRequest: z.object({ timelineItems: pageOf(reference) }) }),
})

const NAMES = /\b(?:supersed(?:es?|ing)|replac(?:es?|ing))\s*:?\s+(?:([\w.-]+\/[\w.-]+)?#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/)(\d+)\b/gi

const replaces = (p: Pull, repo: string, pr: number): boolean =>
  [...`${p.title}\n${p.body}`.matchAll(NAMES)].some(
    ([, short, long, number]) =>
      Number(number) === pr && (short ?? long ?? repo).toLowerCase() === repo.toLowerCase(),
  )

export const readSupersededBy = async (
  gh: Gh,
  repo: string,
  pr: number,
  canWrite: Rights,
): Promise<number | null> => {
  const references = await allPages(
    async (after) =>
      (await gh.graphql(REFERENCES, { ...splitRepo(repo), number: pr, after }, referencesOfPr)).repository.pullRequest
        .timelineItems,
  )
  const newestFirst = references
    .flatMap(({ source }) => ('number' in source ? [source] : []))
    .filter(
      (p) =>
        p.repository.nameWithOwner.toLowerCase() === repo.toLowerCase() &&
        p.number > pr &&
        (p.state === 'OPEN' || p.state === 'MERGED') &&
        replaces(p, repo, pr),
    )
    .toSorted((a, b) => b.number - a.number)
  for (const p of newestFirst)
    if (p.author !== null && (await canWrite(actorOf(p.author).login))) return p.number
  return null
}
