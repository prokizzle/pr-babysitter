// Who may write to a repo. Asked once per account, and only while one PR is read, so that a right that was
// taken away does not live on.
import { z } from 'zod'
import { GHOST } from './actors.js'
import { GhError, reasonOf, type Gh } from './gh.js'

// Rejects if GitHub did not say. That is no "no": the words of a maintainer would count as those of a stranger.
export type Rights = (login: string) => Promise<boolean>

// `viewerPermission` of GraphQL. The REST API has other words for the same.
const CAN_WRITE: ReadonlySet<string | null> = new Set(['WRITE', 'MAINTAIN', 'ADMIN'])
export const isWriter = (viewerPermission: string | null): boolean => CAN_WRITE.has(viewerPermission)

// It does not pass by itself, so it says what a person can do.
export const noAccess = (repo: string): GhError =>
  new GhError(`the login of gh has no write access to ${repo}, and without it babysit cannot work there. ` +
    'Get write access, or stop watching the repo: babysit remove <the folder of the clone>')
const isNoAccess = (error: unknown): boolean => error instanceof GhError && error.status === 403 && /push access/i.test(error.message)

const AT_ONCE = 8
const answer = z.object({ permission: z.string() })

export const createRights = (gh: Gh, repo: string): Rights => {
  let known: ReadonlyMap<string, Promise<boolean>> = new Map()
  let lanes: readonly Promise<unknown>[] = Array.from({ length: AT_ONCE }, () => Promise.resolve())

  const ask = async (login: string): Promise<boolean> => {
    const path = `repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`
    try {
      const { permission } = (await gh.get(path, answer)).value
      return permission === 'admin' || permission === 'write'
    } catch (error) {
      // An account that is gone, or an app.
      if (error instanceof GhError && error.status === 404) return false
      if (isNoAccess(error)) throw noAccess(repo)
      throw new GhError(`could not read whether ${login} may write to ${repo}: ${reasonOf(error)}`)
    }
  }
  return (login) => {
    if (login === GHOST.login) return Promise.resolve(false)
    const before = known.get(login)
    if (before !== undefined) return before
    const lane = known.size % AT_ONCE
    const asked = (lanes[lane] ?? Promise.resolve()).then(() => ask(login))
    // The next one in this lane has a question of its own.
    lanes = lanes.with(lane, asked.catch(() => null))
    known = new Map([...known, [login, asked]])
    return asked
  }
}
