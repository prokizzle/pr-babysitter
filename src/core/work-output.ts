// What is kept about the work of an agent from its answer until its comments are answered.
import { z } from 'zod'
import type { Work } from './history.js'

const shape = z.object({
  // What it was asked for, in the words of the program or of the request. Never what its author says about it.
  facts: z.string(),
  comments: z.array(z.object({ id: z.string(), version: z.string() })),
  summary: z.string(),
  commits: z.array(z.object({ message: z.string(), paths: z.array(z.string()) })),
  items: z.array(z.object({ commentId: z.string(), result: z.enum(['fixed', 'no_change', 'already_done']), reply: z.string() })),
  // Where the worktree was when the agent began, and what git was in the middle of.
  startedAt: z.string(),
  how: z.enum(['rebase', 'merge']).nullable(),
  // The commit of the base branch that the rebase or merge under it brings in, also if a refactor before it finished that.
  // null: there is none.
  onto: z.string().nullable().default(null),
  // The last commit of the work. null: nothing was committed yet.
  head: z.string().nullable(),
  // One sentence for each check that it makes easier to pass.
  weakened: z.array(z.string()),
  // What a refactor for it did, and why. For the note in the PR.
  refactored: z.string().nullable(),
  // The files that differ from the head of the PR, for the owner to look at.
  files: z.array(z.string()).default([]),
  // The folder of a check command that may still run, if the program ended meanwhile.
  checkFolder: z.string().nullable(),
})

export type WorkOutput = Readonly<z.output<typeof shape>>

const withFolder = z.object({ checkFolder: z.string() })
// Also of work that cannot be used otherwise. null: no check command of it can still run.
export const checkFolderOf = (work: Work | null): string | null => withFolder.safeParse(work?.output).data?.checkFolder ?? null

const withFiles = z.object({ files: z.array(z.string()) })
export const filesOf = (work: Work): readonly string[] => withFiles.safeParse(work.output).data?.files ?? []

// null: it cannot be read, so the work cannot be used.
export const outputOf = (work: Work | null): WorkOutput | null => shape.safeParse(work?.output).data ?? null
