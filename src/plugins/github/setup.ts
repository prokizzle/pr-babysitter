// Whether everything is there that this plugin needs.
import { z } from 'zod'
import type { CheckReport } from '../../protocol/forge.js'
import { createGh, GhError, reasonOf } from './gh.js'
import { run, type Environment } from './process.js'

type Problem = CheckReport['problems'][number]

// The workflow's script needs `jq`.
const TOOLS = ['gh', 'git', 'jq'] as const

const toolProblem = async (tool: string, env: Environment, signal: AbortSignal): Promise<readonly Problem[]> => {
  try {
    const { code } = await run(tool, ['--version'], { env, signal })
    if (code === 0) return []
    return [{ what: `${tool} does not work`, fix: `Reinstall it: brew reinstall ${tool}` }]
  } catch (error) {
    return [{ what: reasonOf(error), fix: `Install it: brew install ${tool}` }]
  }
}

const REFUSED = 401
// gh says this itself if it has no login.
const NO_LOGIN = /gh auth login/

// Without the words of gh: they can name the owner, and the answer is shown and kept.
const loginProblem = (error: unknown): Problem =>
  error instanceof GhError && (error.status === REFUSED || NO_LOGIN.test(error.message))
    ? { what: 'gh has no login that GitHub accepts', fix: 'Log in: gh auth login' }
    : { what: 'GitHub did not say whether it accepts the login of gh', fix: 'Check the network. Then look at: gh auth status' }

export const checkSetup = async (env: Environment, signal: AbortSignal): Promise<CheckReport> => {
  const missing = (await Promise.all(TOOLS.map((tool) => toolProblem(tool, env, signal)))).flat()
  if (missing.length > 0) return { ok: false, problems: missing }
  try {
    await createGh(env, signal).get('user', z.object({ login: z.string() }))
    return { ok: true, problems: [] }
  } catch (error) {
    return { ok: false, problems: [loginProblem(error)] }
  }
}
