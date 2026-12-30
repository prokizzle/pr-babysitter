// Asks the background program over its socket.
import { connect } from 'node:net'
import type { z } from 'zod'
import { COMMANDS, type Commands } from '../protocol/commands.js'
import { createLineReader, encodeLine } from '../protocol/framing.js'
import { failure, parseLine, success } from '../protocol/messages.js'
import { checkSocketPath } from '../shared/paths.js'

// Longer than the slowest command takes: `add` can wait for a plugin that starts, and then for the forge.
const LONGEST_WAIT_MS = 90_000
const NOT_RUNNING = ['ENOENT', 'ECONNREFUSED']

type Params<M extends keyof Commands> = Parameters<Commands[M]>[0]
type Result<M extends keyof Commands> = Awaited<ReturnType<Commands[M]>>

const connectionError = (error: NodeJS.ErrnoException): Error =>
  NOT_RUNNING.includes(error.code ?? '')
    ? new Error('babysit is not running. Start it with: babysit install')
    : new Error(`babysit could not be asked: ${error.message}`)

const askForLine = (path: string, line: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect(path)
    socket.setTimeout(LONGEST_WAIT_MS, () => socket.destroy(new Error('it gives no answer')))
    socket.on('connect', () => socket.write(line))
    socket.on('data', createLineReader({
      onLine: (answer) => {
        resolve(answer)
        socket.destroy()
      },
      onTooLong: () => socket.destroy(new Error('its answer is too long')),
    }))
    socket.on('error', (error) => reject(connectionError(error)))
    socket.on('close', () => reject(new Error('babysit stopped before it answered')))
  })

export const ask = async <M extends keyof Commands>(path: string, method: M, params: Params<M>): Promise<Result<M>> => {
  checkSocketPath(path)
  const message = parseLine(await askForLine(path, encodeLine({ id: 1, method, params })))
  const failed = failure.safeParse(message)
  if (failed.success) throw new Error(failed.data.error.message)
  const schema = COMMANDS[method].result as unknown as z.ZodType<Result<M>>
  const result = schema.safeParse(success.safeParse(message).data?.result)
  if (!result.success)
    throw new Error('The answer has the wrong shape. The background program may be of another version: restart it.')
  return result.data
}
