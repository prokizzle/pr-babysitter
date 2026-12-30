// GitHub leaves out the patch of a file that only moved, that is binary, or whose change is large. In a risky place,
// such as a folder of migrations, that would always be a question to the owner. Git in the owner's clone knows more. It
// only gets new objects: no branch, no setting and no file of the clone changes.
import { isRiskyPlace, type ChangedFile, type PrRef } from '../../protocol/forge.js'
import type { ListedFile } from './diff.js'
import { GhError, reasonOf } from './gh.js'
import { gitEnvironment, run, type Environment } from './process.js'

// The patterns for deletions have to read all of it at each look, whatever a stranger wrote there.
const LONGEST_PATCH = 300_000
// A read of the whole PR may take three. If the server is slow, only these patches are missing.
const LONGEST_WAIT_MS = 60_000
const OPTIONS = ['-U3', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short'] as const

export interface Commits {
  readonly baseBranch: string
  readonly baseSha: string
  readonly headSha: string
}

type Git = (...args: readonly string[]) => Promise<string>

const createGit = (env: Environment, cwd: string, signal: AbortSignal): Git => async (...args) => {
  // Names of files are no patterns.
  const { code, stdout, stderr } = await run('git', ['--literal-pathspecs', ...args], { cwd, env: gitEnvironment(env), signal })
  if (code !== 0) throw new GhError(`git ${args[0]} failed: ${stderr.trim()}`)
  return stdout
}

const hasCommits = async (git: Git, ...shas: readonly string[]): Promise<boolean> => {
  try {
    for (const sha of shas) await git('cat-file', '-e', `${sha}^{commit}`)
    return true
  } catch {
    return false
  }
}

// A URL and not the name of a remote, so that no branch of the owner moves. Another server with a repo of this name
// would not have the commits.
const urlOf = async (git: Git, repo: string): Promise<string> => {
  const names = (await git('remote')).split('\n').filter(Boolean)
  const urls = await Promise.all(names.map(async (name) => (await git('remote', 'get-url', name)).trim()))
  const isOf = (url: string): boolean => {
    const path = url.toLowerCase().replace(/(?:\.git)?\/?$/, '')
    return ['/', ':'].some((before) => path.endsWith(`${before}${repo.toLowerCase()}`))
  }
  const found = urls.find(isOf)
  if (found === undefined) throw new GhError(`the clone has no remote for ${repo}`)
  return found
}

const fetchCommits = async (git: Git, { repo, pr }: PrRef, { baseBranch, baseSha, headSha }: Commits): Promise<void> => {
  if (await hasCommits(git, baseSha, headSha)) return
  const refs = [`refs/pull/${pr}/head`, `refs/heads/${baseBranch}`]
  await git('fetch', '-q', '--no-tags', '--no-write-fetch-head', '--recurse-submodules=no', await urlOf(git, repo), ...refs)
  if (!(await hasCommits(git, baseSha, headSha))) throw new GhError('the commits of the PR are not where GitHub names them')
}

// As GitHub gives it: without the lines before the first `@@`. Each line of the content has a sign before it, so none
// can look like one of those. null: git does not show the change either.
const withoutHeaders = (output: string): string | null => {
  let isContent = false
  const lines = output.split('\n').map((line) => {
    if (line.startsWith('diff --git ')) isContent = false
    if (line.startsWith('@@')) isContent = true
    return { line, isContent }
  })
  const isHidden = output === '' || lines.some((l) => !l.isContent && l.line.startsWith('Binary files '))
  return isHidden ? null : lines.filter((l) => l.isContent && l.line !== '').map((l) => l.line).join('\n')
}

// A file that moved can have another effect in its new place, so all of it counts as new. What was changed on the way
// comes before it, because only that shows what was taken out.
const patchOf = async (git: Git, from: string, to: string, { path, former }: ListedFile): Promise<string | null> => {
  const whole = withoutHeaders(await git('diff', ...OPTIONS, '--no-renames', from, to, '--', path))
  const change = former === null ? '' : withoutHeaders(await git('diff', ...OPTIONS, '-M', from, to, '--', former, path))
  if (whole === null || change === null) return null
  const patch = [change, whole].filter((p) => p !== '').join('\n')
  return patch.length > LONGEST_PATCH ? null : patch
}

const isIncomplete = ({ path, patch, former }: ListedFile): boolean => isRiskyPlace(path) && (patch === null || former !== null)
const asGiven = ({ path, status, patch }: ListedFile): ChangedFile => ({ path, status, patch })

/** The files with the patches that GitHub left out. One that git cannot tell either stays null, and that is a question. */
export const withMissingPatches = async (
  env: Environment,
  ref: PrRef,
  commits: Commits,
  files: readonly ListedFile[],
  signal: AbortSignal,
): Promise<readonly ChangedFile[]> => {
  if (!files.some(isIncomplete)) return files.map(asGiven)
  const git = createGit(env, ref.path, AbortSignal.any([signal, AbortSignal.timeout(LONGEST_WAIT_MS)]))
  try {
    await fetchCommits(git, ref, commits)
    const from = (await git('merge-base', commits.baseSha, commits.headSha)).trim()
    let filled: readonly ChangedFile[] = []
    for (const file of files)
      filled = [...filled, isIncomplete(file) ? { ...asGiven(file), patch: await patchOf(git, from, commits.headSha, file) } : asGiven(file)]
    return filled
  } catch (error) {
    signal.throwIfAborted()
    console.error(`could not read the missing patches of ${ref.repo}#${ref.pr} with git: ${reasonOf(error)}`)
    return files.map((f) => (isIncomplete(f) ? { ...asGiven(f), patch: null } : asGiven(f)))
  }
}
