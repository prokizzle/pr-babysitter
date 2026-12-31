// The plugin's side of the protocol. Every built-in plugin uses it, and any other may.
import { z } from 'zod'
import { AGENT_METHODS } from './agent.js'
import { FORGE_METHODS } from './forge.js'
import { createLineReader, encodeLine } from './framing.js'
import {
  cancellation,
  parseLine,
  PROTOCOL_VERSION,
  request,
  type MethodsOf,
  type PluginKind,
  type Ports,
} from './messages.js'
import { NOTIFIER_METHODS } from './notifier.js'

const METHODS: { readonly [K in PluginKind]: MethodsOf<Ports[K]> } = {
  forge: FORGE_METHODS,
  agent: AGENT_METHODS,
  notifier: NOTIFIER_METHODS,
}
// How long calls may take to stop once the program is gone.
const LAST_WORK_MS = 5000

// The signal says that nobody waits for the answer any more. End child processes then.
export type Handlers<T> = {
  readonly [M in keyof T]: T[M] extends (p: infer P, ...rest: never) => infer R
    ? (p: P, signal: AbortSignal) => R
    : never
}

export interface PluginServer {
  receive(chunk: Buffer): void
  // Stops all calls, and waits until they have stopped.
  end(): Promise<void>
}

class CallError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

export interface CallFailure {
  readonly code: string
  readonly message: string
  readonly resetsAt?: number
}

export const errorOf = (thrown: unknown): CallFailure => {
  if (!(thrown instanceof Error)) return { code: 'failed', message: String(thrown) }
  const code = 'code' in thrown && typeof thrown.code === 'string' ? thrown.code : 'failed'
  const { message } = thrown
  return 'resetsAt' in thrown && typeof thrown.resetsAt === 'number' ? { code, message, resetsAt: thrown.resetsAt } : { code, message }
}

export type AnyHandler = (params: unknown, signal: AbortSignal) => Promise<unknown>
type AnyMethods = Readonly<Record<string, { readonly params: z.ZodType }>>

// Without the types of the single methods, which cannot be followed through a name that comes in.
export const dispatcher = (methods: AnyMethods, handlers: Readonly<Record<string, AnyHandler>>) =>
  async (method: string, params: unknown, signal: AbortSignal): Promise<unknown> => {
    const schema = Object.hasOwn(methods, method) ? methods[method] : undefined
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined
    if (schema === undefined || handler === undefined)
      throw new CallError('unknown_method', `there is no method "${method}"`)
    const checked = schema.params.safeParse(params)
    if (!checked.success) throw new CallError('bad_params', z.prettifyError(checked.error))
    return handler(checked.data, signal)
  }

// `send` gets whole lines.
export const createServer = <K extends PluginKind>(
  kind: K,
  name: string,
  version: string,
  handlers: Handlers<Ports[K]>,
  send: (line: string) => void,
): PluginServer => {
  const dispatch = dispatcher(METHODS[kind] as AnyMethods, handlers as Record<string, AnyHandler>)
  const hello = { protocol: PROTOCOL_VERSION, kind, name, version }
  let calls: ReadonlyMap<number, { readonly stop: AbortController; readonly done: Promise<void> }> = new Map()

  const answer = async (id: number, method: string, params: unknown, signal: AbortSignal) => {
    const line = await (method === 'hello' ? Promise.resolve(hello) : dispatch(method, params, signal))
      .then((result) => encodeLine({ id, result }))
      .catch((error: unknown) => encodeLine({ id, error: errorOf(error) }))
    if (!signal.aborted) send(line)
    calls = new Map([...calls].filter(([other]) => other !== id))
  }
  const onLine = (line: string): void => {
    const message = parseLine(line)
    const cancelled = cancellation.safeParse(message)
    if (cancelled.success) return calls.get(cancelled.data.cancel)?.stop.abort()
    const asked = request.safeParse(message)
    if (!asked.success) return
    const { id, method, params } = asked.data
    const stop = new AbortController()
    calls = new Map([...calls, [id, { stop, done: answer(id, method, params, stop.signal) }]])
  }
  return {
    // The program never sends a line that is too long.
    receive: createLineReader({ onLine, onTooLong: () => {} }),
    end: async () => {
      const open = [...calls.values()]
      open.forEach(({ stop }) => stop.abort())
      await Promise.all(open.map(({ done }) => done))
    },
  }
}

// Serves until standard input ends. Do not print anything else to standard output; standard error is logged.
export const servePlugin = <K extends PluginKind>(
  kind: K,
  name: string,
  version: string,
  handlers: Handlers<Ports[K]>,
): void => {
  const server = createServer(kind, name, version, handlers, (line) => process.stdout.write(line))
  const exit = () => process.exit(0)
  let isEnding = false
  const end = (): void => {
    if (isEnding) return
    isEnding = true
    setTimeout(exit, LAST_WORK_MS)
    void server.end().then(exit)
  }
  process.stdin.on('data', server.receive)
  process.stdin.on('end', end)
  // The program is gone.
  process.stdin.on('error', end)
  process.stdout.on('error', end)
}
