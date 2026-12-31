// Which models the login of Codex offers, from `codex debug models`. That starts no agent and costs nothing. The answer
// is kept in a file, because each job has a new process of this plugin. Without an answer, no job and no check fails.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import type { Ended } from '../../shared/agent-program.js'

const KEPT_FOR_MS = 6 * 60 * 60 * 1000
// Forty times as long as the one of version 0.166.0.
const LONGEST_CATALOG = 8 * 1024 * 1024
const OWNER_ONLY = 0o600

const catalogShape = z.object({ models: z.array(z.object({ slug: z.string(), visibility: z.string() })) })
// `at` is when the first answer came: all of it is forgotten together. `offered` null: a refusal showed that it was wrong.
const keptShape = z.object({ at: z.number(), login: z.string(), offered: z.array(z.string()).nullable(), refused: z.array(z.string()) })
type Kept = z.output<typeof keptShape>
// Of one process.
type Known = Pick<Kept, 'at' | 'refused'> & { readonly offered: readonly string[] }

/** null: it is no catalog. */
export const readCatalog = ({ isLate, code, stdout }: Ended): readonly string[] | null => {
  if (isLate || code !== 0 || stdout.length > LONGEST_CATALOG) return null
  try {
    // The others are there for old sessions, or for Codex itself.
    return catalogShape.parse(JSON.parse(stdout)).models.filter((m) => m.visibility === 'list').map((m) => m.slug)
  } catch {
    return null
  }
}

export interface CatalogDeps {
  readonly ask: (signal: AbortSignal) => Promise<Ended>
  readonly file: string
  readonly now: () => number
}

export interface Catalog {
  // What tells one login from another. null: nobody knows, and then the file is not used.
  loginIs(login: string | null): void
  // Without the refused ones. Empty: nobody knows. Rejects only after a cancel.
  offered(signal: AbortSignal): Promise<readonly string[]>
  // A run said that the login does not have this model. The next process asks for the catalog again.
  refuse(model: string): void
  forget(): void
}

// It is only there to save time, so an error with it is no trouble.
const createFile = (file: string) => {
  const remove = (path: string): void => {
    try {
      rmSync(path, { force: true })
    } catch {
      // It is too old in a few hours.
    }
  }
  return {
    read: (): Kept | null => {
      try {
        return keptShape.parse(JSON.parse(readFileSync(file, 'utf8')))
      } catch {
        return null
      }
    },
    // In one step, because two jobs can run at the same time.
    write: (kept: Kept): void => {
      const next = `${file}.${process.pid}`
      try {
        writeFileSync(next, JSON.stringify(kept), { mode: OWNER_ONLY })
        renameSync(next, file)
      } catch {
        remove(next)
      }
    },
    remove: () => remove(file),
  }
}

export const createCatalog = ({ ask, file, now }: CatalogDeps): Catalog => {
  const stored = createFile(file)
  let login: string | null = null
  // It also keeps that there was no answer, so that a run does not wait again for what its check waited for.
  let known: Known | null = null

  const isFresh = ({ at }: Pick<Kept, 'at'>): boolean => at <= now() && now() - at < KEPT_FOR_MS
  const fromFile = (): Kept | null => {
    const kept = login === null ? null : stored.read()
    return kept !== null && kept.login === login && isFresh(kept) ? kept : null
  }
  const askAnew = async (signal: AbortSignal, before: Kept | null): Promise<Known> => {
    let found: readonly string[] | null = null
    try {
      found = readCatalog(await ask(signal))
    } catch (error) {
      if (signal.aborted) throw error
    }
    const answer = { at: before?.at ?? now(), offered: [...(found ?? [])], refused: before?.refused ?? [] }
    if (found !== null && login !== null) stored.write({ ...answer, login })
    return answer
  }
  const find = async (signal: AbortSignal): Promise<Known> => {
    const kept = fromFile()
    return kept !== null && kept.offered !== null ? { ...kept, offered: kept.offered } : askAnew(signal, kept)
  }
  return {
    loginIs: (next) => {
      if (next !== login) known = null
      login = next
    },
    offered: async (signal) => {
      if (known === null || !isFresh(known)) known = await find(signal)
      const { offered, refused } = known
      return offered.filter((model) => !refused.includes(model))
    },
    refuse: (model) => {
      const { at, offered, refused } = known ?? { at: now(), offered: [], refused: [] }
      // Another process can have been refused another one since.
      const all = [...new Set([...(fromFile()?.refused ?? []), ...refused, model])]
      known = { at, offered, refused: all }
      if (login !== null) stored.write({ at, login, offered: null, refused: all })
    },
    forget: () => {
      known = null
      stored.remove()
    },
  }
}
