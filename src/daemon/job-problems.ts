// What is wrong with a job is told as a problem of its repo and PR, so that it is in the history of that PR.
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import type { Log } from './plugin-host.js'
import { createProblems, type Problems } from './problems.js'

// A process of the job may still run, or nobody can tell.
export const notEndedKey = (id: string): string => `job ${id}`
// Its result cannot be stored. It has a key of its own, because the other one also says that the cost was counted.
export const notStoredKey = (id: string): string => `result of job ${id}`

export type JobProblems = (repo: string) => Problems

/** `ofProgram`: an earlier version told all of them as problems of the program. One that is open there counts too. */
export const createJobProblems = (journal: Journal, clock: Clock, log: Log, ofProgram: Problems): JobProblems => {
  let known: ReadonlyMap<string, Problems> = new Map()
  const create = (repo: string): Problems => {
    const own = createProblems(repo, journal, clock, log)
    return {
      isOpen: (key) => own.isOpen(key) || ofProgram.isOpen(key),
      report: (key, pr, reason) => {
        if (!ofProgram.isOpen(key)) own.report(key, pr, reason)
      },
      isOver: (key) => {
        own.isOver(key)
        ofProgram.isOver(key)
      },
    }
  }
  return (repo) => {
    const found = known.get(repo) ?? create(repo)
    known = new Map([...known, [repo, found]])
    return found
  }
}
