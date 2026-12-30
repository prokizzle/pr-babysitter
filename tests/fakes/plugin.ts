// Plugins that run as real processes. The first argument says which:
//   raw          speaks the protocol by hand, and misbehaves as each method's name says
//   serve <kind> uses `servePlugin`, and answers each method from the JSON in ANSWERS
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { servePlugin, type Handlers } from '../../src/protocol/serve.js'
import type { PluginKind, Ports } from '../../src/protocol/messages.js'

type Message = { readonly id?: number; readonly method?: string; readonly params?: unknown; readonly cancel?: number }

// Ends by itself, in case a broken host leaves it behind.
const LIFE_MS = 30_000
const HELLO = { protocol: 1, kind: 'forge', name: 'fake', version: '1.2.3' }

const write = (text: string | Buffer) => process.stdout.write(text)
const answer = (id: number | undefined, result: unknown) => write(`${JSON.stringify({ id, result })}\n`)

const startChild = async (isStubborn: boolean): Promise<number | undefined> => {
  const code = `${isStubborn ? "process.on('SIGTERM', () => {});" : ''}
    setTimeout(() => {}, ${LIFE_MS}); console.log('ready')`
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve) => child.stdout.once('data', resolve))
  return child.pid
}

const methods = (heard: () => readonly Message[]): Record<string, (m: Message) => unknown> => ({
  hello: ({ id }) => {
    const hello = process.env['HELLO'] ?? JSON.stringify({ result: HELLO })
    if (hello === 'exit') process.exit(4)
    if (hello !== 'none') write(`{"id":${id},${hello.slice(1)}\n`)
  },
  echo: ({ id, params }) => answer(id, params),
  env: ({ id }) => answer(id, process.env),
  heard: ({ id }) => answer(id, heard()),
  split: ({ id, params }) => {
    const line = Buffer.from(`${JSON.stringify({ id, result: params })}\n`)
    // In the middle of a character that takes more than one byte.
    const middle = line.findIndex((byte) => byte > 127) + 1
    write(line.subarray(0, middle))
    setTimeout(() => write(line.subarray(middle)), 20)
  },
  huge: ({ id, params }) => answer(id, 'x'.repeat(Number(params))),
  noise: ({ id, params }) => {
    write('warming up\n5\nnull\n\n{"id":"x"}\n{"id":999999,"result":1}\n')
    process.stderr.write(`${JSON.stringify(params)}\n`)
    answer(id, 'after the noise')
  },
  print: ({ id, params }) => {
    const { stdout = '', stderr = '' } = params as { readonly stdout?: string; readonly stderr?: string }
    process.stderr.write(stderr)
    write(stdout)
    answer(id, 'printed')
  },
  error: ({ id, params }) => write(`${JSON.stringify({ id, error: params })}\n`),
  nothing: ({ id }) => write(`{"id":${id}}\n`),
  silent: () => {},
  // Its process lives, but does nothing any more.
  hang: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LIFE_MS) },
  crash: () => process.exit(3),
  child: async ({ id }) => answer(id, { self: process.pid, child: await startChild(false) }),
  stubbornChild: async ({ id }) => answer(id, { self: process.pid, child: await startChild(true) }),
})

const runRaw = () => {
  let heard: readonly Message[] = []
  const known = methods(() => heard)
  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    const message: Message = JSON.parse(line)
    heard = [...heard, message]
    // A cancelled call is answered all the same, too late.
    if (message.cancel !== undefined) answer(message.cancel, 'too late')
    else known[message.method ?? '']?.(message)
  })
  lines.on('close', () => process.exit(0))
  setTimeout(() => process.exit(5), LIFE_MS).unref()
}

const serveAnswers = <K extends PluginKind>(kind: K) => {
  const answers: Record<string, unknown> = JSON.parse(process.env['ANSWERS'] ?? '{}')
  const handlers = Object.fromEntries(
    Object.entries(answers).map(([method, result]) => [method, async () => result]),
  )
  servePlugin(kind, 'fake', '1.2.3', handlers as unknown as Handlers<Ports[K]>)
}

if (process.argv[2] === 'serve') serveAnswers(process.argv[3] as PluginKind)
else runRaw()
