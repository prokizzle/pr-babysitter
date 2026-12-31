// What a PR changes.
import { z } from 'zod'
import type { ChangedFile } from '../../protocol/forge.js'
import { GhError, type Gh } from './gh.js'
import { run, type Environment } from './process.js'

const TOO_LARGE = 406

const file = z.object({
  filename: z.string().min(1), status: z.string(), patch: z.string().optional(), previous_filename: z.string().min(1).optional(),
})

export interface ListedFile extends ChangedFile {
  // The path before it was renamed.
  readonly former: string | null
}

// GitHub lists at most 3000 files and does not say that there are more.
export const readFiles = async (
  gh: Gh,
  repo: string,
  pr: number,
  expected: number,
): Promise<readonly ListedFile[]> => {
  const files = await gh.list(`repos/${repo}/pulls/${pr}/files?per_page=100`, file)
  if (files.length !== expected)
    throw new GhError(`GitHub listed ${files.length} of ${expected} changed files`)
  return files.map((f) => ({ path: f.filename, status: f.status, patch: f.patch ?? null, former: f.previous_filename ?? null }))
}

// Stays the same when the PR is rebased without a change of its own. null: there is none.
export const readPatchId = async (
  gh: Gh,
  repo: string,
  pr: number,
  env: Environment,
  signal: AbortSignal,
): Promise<string | null> => {
  const diff = await gh.diff(`repos/${repo}/pulls/${pr}`).catch((error: unknown) => {
    if (error instanceof GhError && error.status === TOO_LARGE) return ''
    throw error
  })
  const { code, stdout, stderr } = await run('git', ['patch-id', '--stable'], { env, signal, input: diff })
  if (code !== 0) throw new GhError(`git patch-id: ${stderr}`)
  return stdout.split(' ')[0] || null
}
