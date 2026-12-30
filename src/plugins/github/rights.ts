// Who may write to a repo. Asked once per account, and only while one PR is read, so that a right that was
// taken away does not live on.
import { z } from 'zod'
import { GHOST } from './actors.js'
import type { Gh } from './gh.js'

export type Rights = (login: string) => Promise<boolean>

const AT_ONCE = 8
const answer = z.object({ permission: z.string() })

export const createRights = (gh: Gh, repo: string): Rights => {
  let known: ReadonlyMap<string, Promise<boolean>> = new Map()
  let lanes: readonly Promise<unknown>[] = Array.from({ length: AT_ONCE }, () => Promise.resolve())

  // An error means no: GitHub also answers with one for an account without any access.
  const ask = async (login: string): Promise<boolean> => {
    const path = `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`
    try {
      const { permission } = (await gh.get(path, answer)).value
      return permission === 'admin' || permission === 'write'
    } catch {
      return false
    }
  }
  return (login) => {
    if (login === GHOST.login) return Promise.resolve(false)
    const before = known.get(login)
    if (before !== undefined) return before
    const lane = known.size % AT_ONCE
    const asked = (lanes[lane] ?? Promise.resolve()).then(() => ask(login))
    lanes = lanes.with(lane, asked)
    known = new Map([...known, [login, asked]])
    return asked
  }
}
