// The local socket through which the owner's commands reach the program. Whoever reaches it can act as the owner, so
// only the owner may, and every request is checked.
import { chmodSync, lstatSync, rmSync, statSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'
import type { JournalEvent } from '../core/history.js'
import { COMMANDS, SUBSCRIBE, type Commands } from '../protocol/commands.js'
import { createLineReader, encodeLine } from '../protocol/framing.js'
import { parseLine, request } from '../protocol/messages.js'
import { dispatcher, errorOf, type AnyHandler } from '../protocol/serve.js'
import { checkSocketPath } from '../shared/paths.js'
import type { Log } from './plugin-host.js'
import { logSafe } from './plugin-calls.js'

const FOLDER_MODE = 0o700
const SOCKET_MODE = 0o600
const LONGEST_REQUEST = 64 * 1024
// What a subscriber may leave unread. One that leaves more is dropped, because it must not miss an event in between.
const MOST_UNREAD = 8 * 1024 * 1024

export interface SocketOptions {
  readonly path: string
  readonly commands: Commands
  readonly onEvent: (f: (e: JournalEvent) => void) => () => void
  readonly log: Log
}

export interface OpenSocket {
  // Ends all connections. The socket is gone afterwards.
  close(): Promise<void>
}

const checkOwnerOnly = (path: string, mode: number): void => {
  const found = statSync(path)
  if (found.uid !== process.getuid?.() || (found.mode & 0o777) !== mode)
    throw new Error(`${path} must belong to you alone, with the mode 0${mode.toString(8)}. The commands of babysit are not served.`)
}

// Only the one running program gets here, so a socket that is there belongs to one that was killed.
const removeStale = (path: string): void => {
  const found = lstatSync(path, { throwIfNoEntry: false })
  if (found === undefined) return
  if (!found.isSocket()) throw new Error(`${path} is in the way: it is no socket`)
  rmSync(path)
}

const listen = (server: Server, path: string): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })

type Ask = (method: string, params: unknown) => Promise<unknown>

const serve = (socket: Socket, { onEvent, log }: SocketOptions, ask: Ask): void => {
  // A write never waits: what the client does not take stays in memory.
  const send = (message: unknown): void => {
    if (!socket.destroyed) socket.write(encodeLine(message))
  }
  let unsubscribe = (): void => {}
  const subscribe = (): void => {
    unsubscribe()
    unsubscribe = onEvent((event) => {
      send({ event })
      if (socket.writableLength > MOST_UNREAD) socket.destroy()
    })
  }
  const answer = async (id: number, method: string, params: unknown): Promise<void> => {
    try {
      send({ id, result: await ask(method, params) })
      if (method === 'subscribe' && !socket.destroyed) subscribe()
    } catch (error) {
      send({ id, error: errorOf(error) })
    }
  }
  const onLine = (line: string): void => {
    const asked = request.safeParse(parseLine(line))
    if (!asked.success) return void socket.destroy()
    void answer(asked.data.id, asked.data.method, asked.data.params)
  }
  socket.on('data', createLineReader({ onLine, onTooLong: () => socket.destroy(), maxBytes: LONGEST_REQUEST }))
  socket.on('error', (error) => log(logSafe(`A connection to the socket failed: ${error.message}`)))
  socket.on('close', () => unsubscribe())
}

export const openSocket = async (o: SocketOptions): Promise<OpenSocket> => {
  const { path } = o
  checkSocketPath(path)
  // It keeps everybody else out, also before the socket has its own mode.
  checkOwnerOnly(dirname(path), FOLDER_MODE)
  removeStale(path)
  // Without the types of the single commands, as in serve.ts.
  const commands = o.commands as unknown as Readonly<Record<string, AnyHandler>>
  const dispatch = dispatcher({ ...COMMANDS, subscribe: SUBSCRIBE }, { ...commands, subscribe: async () => ({}) })
  let open: ReadonlySet<Socket> = new Set()
  const server = createServer((socket) => {
    open = new Set([...open, socket])
    socket.on('close', () => { open = new Set([...open].filter((s) => s !== socket)) })
    serve(socket, o, (method, params) => dispatch(method, params, new AbortController().signal))
  })
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      server.close(() => resolve())
      for (const socket of open) socket.destroy()
    })
  await listen(server, path)
  server.on('error', (error) => o.log(logSafe(`The socket failed: ${error.message}`)))
  try {
    chmodSync(path, SOCKET_MODE)
    checkOwnerOnly(path, SOCKET_MODE)
  } catch (error) {
    await close()
    throw error
  }
  return { close }
}
