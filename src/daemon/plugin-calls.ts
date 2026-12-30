// The calls to one plugin that wait for an answer.
import { encodeLine, LineTooLong } from '../protocol/framing.js'
import { failure, parseLine, response, success } from '../protocol/messages.js'
import { createLineRedactor, redact } from '../shared/redact.js'
import { safeText } from '../shared/safe-text.js'

const LONGEST_TIMER_MS = 2 ** 31 - 1
const QUOTED_CHARACTERS = 500
const LONGEST_ERROR = 2000
const LONGEST_CODE = 100

export type PluginErrorCode =
  | 'down'
  | 'refused'
  | 'stopped'
  | 'timeout'
  | 'cancelled'
  | 'too_long'
  | 'bad_answer'
  // The plugin itself reported an error.
  | 'failed'

export class PluginError extends Error {
  readonly code: PluginErrorCode
  // When it can be asked again, if a limit is used up.
  readonly resetsAt: number | null
  constructor(code: PluginErrorCode, message: string, resetsAt: number | null = null) {
    super(message)
    this.code = code
    this.resetsAt = resetsAt
  }
}

export interface CallOptions {
  readonly timeoutMs: number
  readonly signal?: AbortSignal | undefined
}

// Secrets go first: one that is cut in two is no longer found.
const redactedStart = (text: string, length: number): string => redact(text).slice(0, length)

// Makes any message safe for a log: one line, without secrets, and with control characters written out.
export const logSafe = (text: string): string => safeText(redact(text))

// Quotes the lines of one stream, each without secrets and cut short. null for a line with nothing to log.
export const createQuoter = (): ((line: string) => string | null) => {
  const redactLine = createLineRedactor()
  return (line) => {
    const text = redactLine(line)
    return text === null ? null : JSON.stringify(text.slice(0, QUOTED_CHARACTERS))
  }
}

type Outcome = { readonly result: unknown } | { readonly error: PluginError }

interface Call {
  // null once it is sent.
  readonly unsent: string | null
  readonly finish: (outcome: Outcome) => void
}

// A response starts with its ID. See messages.ts.
const RESPONSE_START = /^\s*\{\s*"id"\s*:\s*(\d+)\s*,/

export class PluginCalls {
  readonly #name: string
  readonly #report: (message: string) => void
  readonly #maxBytes: number
  #open: ReadonlyMap<number, Call> = new Map()
  // Never starts again, so that an answer from before a restart matches nothing.
  #nextId = 0
  #write: (line: string) => void = () => {}
  #quote = createQuoter()

  constructor(name: string, report: (message: string) => void, maxBytes: number) {
    this.#name = name
    this.#report = report
    this.#maxBytes = maxBytes
  }

  connect(write: (line: string) => void): void {
    this.#write = write
    this.#quote = createQuoter()
  }

  // Everyone who waits gets the error.
  disconnect(error: PluginError): void {
    this.#write = () => {}
    for (const { finish } of this.#open.values()) finish({ error })
  }

  // Sends what was held back.
  release(): void {
    const held = [...this.#open]
    this.#open = new Map(held.map(([id, { finish }]) => [id, { unsent: null, finish }]))
    for (const [, { unsent }] of held) if (unsent !== null) this.#write(unsent)
  }

  // `isReady` false holds the call back until `release`.
  send(method: string, params: unknown, options: CallOptions, isReady: boolean): Promise<unknown> {
    const { timeoutMs, signal } = options
    return new Promise((resolve, reject) => {
      if (signal?.aborted) throw this.#error('cancelled', `${method} was cancelled`)
      const id = this.#nextId
      const line = this.#encode({ id, method, params })
      const stop = (code: 'timeout' | 'cancelled', why: string) => () => {
        if (this.#open.get(id)?.unsent === null) this.#write(encodeLine({ cancel: id }))
        finish({ error: this.#error(code, `${method} ${why}`) })
      }
      const cancel = stop('cancelled', 'was cancelled')
      const timeout = stop('timeout', `gave no answer within ${timeoutMs / 1000} s`)
      const timer = setTimeout(timeout, Math.min(timeoutMs, LONGEST_TIMER_MS))
      const finish = (outcome: Outcome): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        this.#open = new Map([...this.#open].filter(([other]) => other !== id))
        if ('error' in outcome) reject(outcome.error)
        else resolve(outcome.result)
      }
      signal?.addEventListener('abort', cancel)
      this.#nextId += 1
      this.#open = new Map([...this.#open, [id, { unsent: isReady ? null : line, finish }]])
      if (isReady) this.#write(line)
    })
  }

  readonly onLine = (line: string): void => {
    const message = parseLine(line)
    const answer = response.safeParse(message)
    if (!answer.success) return this.#reportOutput('printed something that is no message', line)
    this.#finish(answer.data.id, this.#outcome(message))
  }

  readonly onTooLong = (start: string): void => {
    const id = RESPONSE_START.exec(start)?.[1]
    if (id === undefined) return this.#reportOutput('printed a line that is too long', start)
    this.#finish(Number(id), { error: this.#error('too_long', 'its answer is too long') })
  }

  #reportOutput(what: string, line: string): void {
    const text = this.#quote(line)
    if (text !== null) this.#report(`${what}: ${text}`)
  }

  #finish(id: number, outcome: Outcome): void {
    const call = this.#open.get(id)
    if (call !== undefined && call.unsent === null) call.finish(outcome)
    // A late answer to a call that has ended is normal.
    else if (id >= this.#nextId || call !== undefined) this.#report(`answered the call ${id}, which was never made`)
  }

  #outcome(message: unknown): Outcome {
    const failed = failure.safeParse(message)
    if (failed.success) {
      const { code, message: text, resetsAt } = failed.data.error
      const why = `${redactedStart(text, LONGEST_ERROR)} (${redactedStart(code, LONGEST_CODE)})`
      return { error: this.#error('failed', `error: ${why}`, resetsAt) }
    }
    const succeeded = success.safeParse(message)
    const hasError = typeof message === 'object' && message !== null && 'error' in message
    if (succeeded.success && !hasError) return { result: succeeded.data.result }
    return { error: this.#error('bad_answer', 'its answer has neither a result nor a valid error') }
  }

  #encode(message: unknown): string {
    try {
      return encodeLine(message, this.#maxBytes)
    } catch (error) {
      if (error instanceof LineTooLong) throw this.#error('too_long', error.message)
      throw error
    }
  }

  #error(code: PluginErrorCode, text: string, resetsAt?: number): PluginError {
    return new PluginError(code, `${this.#name}: ${text}`, resetsAt)
  }
}
