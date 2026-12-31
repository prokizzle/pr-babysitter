// The smaller reads: which repo a clone is of, which PRs merged, one file, and one log.
import { open, rm, stat } from 'node:fs/promises'
import { z } from 'zod'
import type { Clone } from '../../protocol/forge.js'
import { GhError, splitRepo, type Gh, type GraphqlError } from './gh.js'
import { merged, READ_FILE } from './queries.js'

const identity = z.object({
  nameWithOwner: z.string(),
  defaultBranchRef: z.object({ name: z.string() }),
})

export const identify = async (gh: Gh, path: string): Promise<{ readonly repo: string; readonly defaultBranch: string }> => {
  const output = await gh.command(['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef'], { cwd: path })
  const { nameWithOwner, defaultBranchRef } = identity.parse(JSON.parse(output))
  return { repo: nameWithOwner, defaultBranch: defaultBranchRef.name }
}

const PRS_PER_QUERY = 100
const states = z.object({ repository: z.record(z.string(), z.object({ state: z.string().optional() }).nullable()) })
// A number that never existed. Without the repo itself, nothing is known.
const isMissingPr = ({ type, path }: GraphqlError): boolean => type === 'NOT_FOUND' && path?.length === 2

export const readMerged = async (gh: Gh, { repo }: Clone, prs: readonly number[]): Promise<readonly number[]> => {
  const all = [...new Set(prs)]
  const groups = Array.from({ length: Math.ceil(all.length / PRS_PER_QUERY) }, (_, i) =>
    all.slice(i * PRS_PER_QUERY, (i + 1) * PRS_PER_QUERY))
  const answers = await Promise.all(
    groups.map(async (group) => {
      const { repository } = await gh.graphql(merged(group), splitRepo(repo), states, isMissingPr)
      return group.filter((pr) => repository[`pr${pr}`]?.state === 'MERGED')
    }),
  )
  return answers.flat()
}

const fileAnswer = z.object({
  repository: z.object({
    object: z
      .object({ __typename: z.string(), text: z.string().nullish(), isTruncated: z.boolean().optional() })
      .nullable(),
  }),
})

export const readRepoFile = async (gh: Gh, { repo }: Clone, file: string): Promise<{ readonly text: string | null }> => {
  const variables = { ...splitRepo(repo), expression: `HEAD:${file}` }
  const { object } = (await gh.graphql(READ_FILE, variables, fileAnswer)).repository
  if (object === null) return { text: null }
  if (typeof object.text !== 'string' || object.isTruncated === true)
    throw new GhError(`${file} is not a text file that can be read in full`)
  return { text: object.text }
}

const OWNER_ONLY = 0o600

// Straight into the file, because a log can be hundreds of megabytes.
export const saveLog = async (
  gh: Gh,
  { repo }: Clone,
  runId: string,
  dest: string,
): Promise<{ readonly bytes: number }> => {
  if (!/^\d+$/.test(runId)) throw new GhError(`"${runId}" is not the ID of a run`)
  // A new file, so that the mode holds and no link is followed.
  await rm(dest, { force: true })
  const file = await open(dest, 'wx', OWNER_ONLY)
  try {
    await gh.command(['run', 'view', runId, '--repo', repo, '--log-failed'], { outputTo: file.fd })
    return { bytes: (await stat(dest)).size }
  } catch (error) {
    await rm(dest, { force: true })
    throw error
  } finally {
    await file.close()
  }
}
