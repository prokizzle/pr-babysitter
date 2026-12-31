// Runs a plugin as a process of its own, so that a crash or a bad answer there does no harm here.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createLineReader, MAX_LINE_BYTES } from '../protocol/framing.js'
import {
  hello as helloShape,
  PROTOCOL_VERSION,
  versionOnly,
  type Hello,
} from '../protocol/messages.js'
import { systemClock, type Clock } from './clock.js'
import {
  createQuoter,
  logSafe,
  PluginCalls,
  PluginError,
  type CallOptions,
  type PluginErrorCode,
} from './plugin-calls.js'
import { endGroup } from '../shared/process-group.js'

export { PluginError } from './plugin-calls.js'

const FIRST_GAP_MS = 1000
const LONGEST_GAP_MS = 5 * 60_000
const HEALTHY_MS = 60_000
const HELLO_TIMEOUT_MS = 30_000
const GRACE_MS = 5000
const MAX_LOG_LINE_BYTES = 64 * 1024

export type Log = (message: string) => void

export interface PluginSpec {
  readonly name: string
  readonly command: readonly string[]
  // The whole environment. Nothing is added to it, PATH included.
  readonly env: Readonly<Record<string, string>>
}

export interface PluginHandle {
  readonly name: string
  // refused: it cannot be used, and is not started again.
  readonly state: 'up' | 'down' | 'refused'
  // What the running plugin said about itself. null unless it is up.
  readonly hello: Hello | null
  // The result is as the plugin sent it: check it before use. While the plugin starts, a call waits.
  // While it is down, a call fails at once. Rejects with a PluginError.
  call(method: string, params: unknown, o: CallOptions): Promise<unknown>
  // Ends the plugin and everything it started. It does not come back.
  stop(): Promise<void>
}

export interface HostOptions {
  // Only for the gaps before a restart.
  readonly clock?: Clock
  readonly maxLineBytes?: number
  readonly helloTimeoutMs?: number
  // How long a process may take to end before it is killed.
  readonly graceMs?: number
}

type Phase =
  | { readonly is: 'starting' }
  | { readonly is: 'up'; readonly hello: Hello; readonly since: number }
  | { readonly is: 'waiting' }
  | { readonly is: 'refused'; readonly why: string }
  | { readonly is: 'stopped' }

const launch = ({ command, env }: PluginSpec): ChildProcessWithoutNullStreams => {
  const [program = '', ...args] = command
  // A process group of its own, so that everything the plugin starts can be ended with it.
  return spawn(program, args, { env, stdio: 'pipe', detached: true })
}

type Greeting =
  | { readonly ok: true; readonly hello: Hello }
  | { readonly ok: false; readonly why: string }

const readHello = (answer: unknown): Greeting => {
  const version = versionOnly.safeParse(answer)
  if (version.success && version.data.protocol !== PROTOCOL_VERSION)
    return {
      ok: false,
      why: `it speaks protocol version ${version.data.protocol}, but this babysit speaks version ${PROTOCOL_VERSION}. Update the older one.`,
    }
  const full = helloShape.safeParse(answer)
  return full.success ? { ok: true, hello: full.data } : { ok: false, why: 'its hello has the wrong shape' }
}

type Child = ChildProcessWithoutNullStreams

const isTimeout = (error: unknown): boolean => error instanceof PluginError && error.code === 'timeout'

class PluginHost implements PluginHandle {
  readonly name: string
  readonly #spec: PluginSpec
  readonly #log: Log
  readonly #options: Required<HostOptions>
  readonly #calls: PluginCalls
  readonly #stopping = new AbortController()
  #phase: Phase = { is: 'waiting' }
  #child: Child | null = null
  // The one that is asked whether it still answers.
  #asked: Child | null = null
  // Crashes since the plugin last ran for a healthy minute.
  #crashes = 0
  // Ends with the last process and everything it started.
  #cleanUp: Promise<void> = Promise.resolve()
  #stopped: Promise<void> | null = null

  constructor(spec: PluginSpec, log: Log, options: HostOptions) {
    this.name = spec.name
    this.#spec = spec
    this.#log = log
    this.#options = {
      clock: systemClock,
      maxLineBytes: MAX_LINE_BYTES,
      helloTimeoutMs: HELLO_TIMEOUT_MS,
      graceMs: GRACE_MS,
      ...options,
    }
    this.#calls = new PluginCalls(spec.name, this.#report, this.#options.maxLineBytes)
    this.#run()
  }

  get state(): PluginHandle['state'] {
    const { is } = this.#phase
    return is === 'up' || is === 'refused' ? is : 'down'
  }

  get hello(): Hello | null {
    return this.#phase.is === 'up' ? this.#phase.hello : null
  }

  async call(method: string, params: unknown, options: CallOptions): Promise<unknown> {
    const phase = this.#phase
    if (phase.is === 'refused') throw this.#error('refused', `refused: ${phase.why}`)
    if (phase.is === 'stopped') throw this.#error('stopped', 'it was stopped')
    if (phase.is === 'waiting') throw this.#error('down', 'it is down')
    try {
      return await this.#calls.send(method, params, options, phase.is === 'up')
    } catch (error) {
      if (isTimeout(error)) void this.#checkLife(this.#child)
      throw error
    }
  }

  stop(): Promise<void> {
    this.#stopped ??= this.#stop()
    return this.#stopped
  }

  async #stop(): Promise<void> {
    if (this.#phase.is !== 'refused') this.#leave({ is: 'stopped' }, this.#error('stopped', 'it was stopped'))
    this.#stopping.abort()
    await this.#cleanUp
  }

  // The only way to the log, so that no text of the plugin gets there as it is.
  readonly #report = (message: string): void => this.#log(logSafe(`${this.name}: ${message}`))

  #error(code: PluginErrorCode, text: string): PluginError {
    return new PluginError(code, `${this.name}: ${text}`)
  }

  #isRunning(child: Child | null): boolean {
    return child === this.#child && (this.#phase.is === 'starting' || this.#phase.is === 'up')
  }

  #run(): void {
    this.#phase = { is: 'starting' }
    this.#child = null
    try {
      const child = launch(this.#spec)
      this.#child = child
      this.#listen(child)
      this.#calls.connect((line) => child.stdin.write(line))
      void this.#greet(child)
    } catch (error) {
      this.#crashed(this.#child, `could not be run (${String(error)})`)
    }
  }

  #listen(child: Child): void {
    const { onLine, onTooLong } = this.#calls
    const onOutput = createLineReader({ onLine, onTooLong, maxBytes: this.#options.maxLineBytes })
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.#isRunning(child)) onOutput(chunk)
    })
    const quote = createQuoter()
    const logLine = (line: string) => {
      const text = quote(line)
      if (text !== null) this.#report(`stderr: ${text}`)
    }
    child.stderr.on('data', createLineReader({ onLine: logLine, onTooLong: logLine, maxBytes: MAX_LOG_LINE_BYTES }))
    child.stdin.on('error', (error) => this.#crashed(child, `takes no more messages (${error.message})`))
    child.on('error', (error) => this.#crashed(child, `could not be run (${error.message})`))
    child.on('exit', (code, signal) =>
      this.#crashed(child, code === null ? `was ended by ${signal}` : `ended with code ${code}`))
  }

  async #greet(child: Child): Promise<void> {
    try {
      const options = { timeoutMs: this.#options.helloTimeoutMs }
      const greeting = readHello(await this.#calls.send('hello', { protocol: PROTOCOL_VERSION }, options, true))
      if (!this.#isRunning(child)) return
      if (!greeting.ok) return this.#refuse(greeting.why)
      this.#phase = { is: 'up', hello: greeting.hello, since: this.#options.clock.now() }
      this.#calls.release()
    } catch (error) {
      this.#crashed(child, `gave no hello (${String(error)})`)
    }
  }

  // After a call without an answer. A plugin answers a hello also beside other work, so one that does not has stopped to
  // work, and would never come back by itself.
  async #checkLife(child: Child | null): Promise<void> {
    if (child === null || this.#phase.is !== 'up' || this.#asked === child) return
    this.#asked = child
    try {
      await this.#calls.send('hello', { protocol: PROTOCOL_VERSION }, { timeoutMs: this.#options.helloTimeoutMs }, true)
    } catch (error) {
      // An error is an answer too.
      if (isTimeout(error)) this.#crashed(child, 'does not answer')
    } finally {
      if (this.#asked === child) this.#asked = null
    }
  }

  // Ends the process, and gives the error to everyone who waits for it.
  #leave(next: Phase, error: PluginError): void {
    const wasRunning = this.#isRunning(this.#child)
    this.#phase = next
    if (!wasRunning) return
    this.#calls.disconnect(error)
    this.#child?.stdin.end()
    this.#cleanUp = endGroup(this.#child?.pid, this.#options.graceMs)
  }

  #refuse(why: string): void {
    this.#report(`refused: ${why}`)
    this.#leave({ is: 'refused', why }, this.#error('refused', `refused: ${why}`))
  }

  #crashed(child: Child | null, why: string): void {
    if (!this.#isRunning(child)) return
    const { clock } = this.#options
    const wasHealthy = this.#phase.is === 'up' && clock.now() - this.#phase.since >= HEALTHY_MS
    if (wasHealthy) this.#crashes = 0
    const gap = Math.min(FIRST_GAP_MS * 2 ** this.#crashes, LONGEST_GAP_MS)
    this.#crashes += 1
    this.#report(`it ${why}. It is started again in ${gap / 1000} s.`)
    this.#leave({ is: 'waiting' }, this.#error('down', `it ${why}`))
    // What the old process started must be gone first: it could still work in the same folders.
    Promise.all([this.#cleanUp, clock.sleep(gap, this.#stopping.signal)]).then(
      () => {
        if (this.#phase.is === 'waiting') this.#run()
      },
      // Only `stop` ends the sleep.
      () => {},
    )
  }
}

export const startPlugin = (spec: PluginSpec, log: Log, options: HostOptions = {}): PluginHandle =>
  new PluginHost(spec, log, options)
