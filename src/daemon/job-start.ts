// What a job needs before its first agent runs: the log of its check, and a worktree that is as the program left it.
import { onlyReads } from '../core/agent-use.js'
import { reasonOf } from './context.js'
import { logIn, removeFolder } from './job-folder.js'
import { waits, type EndedJob, type JobDeps, type JobToRun } from './job-types.js'
import type { Log } from './plugin-host.js'
import { diagnoseInput } from './prompts/diagnose-ci.js'
import { guardWorktree } from './worktree-guard.js'

type Worktree = JobToRun['workspace']

// Files of the PR are words of its author, so nobody else's comments are read next to them.
export const worktreeFor = ({ request: { kind }, workspace }: JobToRun): Worktree => {
  if (workspace === null && !onlyReads(kind)) throw new Error(`the job ${kind} needs a worktree`)
  return kind === 'read_comments' ? null : workspace
}

export const discardWorktree = async (path: string, log: Log): Promise<void> => {
  try {
    await removeFolder(path)
  } catch (error) {
    log(`the worktree ${path} cannot be removed: ${reasonOf(error)}`)
  }
}

const saveLog = async ({ forge }: JobDeps, { request, clone }: JobToRun, folder: string): Promise<EndedJob | null> => {
  if (request.kind !== 'diagnose_ci') return null
  const { runId } = diagnoseInput.parse(request.input)
  try {
    await forge.saveLog({ ...clone, runId, dest: logIn(folder) })
    return null
  } catch (error) {
    return waits('log', `the log of the check cannot be read: ${reasonOf(error)}`)
  }
}

// Another job can have left something, or the worktree is gone.
const lookAt = async (worktree: Worktree, log: Log): Promise<EndedJob | null> => {
  if (worktree === null) return null
  try {
    await guardWorktree(worktree.path, worktree.gitFile, [])
    return null
  } catch (error) {
    await discardWorktree(worktree.path, log)
    return { is: 'failed', why: 'worktree', detail: reasonOf(error), isWorktreeGone: true }
  }
}

// null: all of it is there. Otherwise the job cannot start.
export const prepare = async (deps: JobDeps, job: JobToRun, folder: string, worktree: Worktree): Promise<EndedJob | null> =>
  (await saveLog(deps, job, folder)) ?? (await lookAt(worktree, deps.log))
