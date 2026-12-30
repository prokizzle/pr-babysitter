// The worktree that a job works in or reads.
import { onlyReads } from '../core/agent-use.js'
import type { JobKind, PrHistory } from '../core/history.js'
import type { WorkOutput } from '../core/work-output.js'
import { reasonOf, type RepoContext } from './context.js'
import type { Look } from './look.js'
import { makeTree, update } from './worktree.js'
import { guardWorktree } from './worktree-guard.js'
import { headOf, whereStopped } from './worktree-state.js'

type Tree = NonNullable<PrHistory['workspace']>
type Begun = Pick<WorkOutput, 'startedAt' | 'how'>

export type Found = { readonly tree: Tree | null; readonly begun: Begun | null } | { readonly why: string }

// It can do its work from the words that it is given.
const NEEDS_NONE: readonly JobKind[] = ['read_comments', 'assess_irreversible']
// The files help them, but they can do without.
const CAN_DO_WITHOUT: readonly JobKind[] = ['diagnose_ci', 'decide', 'check_decision']

const recordOf = ({ journal, clone: { repo } }: RepoContext, { facts }: Look): Tree | null => journal.history(repo, facts.number).workspace

const begunIn = async ({ path, gitFile }: Tree): Promise<Begun> => {
  await guardWorktree(path, gitFile, [])
  return { startedAt: await headOf(path), how: (await whereStopped(path))?.how ?? null }
}

// What a job that changes files begins with. Without unfinished work, that is the head of the PR or a stopped rebase.
const forWriter = async (ctx: RepoContext, look: Look, tree: Tree): Promise<Found> => {
  let begun: Begun | null = null
  try {
    begun = await begunIn(tree)
  } catch (error) {
    ctx.log(`${ctx.clone.repo}#${look.facts.number}: the worktree cannot be used: ${reasonOf(error)}`)
  }
  const isAsExpected = begun !== null && (look.history.work !== null || begun.how !== null || begun.startedAt === look.facts.headSha)
  if (isAsExpected) return { tree, begun }
  update(ctx, look, { workspace: { ...tree, isSpent: true } })
  return { why: 'the worktree is not as the program left it' }
}

export const treeFor = async (ctx: RepoContext, look: Look, kind: JobKind): Promise<Found> => {
  if (NEEDS_NONE.includes(kind)) return { tree: null, begun: null }
  const { workspace } = look.history
  // Finished work is in a worktree. A new one would not have it.
  const mustExist = look.history.work !== null
  if (workspace === null && !mustExist) {
    const canDoWithout = CAN_DO_WITHOUT.includes(kind)
    if (canDoWithout && !look.facts.canPush) return { tree: null, begun: null }
    const made = await makeTree(ctx, look, false)
    if ('why' in made) return canDoWithout ? { tree: null, begun: null } : made
  }
  const tree = workspace ?? recordOf(ctx, look)
  if (tree === null) return { why: 'the worktree of the work is gone' }
  return onlyReads(kind) ? { tree, begun: null } : forWriter(ctx, look, tree)
}
