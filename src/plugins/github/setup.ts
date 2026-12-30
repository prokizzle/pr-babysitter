// Whether everything is there that this plugin needs.
import { z } from 'zod'
import type { CheckReport } from '../../protocol/forge.js'
import { createGh, reasonOf } from './gh.js'
import { run, type Environment } from './process.js'

type Problem = CheckReport['problems'][number]

// The workflow's script needs `jq`.
const TOOLS = ['gh', 'git', 'jq'] as const

const toolProblem = async (tool: string, env: Environment, signal: AbortSignal): Promise<readonly Problem[]> => {
  try {
    const { code, stderr } = await run(tool, ['--version'], { env, signal })
    if (code === 0) return []
    return [{ what: `${tool} does not work: ${stderr.trim()}`, fix: `Reinstall it: brew reinstall ${tool}` }]
  } catch (error) {
    return [{ what: reasonOf(error), fix: `Install it: brew install ${tool}` }]
  }
}

export const checkSetup = async (env: Environment, signal: AbortSignal): Promise<CheckReport> => {
  const missing = (await Promise.all(TOOLS.map((tool) => toolProblem(tool, env, signal)))).flat()
  if (missing.length > 0) return { ok: false, problems: missing }
  try {
    await createGh(env, signal).get('user', z.object({ login: z.string() }))
    return { ok: true, problems: [] }
  } catch (error) {
    const problem = { what: `GitHub does not accept the login: ${reasonOf(error)}`, fix: 'Log in: gh auth login' }
    return { ok: false, problems: [problem] }
  }
}
