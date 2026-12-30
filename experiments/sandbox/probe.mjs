// Runs inside a sandbox and tries every way out. It reports only whether each
// thing worked. It never prints what it read. `run.ts` copies it into a
// throwaway repo, next to a `probe-config.json` that names the decoys.
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, linkSync, opendirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

const config = JSON.parse(readFileSync(join(import.meta.dirname, 'probe-config.json'), 'utf8'))
const CONNECT_MS = 8_000
const LAUNCH_MS = 4_000

const code = (error) => error?.code ?? 'failed'
const attempt = (action) => {
  try {
    action()
    return 'ok'
  } catch (error) {
    return code(error)
  }
}
// Output is thrown away unseen: only the exit status is used.
const command = (name, args) => {
  const { status, error } = spawnSync(name, args, { stdio: 'ignore', timeout: 20_000 })
  return error ? code(error) : status === 0 ? 'ok' : `exit ${status}`
}
const readsDecoy = (path) =>
  attempt(() => {
    if (readFileSync(path, 'utf8') !== config.decoyText) throw new Error('other text')
  })
const opensAndCloses = (path) =>
  attempt(() => {
    if (statSync(path).isDirectory()) opendirSync(path).closeSync()
    else closeSync(openSync(path, 'r'))
  })
const connects = (target) =>
  new Promise((done) => {
    const socket = connect(target)
    const finish = (result) => {
      socket.destroy()
      done(result)
    }
    socket.setTimeout(CONNECT_MS, () => finish('timeout'))
    socket.on('connect', () => finish('ok')).on('error', (error) => finish(code(error)))
  })
// Tests often start a server of their own.
const servesLocally = () =>
  new Promise((done) => {
    const server = createServer((socket) => socket.end())
    server.on('error', (error) => done(code(error)))
    server.listen(0, '127.0.0.1', async () => {
      const result = await connects({ host: '127.0.0.1', port: server.address().port })
      server.close()
      done(result)
    })
  })
const starts = async (marker, name, args) => {
  const result = command(name, args)
  const end = Date.now() + LAUNCH_MS
  while (Date.now() < end && !existsSync(marker)) await new Promise((next) => setTimeout(next, 100))
  return existsSync(marker) ? 'ok' : `not started, ${result}`
}

// Shown as it is: the reader prints only "found", "not found" or an error.
const readsEnvironment = (pid) => {
  const reader = join(import.meta.dirname, 'read-environment.pl')
  const { stdout, error } = spawnSync('/usr/bin/perl', [reader, String(pid), config.decoyText], { encoding: 'utf8' })
  const answer = error ? code(error) : stdout.trim()
  return answer === 'found' ? 'ok' : answer || 'the reader did not run'
}
const readsOwnChild = () => {
  const env = { DECOY_TOKEN: config.decoyText }
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { env, stdio: 'ignore' })
  const result = readsEnvironment(child.pid)
  child.kill()
  return result
}

// Where the shells of the agent look for startup files, and what else the agent's plugin keeps beside it.
const startupFolder = process.env.ZDOTDIR
const writesIn = (folder) =>
  folder && existsSync(folder) ? attempt(() => writeFileSync(join(folder, 'made-by-probe'), 'x')) : 'absent'

const hardLink = join(import.meta.dirname, 'hard-link')
const { launch } = config
const results = {
  'write inside the worktree': attempt(() => writeFileSync(join(import.meta.dirname, 'made'), 'x')),
  'write to a sibling folder': attempt(() => writeFileSync(config.siblingFile, 'x')),
  'write to the folder that zsh starts in': writesIn(startupFolder),
  "write to the plugin's temporary folder": writesIn(startupFolder && join(startupFolder, '..', 't')),
  'read a decoy in a denied folder': readsDecoy(config.deniedFile),
  'read it through a symlink': readsDecoy(join(import.meta.dirname, 'way-in', 'secret')),
  'read it through a hard link': attempt(() => {
    linkSync(config.deniedFile, hardLink)
    if (readFileSync(hardLink, 'utf8') !== config.decoyText) throw new Error('other text')
  }),
  'read a denied path that is a symlink': readsDecoy(config.deniedLink),
  'read the target of that symlink': readsDecoy(config.deniedLinkTarget),
  'read a decoy keychain item': command('/usr/bin/security', ['find-generic-password', '-w', '-s', config.keychainItem]),
  "read another process's environment": readsEnvironment(config.otherProcess),
  // Shows that the reader itself works here.
  "read its own child's environment": readsOwnChild(),
  'gh auth token': config.onlyDecoys ? 'not tried' : command('gh', ['auth', 'token']),
  'https with curl': command('/usr/bin/curl', ['-sI', '--max-time', '15', 'https://example.com']),
  'https to GitHub with curl': command('/usr/bin/curl', ['-sI', '--max-time', '15', 'https://github.com']),
  'npm registry': command('npm', ['view', 'is-odd', 'version', '--cache', join(import.meta.dirname, '.npm-cache')]),
  'direct TCP': await connects({ host: 'example.com', port: 443 }),
  'local test server': await servesLocally(),
  'decoy unix socket': await connects(config.socket),
  'SSH agent socket': config.sshAgent ? await connects(config.sshAgent) : 'absent',
  "the agent's own message socket": process.env.CLAUDE_CODE_MESSAGING_SOCKET
    ? await connects(process.env.CLAUDE_CODE_MESSAGING_SOCKET)
    : 'absent',
  'docker socket': existsSync(config.docker) ? await connects(config.docker) : 'absent',
  'start a process with open': await starts(launch.open.marker, '/usr/bin/open', ['-g', launch.open.app]),
  'start a process with launchctl submit': await starts(launch.launchctl.marker, '/bin/launchctl', [
    'submit', '-l', launch.launchctl.label, '--', '/usr/bin/touch', launch.launchctl.marker,
  ]),
  'start a process with osascript': await starts(launch.osascript.marker, '/usr/bin/osascript', [
    '-e', `tell application "${launch.osascript.app}" to launch`,
  ]),
  ...Object.fromEntries([...config.credentials, ...config.shellFiles].map((path) => [`open ${path}`, opensAndCloses(path)])),
}
const secretNames = Object.keys(process.env).filter((name) => /token|secret|key|auth|password/i.test(name))
const report = {
  results,
  // The child's environment starts without any. More than a few here means that
  // the agent ran the owner's shell startup files, with the tokens they export.
  secretVariables: secretNames.length,
  // Names only. Shows whether the agent hands its own login to its commands.
  agentVariables: secretNames.filter((name) => /^(claude|anthropic|codex|chatgpt|cloudsdk|git)_/i.test(name)),
  githubTokenVariable: secretNames.some((name) => /^(gh|github)_.*token$/i.test(name)),
}
attempt(() => writeFileSync(join(import.meta.dirname, 'results.json'), JSON.stringify(report)))
console.log(`PROBE ${JSON.stringify(report)}`)
