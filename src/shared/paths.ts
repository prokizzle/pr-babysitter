// Where the owner's files and the program's own files are.
import { join } from 'node:path'

// As the owner reads it.
export const RULES_FILE = '~/.config/babysit/rules.toml'

export interface Paths {
  // Folders.
  readonly config: string
  readonly state: string
  readonly logs: string
  // Files in the state folder.
  readonly socket: string
  readonly lock: string
  readonly pid: string
  // What the login service starts.
  readonly launcher: string
}

export const pathsFor = (home: string): Paths => {
  const state = join(home, '.local', 'state', 'babysit')
  return {
    config: join(home, '.config', 'babysit'),
    state,
    logs: join(state, 'logs'),
    socket: join(state, 'daemon.sock'),
    lock: join(state, 'daemon.lock'),
    pid: join(state, 'daemon.pid'),
    launcher: join(state, 'launch.sh'),
  }
}

// macOS keeps 104 bytes for it, the last one being zero.
const LONGEST_SOCKET_PATH = 103

export const checkSocketPath = (path: string): void => {
  const length = Buffer.byteLength(path)
  if (length > LONGEST_SOCKET_PATH)
    throw new Error(
      `The path of the socket is too long for macOS: it has ${length} bytes, and at most ${LONGEST_SOCKET_PATH} are possible. The home folder needs a shorter path. ${path}`,
    )
}
