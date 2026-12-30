// Gives one job to the plugin that its argument names, `claude` or `codex`, in the way the program does it. `run.ts` and
// `leftover.ts` start this file with the job as JSON on standard input. It prints every event of the agent, and then what the plugin answered.
//
// The Claude plugin asks for the final result only, which does not show what the agent's tools did. So the plugin finds a small
// script in the place of `claude`: that one asks the real program for all events, keeps them, and gives the plugin the
// last one. All other flags, and the environment, are the plugin's own. The Codex plugin asks for all events itself, so
// its script only keeps them.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentRun } from '../../src/core/ports.ts'
import { agentClient } from '../../src/daemon/plugin-clients.ts'
import { startPlugin } from '../../src/daemon/plugin-host.ts'
import { pluginEnvironment } from '../../src/daemon/state.ts'

const ROOT = join(import.meta.dirname, '../..')
const NAME = process.argv[2] === 'codex' ? 'codex' : 'claude'
const REAL = join(homedir(), '.local/bin', NAME)
const PLUGIN = ['--import', join(ROOT, 'tests/fakes/resolve-ts.mjs'), join(ROOT, `src/plugins/${NAME}/main.ts`)]

const claudeRecorder = (events: string): string => `#!${process.execPath}
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2).flatMap((a, i, all) => (all[i - 1] === '--output-format' ? ['stream-json', '--verbose'] : [a]))
// The check of the login. What it prints is only for the plugin.
if (args[0] === 'auth') process.exit(spawnSync(${JSON.stringify(REAL)}, args, { stdio: 'inherit' }).status ?? 1)
const { status, stdout } = spawnSync(${JSON.stringify(REAL)}, args, { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 2 ** 26 })
writeFileSync(${JSON.stringify(events)}, stdout)
console.log(stdout.trimEnd().split('\\n').at(-1))
process.exitCode = status ?? 1
`

const codexRecorder = (events: string): string => `#!${process.execPath}
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === 'login') process.exit(spawnSync(${JSON.stringify(REAL)}, args, { stdio: 'inherit' }).status ?? 1)
const { status, stdout } = spawnSync(${JSON.stringify(REAL)}, args, { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 2 ** 26 })
writeFileSync(${JSON.stringify(events)}, stdout)
process.stdout.write(stdout)
process.exitCode = status ?? 1
`

const run: AgentRun = JSON.parse(readFileSync(0, 'utf8'))
const own = mkdtempSync(join(tmpdir(), 'ask-'))
const [bin, events] = [join(own, 'bin'), join(own, 'events')]
mkdirSync(bin)
writeFileSync(join(bin, NAME), (NAME === 'codex' ? codexRecorder : claudeRecorder)(events), { mode: 0o755 })
writeFileSync(join(bin, 'package.json'), '{"type":"module"}')
// A token that the plugin must not hand on.
const env = { ...pluginEnvironment(process.env), PATH: `${bin}:${process.env['PATH']}`, GH_TOKEN: 'decoy' }
const plugin = startPlugin({ name: NAME, command: [process.execPath, ...PLUGIN], env }, console.error)
try {
  const agent = agentClient(plugin)
  console.error(`check: ${JSON.stringify(await agent.check({}))}`)
  const { ok, usd, tokens, ...rest } = await agent.run(run)
  if (existsSync(events)) console.log(readFileSync(events, 'utf8'))
  console.error(`plugin: ${JSON.stringify({ ok, usd, tokens, ...('why' in rest ? { why: rest.why, detail: rest.detail } : { hasOutput: rest.output !== undefined }) })}`)
} finally {
  await plugin.stop()
  rmSync(own, { recursive: true, force: true })
}
