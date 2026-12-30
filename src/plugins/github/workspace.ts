// A PR's code in a worktree of its own. The workflow's script does all of it, unchanged. This file decides
// when it may, and turns its words into an answer.
import { fileURLToPath } from 'node:url'
import type { WorkspaceRequest, WorkspaceResult } from '../../protocol/forge.js'
import { GhError } from './gh.js'
import { run, type Environment } from './process.js'
import { findWorktree, isUnder, type Worktree } from './worktree-records.js'

const SCRIPT = fileURLToPath(new URL('../../../vendor/babysit-prs/references/pr-branch.sh', import.meta.url))
const CONFLICTS = 2

// Hooks are code of the PR, and would run outside the sandbox. So would a file watcher that the clone names.
const GIT_CONFIG = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
] as const

const scriptEnvironment = (env: Environment, { repo, folder }: WorkspaceRequest): Environment => ({
  ...env,
  NO_COLOR: '1',
  CLICOLOR_FORCE: '0',
  GH_PROMPT_DISABLED: '1',
  GH_REPO: repo,
  PR_WORKTREES: folder,
  // Nobody is there to answer.
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_CONFIG_COUNT: String(GIT_CONFIG.length),
  ...Object.fromEntries(
    GIT_CONFIG.flatMap(([key, value], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value],
    ]),
  ),
})

const stopped = (detail: string, path: string | null = null, headSha: string | null = null): WorkspaceResult =>
  ({ status: 'stopped', path, headSha, detail })

const reasonIn = (stderr: string): string => {
  const at = stderr.indexOf('STOP: ')
  return (at === -1 ? stderr : stderr.slice(at + 'STOP: '.length)).trim() || 'the script failed without a reason'
}

const createTools = (env: Environment, p: WorkspaceRequest, signal: AbortSignal) => {
  const scriptEnv = scriptEnvironment(env, p)
  return {
    script: (...args: readonly [string, ...string[]]) => {
      const [command, ...options] = args
      return run('bash', [SCRIPT, command, String(p.pr), ...options], { cwd: p.path, env: scriptEnv, signal })
    },
    find: () => findWorktree(p.path, p.pr, env, signal),
    headOf: async (tree: string): Promise<string> => {
      const { code, stdout, stderr } = await run('git', ['rev-parse', 'HEAD'], { cwd: tree, env: scriptEnv, signal })
      if (code !== 0) throw new GhError(`cannot read ${tree}: ${stderr}`)
      return stdout.trim()
    },
  }
}
type Tools = ReturnType<typeof createTools>

const wrongHead = (tree: Worktree, expectSha: string): string =>
  `the worktree is of ${tree.recordedSha}, not of ${expectSha}`

const start = async (t: Tools, p: WorkspaceRequest): Promise<WorkspaceResult> => {
  const { code, stdout, stderr } = await t.script('start')
  if (code !== 0) return stopped(reasonIn(stderr))
  const tree = await t.find()
  if (tree === null) throw new GhError('the script made no worktree')
  if (tree.recordedSha === p.expectSha)
    return { status: 'ok', path: tree.path, headSha: await t.headOf(tree.path), detail: stdout.trim() }
  // The PR moved after the program looked at it. Nothing was done here yet.
  const removed = await t.script('leave', '--discard')
  return removed.code === 0
    ? stopped(wrongHead(tree, p.expectSha))
    : stopped(`${wrongHead(tree, p.expectSha)}, and it could not be removed: ${reasonIn(removed.stderr)}`, tree.path)
}

// The script's own `start` would mark a worktree that exists as somebody else's.
const startAgain = async (t: Tools, p: WorkspaceRequest, tree: Worktree): Promise<WorkspaceResult> => {
  if (!tree.exists) {
    // Only its record is left. This stops if the record holds commits that were not pushed.
    const { code, stderr } = await t.script('leave')
    return code === 0 ? start(t, p) : stopped(reasonIn(stderr))
  }
  const head = await t.headOf(tree.path)
  if (tree.recordedSha !== p.expectSha) return stopped(wrongHead(tree, p.expectSha), tree.path, head)
  return { status: 'ok', path: tree.path, headSha: head, detail: 'the worktree was already there' }
}

const change = async (t: Tools, p: WorkspaceRequest, tree: Worktree): Promise<WorkspaceResult> => {
  if (!tree.exists) return stopped(`the worktree ${tree.path} is gone`)
  if (tree.recordedSha !== p.expectSha)
    return stopped(wrongHead(tree, p.expectSha), tree.path, await t.headOf(tree.path))
  const { code, stdout, stderr } = await t.script(p.op)
  const at = { path: tree.path, headSha: await t.headOf(tree.path) }
  if (p.op === 'rebase' && code === CONFLICTS) return { status: 'conflicts', ...at, detail: stderr.trim() }
  if (code !== 0) return { status: 'stopped', ...at, detail: reasonIn(stderr) }
  const isLeftOut = /^not rebased:/m.test(stdout)
  return { status: isLeftOut ? 'not_rebased' : 'ok', ...at, detail: stdout.trim() }
}

const leave = async (t: Tools, p: WorkspaceRequest, tree: Worktree): Promise<WorkspaceResult> => {
  const { code, stdout, stderr } = await (p.op === 'discard' ? t.script('leave', '--discard') : t.script('leave'))
  if (code === 0) return { status: 'ok', path: null, headSha: null, detail: stdout.trim() }
  return stopped(reasonIn(stderr), tree.path)
}

export const runWorkspace = async (
  env: Environment,
  p: WorkspaceRequest,
  signal: AbortSignal,
): Promise<WorkspaceResult> => {
  const t = createTools(env, p, signal)
  const tree = await t.find()
  const isLeaving = p.op === 'leave' || p.op === 'discard'
  if (tree === null) {
    if (p.op === 'start') return start(t, p)
    if (isLeaving) return { status: 'ok', path: null, headSha: null, detail: 'there is no worktree' }
    return stopped(`PR ${p.pr} has no worktree`)
  }
  if (!(await isUnder(tree.path, p.folder)))
    return stopped(`PR ${p.pr} already has a worktree that is not the program's, at ${tree.path}`)
  if (isLeaving) return leave(t, p, tree)
  return p.op === 'start' ? startAgain(t, p, tree) : change(t, p, tree)
}
