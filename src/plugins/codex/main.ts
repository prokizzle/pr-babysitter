// Gives one job at a time to `codex`, with the owner's own login. The program runs this file as a process of its own.
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRun, CheckReport } from '../../protocol/agent.js'
import { errorOf, servePlugin } from '../../protocol/serve.js'
import { endProgramsWithPlugin, runAgentProgram, type Ended, type RunFolders } from '../../shared/agent-program.js'
import { buildCodexArgs } from './command-line.js'
import { problem, readLogin } from './login.js'
import { readResult } from './result.js'

const VERSION = '0.1.0'
const PROGRAM = 'codex'
const CHECK_LIMIT_MS = 30_000
const [SCHEMA, ANSWER] = ['schema.json', 'answer.json']

const check = async (signal: AbortSignal): Promise<CheckReport> => {
  try {
    return readLogin(await runAgentProgram({ command: [PROGRAM, 'login', 'status'], cwd: null, input: '', limitMs: CHECK_LIMIT_MS }, signal))
  } catch (error) {
    return problem(errorOf(error).message, 'Install Codex, and check that PATH has its folder')
  }
}

const start = (run: AgentRun, signal: AbortSignal): Promise<Ended> => {
  // Codex refuses a folder that is reached through a link.
  const cwd = existsSync(run.cwd) ? realpathSync(run.cwd) : run.cwd
  const command = ({ files, temporary }: RunFolders) =>
    [PROGRAM, ...buildCodexArgs({ ...run, cwd }, { schema: join(files, SCHEMA), answer: join(files, ANSWER), temporary })]
  return runAgentProgram({ command, files: { [SCHEMA]: JSON.stringify(run.schema) }, answerFile: ANSWER, cwd, input: run.prompt, limitMs: run.limitMs }, signal)
}

endProgramsWithPlugin()
servePlugin('agent', 'codex', VERSION, {
  check: (_, signal) => check(signal),
  run: async (run, signal) => readResult(await start(run, signal)),
})
