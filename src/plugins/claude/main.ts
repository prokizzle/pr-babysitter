// Gives one job at a time to `claude`, with the owner's own login. The program runs this file as a process of its own.
import { z } from 'zod'
import type { CheckReport } from '../../protocol/agent.js'
import { errorOf, servePlugin } from '../../protocol/serve.js'
import { endProgramsWithPlugin, runAgentProgram } from '../../shared/agent-program.js'
import { buildClaudeArgs } from './command-line.js'
import { readResult } from './result.js'

const VERSION = '0.1.0'
const PROGRAM = 'claude'
const CHECK_LIMIT_MS = 30_000

// It also says who the owner is. That goes nowhere.
const loginStatus = z.object({ loggedIn: z.boolean() })
const isLoggedIn = (stdout: string): boolean | null => {
  try {
    return loginStatus.parse(JSON.parse(stdout)).loggedIn
  } catch {
    return null
  }
}

const problem = (what: string, fix: string): CheckReport => ({ ok: false, problems: [{ what, fix }] })

const check = async (signal: AbortSignal): Promise<CheckReport> => {
  try {
    const { stdout } = await runAgentProgram({ command: [PROGRAM, 'auth', 'status', '--json'], cwd: null, input: '', limitMs: CHECK_LIMIT_MS }, signal)
    const answer = isLoggedIn(stdout)
    if (answer === null) return problem(`${PROGRAM} does not say whether it is logged in`, 'Update Claude Code')
    return answer ? { ok: true, problems: [] } : problem(`${PROGRAM} is not logged in`, `Run: ${PROGRAM} auth login`)
  } catch (error) {
    return problem(errorOf(error).message, 'Install Claude Code, and check that PATH has its folder')
  }
}

endProgramsWithPlugin()
servePlugin('agent', 'claude', VERSION, {
  check: (_, signal) => check(signal),
  run: async (run, signal) =>
    readResult(await runAgentProgram({ command: [PROGRAM, ...buildClaudeArgs(run)], cwd: run.cwd, input: run.prompt, limitMs: run.limitMs }, signal)),
})
