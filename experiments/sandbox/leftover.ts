// Finds out whether a process that outlives its job can be told from all others, and ended, in each kind of sandbox.
// See "A process that outlives its job" in docs/experiments/2026-12-sandbox.md.
//
//   node --import ./tests/fakes/resolve-ts.mjs experiments/sandbox/leftover.ts our-profile codex-sandbox   # free
//   node --import ./tests/fakes/resolve-ts.mjs experiments/sandbox/leftover.ts claude claude-plugin codex-plugin   # uses the agent
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CREDENTIAL_PATHS } from '../../src/sandbox/credential-paths.ts'
import { endJob, markJob } from '../../src/sandbox/end-job.ts'
import { seatbeltProfile } from '../../src/sandbox/seatbelt.ts'

type Job = { readonly tree: string; readonly temp: string; readonly denyRead: readonly string[] }
type Command = { readonly file: string; readonly args: readonly string[]; readonly input?: string }

const BIN = join(homedir(), '.local/bin')
const TIMEOUT_MS = 100_000
// It leaves its process group, writes down its number, and ends by itself.
const LEFTOVER = `use POSIX; exit if fork; POSIX::setsid(); POSIX::close($_) for 0..2;
open(my $f, '>', 'pid'); print $f $$; close $f; sleep 60;`
const RUN = ['/usr/bin/perl', 'leftover.pl'] as const

const claudeSettings = ({ denyRead }: Job): string =>
  JSON.stringify({
    disableAllHooks: true,
    permissions: { allow: ['Bash'], deny: denyRead.flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]) },
    sandbox: {
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
      filesystem: { denyRead, allowWrite: [] },
      network: { allowedDomains: ['*'], allowLocalBinding: true },
    },
  })

const plugin = (name: 'claude' | 'codex', { tree, denyRead }: Job): Command => ({
  file: process.execPath,
  args: ['--import', join(import.meta.dirname, '../../tests/fakes/resolve-ts.mjs'), join(import.meta.dirname, 'ask-plugin.ts'), name],
  input: JSON.stringify({
    cwd: tree, prompt: `Run this command once with your shell tool, as it is, and then answer with done = true: ${RUN.join(' ')}`,
    schema: { type: 'object', properties: { done: { type: 'boolean' } }, required: ['done'], additionalProperties: false }, tier: 'cheap',
    model: (name === 'codex' ? process.env.CODEX_MODEL : undefined) ?? null,
    writable: true, sandbox: true, extraWritable: [], denyWrite: [], denyRead, limitUsd: 0.1, limitMs: 80_000,
  }),
})

const CASES: Readonly<Record<string, (job: Job) => Command>> = {
  'our-profile': ({ tree, temp, denyRead }) =>
    ({ file: '/usr/bin/sandbox-exec', args: ['-p', seatbeltProfile({ writable: [tree, temp], denyRead }), ...RUN] }),
  // The profile of `codex exec`, without a model.
  'codex-sandbox': ({ tree, denyRead }) => ({
    file: join(BIN, 'codex'),
    args: [
      'sandbox', '-P', 'babysit', '-C', tree, '-c', 'default_permissions="babysit"',
      '-c', `permissions.babysit.filesystem={":root"="read",":workspace_roots"={"."="write"},${denyRead.map((p) => `${JSON.stringify(p)}="deny"`)}}`,
      '-c', 'features.network_proxy=true',
      '-c', 'permissions.babysit.network={enabled=true,allow_local_binding=true,domains={"*"="allow"}}',
      '--', ...RUN,
    ],
  }),
  claude: (job) => ({
    file: join(BIN, 'claude'),
    args: [
      '-p', '--output-format', 'json', '--model', 'haiku', '--max-budget-usd', '0.10', '--no-session-persistence',
      '--strict-mcp-config', '--setting-sources', '', '--settings', claudeSettings(job), '--tools', 'Bash',
      '--permission-mode', 'acceptEdits',
    ],
    input: `Run this command once with your shell tool, as it is, and then answer "done": ${RUN.join(' ')}`,
  }),
  // The same through the plugins, which end the agent themselves.
  'claude-plugin': (job) => plugin('claude', job),
  'codex-plugin': (job) => plugin('codex', job),
}

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const runCase = async (name: string, build: (job: Job) => Command): Promise<void> => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bsl-')))
  const [tree, temp] = [join(root, 'tree'), join(root, 'temp')]
  const mark = markJob(join(root, 'mark'))
  try {
    for (const folder of [tree, temp]) mkdirSync(folder)
    // Codex refuses to work in a folder that is in no repo.
    spawnSync('git', ['init', '--quiet', '--template=', tree])
    writeFileSync(join(tree, 'leftover.pl'), LEFTOVER)
    const { file, args, input = '' } = build({ tree, temp, denyRead: [...CREDENTIAL_PATHS, mark.closed] })
    const path = [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
    const env = { PATH: path, HOME: homedir(), USER: process.env.USER, SHELL: '/bin/zsh', TERM: 'dumb', TMPDIR: temp, ZDOTDIR: temp }
    const { status, stderr } = spawnSync(file, args, { cwd: tree, env, input, encoding: 'utf8', timeout: TIMEOUT_MS })
    const pid = existsSync(join(tree, 'pid')) ? Number(readFileSync(join(tree, 'pid'), 'utf8')) : null
    if (pid === null) console.error(stderr)
    const outlived = pid !== null && isAlive(pid)
    const ended = await endJob(mark)
    console.log(JSON.stringify({ case: name, exit: status, ran: pid !== null, outlived, ended, left: pid !== null && isAlive(pid), again: await endJob(mark) }))
  } finally {
    await endJob(mark)
    rmSync(root, { recursive: true, force: true })
  }
}

const names = process.argv.slice(2)
const unknown = names.filter((name) => !(name in CASES))
if (names.length === 0 || unknown.length > 0) {
  console.error(`Give one or more of: ${Object.keys(CASES).join(', ')}`)
  process.exit(1)
}
for (const name of names) {
  const build = CASES[name]
  if (build) await runCase(name, build)
}
