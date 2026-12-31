// The log of the background program: a file with one JSON object on each line. It holds no secrets, and it does not grow
// without an end.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { reasonOf } from './context.js'
import { logSafe } from './plugin-calls.js'
import type { Log } from './plugin-host.js'

export const LOG_FILE = 'babysit.log'
const MOST_BYTES = 10 * 1024 * 1024
// With the one that is written now.
const MOST_FILES = 5
const [OWNER_ONLY_FOLDER, OWNER_ONLY] = [0o700, 0o600]

export interface LogOptions {
  readonly folder: string
  readonly now: () => number
  // Is told what could not be written.
  readonly onError: (text: string) => void
  readonly maxBytes?: number
}

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0

// babysit.log becomes babysit.log.1, and so on. The oldest one is written over.
const rotate = (file: string): void => {
  const names = [file, ...Array.from({ length: MOST_FILES - 1 }, (_, i) => `${file}.${i + 1}`)]
  for (let i = names.length - 1; i > 0; i -= 1) {
    const [from = '', to = ''] = [names[i - 1], names[i]]
    if (statSync(from, { throwIfNoEntry: false }) !== undefined) renameSync(from, to)
  }
}

export const openLog = ({ folder, now, onError, maxBytes = MOST_BYTES }: LogOptions): Log => {
  const file = join(folder, LOG_FILE)
  return (text) => {
    const message = logSafe(text)
    // A full disk must not stop the program.
    try {
      const line = `${JSON.stringify({ at: new Date(now()).toISOString(), message })}\n`
      mkdirSync(folder, { recursive: true, mode: OWNER_ONLY_FOLDER })
      const size = sizeOf(file)
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate(file)
      appendFileSync(file, line, { mode: OWNER_ONLY })
    } catch (error) {
      onError(`The log could not be written (${reasonOf(error)}): ${message}`)
    }
  }
}

/** Tells of an error that nothing caught, before Node ends the program. The result stops it. */
export const logCrashes = (log: Log): (() => void) => {
  const tell = (error: unknown): void => log(`babysit ends because of an error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  process.on('uncaughtExceptionMonitor', tell)
  return () => process.off('uncaughtExceptionMonitor', tell)
}
