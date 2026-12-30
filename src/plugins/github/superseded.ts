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
// Only an issue may lack the fields of a PR. A PR without them is an error, or it would count as "no newer PR".
const issue = z.object({ __typename: z.literal('Issue') })
const reference = z.object({ source: z.discriminatedUnion('__typename', [pull, issue]) })
type Pull = z.output<typeof pull>

const referencesOfPr = z.object({
  repository: z.object({ pullRequest: z.object({ timelineItems: pageOf(reference) }) }),
})

// Anybody can write this text. The spaces are counted, because a long run of them would take seconds of the only thread.
const NAMES = /\b(?:supersed(?:es?|ing)|replac(?:es?|ing))(?:\s{0,5}:)?\s{1,5}(?:([\w.-]+\/[\w.-]+)?#|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/)(\d+)\b/gi

export const replaces = (p: Pick<Pull, 'title' | 'body'>, repo: string, pr: number): boolean =>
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
  const newer = references
    .flatMap(({ source }) => (source.__typename === 'PullRequest' ? [source] : []))
    .filter(
      (p) =>
        p.repository.nameWithOwner.toLowerCase() === repo.toLowerCase() &&
        p.number > pr &&
        (p.state === 'OPEN' || p.state === 'MERGED'),
    )
  // The rights come first, so that the text of a stranger is not even searched.
  const mayReplace = await Promise.all(
    newer.map(async ({ author }) => author !== null && (await canWrite(actorOf(author).login))),
  )
  const replacing = newer.filter((p, i) => mayReplace[i] === true && replaces(p, repo, pr)).map((p) => p.number)
  return replacing.length === 0 ? null : Math.max(...replacing)
}
