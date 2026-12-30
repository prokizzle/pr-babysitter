// Gives one job at a time to `claude`, with the owner's own login. The program runs this file as a process of its own.
import type { CheckReport } from '../../protocol/agent.js'
import { errorOf, servePlugin } from '../../protocol/serve.js'
import { endProgramsWithPlugin, runAgentProgram } from '../../shared/agent-program.js'
import { buildClaudeArgs } from './command-line.js'
import { problem, readLogin } from './login.js'
import { readResult } from './result.js'

const VERSION = '0.1.0'
const PROGRAM = 'claude'
const CHECK_LIMIT_MS = 30_000

const check = async (signal: AbortSignal): Promise<CheckReport> => {
  try {
    return readLogin(await runAgentProgram({ command: [PROGRAM, 'auth', 'status', '--json'], cwd: null, input: '', limitMs: CHECK_LIMIT_MS }, signal))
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
