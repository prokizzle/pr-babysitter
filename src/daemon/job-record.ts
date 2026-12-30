// What the journal knows about a job. It is there before the agent starts, so that after a crash the processes of the
// job can still be found.
import { z } from 'zod'
import { JOB_KINDS, type JournalEvent } from '../core/history.js'
import type { Journal } from '../journal/journal.js'

const TYPE = 'job'

const begun = z.object({
  kind: z.enum(JOB_KINDS),
  folder: z.string(),
  // null: the job did not work in one.
  worktree: z.string().nullable(),
  isSandboxed: z.boolean(),
  // The most that it can have cost, and the day on which that counts.
  limitUsd: z.number(),
  day: z.string(),
})
export type BegunJob = z.output<typeof begun>

export interface JobId {
  readonly id: string
  readonly repo: string
  readonly pr: number
}

export interface UnfinishedJob extends JobId {
  // null: the entry cannot be read.
  readonly job: BegunJob | null
}

export const beginJob = (journal: Journal, { id, repo, pr }: JobId, reason: string, job: BegunJob & { readonly problem: string; readonly attempt: number }): void =>
  journal.transaction(() => {
    const state = journal.intend({ id, repo, pr, type: TYPE, reason, data: job })
    if (state !== 'new') throw new Error(`the job ${id} is ${state} already`)
    journal.update(repo, pr, { runningJob: { kind: job.kind, jobId: id } })
  })

// `store` keeps what came out of it. All of it is stored, or nothing.
export const finishJob = (journal: Journal, { id, repo, pr }: JobId, result: { readonly ok: boolean; readonly detail: string; readonly data: unknown }, store: () => void): void =>
  journal.transaction(() => {
    if (journal.history(repo, pr).runningJob?.jobId === id) journal.update(repo, pr, { runningJob: null })
    store()
    journal.complete(id, result)
  })

export const unfinishedJobs = (journal: Journal): readonly UnfinishedJob[] =>
  journal.unfinished().filter((e) => e.type === TYPE).flatMap(({ actionId, repo, pr, data }: JournalEvent) =>
    actionId === null || pr === null ? [] : [{ id: actionId, repo, pr, job: begun.safeParse(data).data ?? null }])

