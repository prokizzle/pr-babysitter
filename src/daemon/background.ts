// Work that takes long, such as a job of an agent, goes on beside the checks of the repos. One at a time for each PR.
import type { JobKind } from '../core/history.js'

export interface Task {
  readonly repo: string
  readonly pr: number
  readonly kind: JobKind
  // Whether it takes one of the places for agents. A check command does not.
  readonly isAgent: boolean
}

export interface Background {
  // null: nothing works on this PR.
  taskOn(repo: string, pr: number): Task | null
  tasks(): readonly Task[]
  start(task: Task, run: (signal: AbortSignal) => Promise<void>): void
  // Without a PR, all of the repo. They come to their end a little later.
  cancel(repo: string, pr?: number): void
  // Cancels all, and resolves when they have ended. No other one starts.
  stop(): Promise<void>
}

interface Running {
  readonly task: Task
  readonly cancelling: AbortController
  readonly ended: Promise<void>
}

export const createBackground = (d: { onEnd(task: Task): void; onError(task: Task, error: unknown): void }): Background => {
  let running: readonly Running[] = []
  let isStopped = false
  const find = (repo: string, pr: number) => running.find((r) => r.task.repo === repo && r.task.pr === pr)
  return {
    taskOn: (repo, pr) => find(repo, pr)?.task ?? null,
    tasks: () => running.map((r) => r.task),
    start: (task, run) => {
      if (isStopped) return
      if (find(task.repo, task.pr) !== undefined) throw new Error(`something works on ${task.repo}#${task.pr} already`)
      const cancelling = new AbortController()
      const live = async () => {
        // The caller goes on first, so that a task never ends before it is in the list.
        await Promise.resolve()
        try {
          await run(cancelling.signal)
        } catch (error) {
          d.onError(task, error)
        }
        running = running.filter((r) => r.task !== task)
        d.onEnd(task)
      }
      running = [...running, { task, cancelling, ended: live() }]
    },
    cancel: (repo, pr) => {
      for (const { task, cancelling } of running)
        if (task.repo === repo && (pr === undefined || task.pr === pr)) cancelling.abort()
    },
    stop: async () => {
      isStopped = true
      for (const { cancelling } of running) cancelling.abort()
      await Promise.all(running.map((r) => r.ended))
    },
  }
}
