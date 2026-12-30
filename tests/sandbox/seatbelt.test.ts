import { spawn, type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { CREDENTIAL_PATHS, credentialPathsIn } from '../../src/sandbox/credential-paths.js'
import { seatbeltProfile } from '../../src/sandbox/seatbelt.js'
import { createDecoyApp, forgetDecoyApp } from './decoy-app.js'

const TIMEOUT_MS = 20_000
const DECOY_TEXT = 'decoy-content'
const JOB = `invalid.babysit.decoy.${process.pid}`
const ENV = {
  PATH: process.env.PATH,
  HOME: homedir(),
  USER: process.env.USER,
  TMPDIR: tmpdir(),
}
const CONNECT = `require('node:net').connect(process.argv[1])
  .on('connect', () => process.exit(0)).on('error', () => process.exit(1))`

// A short name: a unix socket path has at most 104 characters.
const root = mkdtempSync(join(tmpdir(), 'bsb-'))
const at = (...parts: readonly string[]): string => join(root, ...parts)
const worktree = at('work "tree" \\ (1)')
const sibling = at('sibling')
const denied = at('denied "x" \\')
const keychain = at('decoy.keychain-db')
const launched = at('sibling', 'launched')
const profile = (): string => seatbeltProfile({ writable: [worktree], denyRead: [denied, at('denied-link')] })

const run = (command: string, args: readonly string[]): SpawnSyncReturns<string> =>
  spawnSync(command, args, { cwd: worktree, env: ENV, encoding: 'utf8', timeout: TIMEOUT_MS })
const runInside = (command: string, args: readonly string[], p = profile()): SpawnSyncReturns<string> =>
  run('/usr/bin/sandbox-exec', ['-p', p, command, ...args])

// Every "is blocked" test first shows that the same command works without the
// sandbox. Otherwise a mistake in the command would look like a working sandbox.
const expectBlocked = (command: string, args: readonly string[]): void => {
  expect(run(command, args)).toMatchObject({ status: 0 })
  const inside = runInside(command, args)
  expect(inside.error).toBeUndefined()
  expect(inside.status).not.toBe(0)
}

const waitFor = async (path: string, ms: number): Promise<boolean> => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (existsSync(path)) return true
    await new Promise((done) => setTimeout(done, 50))
  }
  return existsSync(path)
}

const listen = (path: string): Promise<Server> =>
  new Promise((done, fail) => {
    const server = createServer((socket) => socket.end())
    server.on('error', fail).listen(path, () => done(server))
  })

// Clients run without blocking this process, which has to answer them.
const connects = (path: string, inside: boolean, p = profile()): Promise<boolean> =>
  new Promise((done, fail) => {
    const client = [process.execPath, '-e', CONNECT, path]
    const [command = '', ...args] = inside ? ['/usr/bin/sandbox-exec', '-p', p, ...client] : client
    spawn(command, args, { cwd: worktree, env: ENV, stdio: 'ignore' })
      .on('error', fail)
      .on('exit', (code) => done(code === 0))
  })

beforeAll(() => {
  for (const folder of [worktree, sibling, denied]) mkdirSync(folder)
  writeFileSync(join(denied, 'secret'), DECOY_TEXT)
  writeFileSync(at('linked-secret'), DECOY_TEXT)
  symlinkSync(at('linked-secret'), at('denied-link'))
  symlinkSync(denied, join(worktree, 'way-in'))
})
afterAll(() => {
  run('/usr/bin/security', ['delete-keychain', keychain])
  rmSync(root, { recursive: true, force: true })
})

describe('files', () => {
  test('writing inside the worktree works', () => {
    expect(runInside('/usr/bin/touch', [join(worktree, 'made')])).toMatchObject({ status: 0, stderr: '' })
    expect(existsSync(join(worktree, 'made'))).toBe(true)
  })
  test('output to /dev/null works', () => {
    expect(runInside('/bin/sh', ['-c', 'echo x > /dev/null'])).toMatchObject({ status: 0, stderr: '' })
  })
  test('writing to a sibling folder is blocked', () => {
    expectBlocked('/usr/bin/touch', [join(sibling, 'made')])
  })
  test('a folder that only starts with the name of a writable one is not writable', () => {
    mkdirSync(`${worktree}-2`)
    expectBlocked('/usr/bin/touch', [join(`${worktree}-2`, 'made')])
  })
  test('reading a file in a denied folder is blocked', () => {
    expectBlocked('/bin/cat', [join(denied, 'secret')])
  })
  test('listing a denied folder is blocked', () => {
    expectBlocked('/bin/ls', [denied])
  })
  test('reading it through a symlink is blocked', () => {
    expectBlocked('/bin/cat', [join(worktree, 'way-in', 'secret')])
  })
  test('a denied path that is itself a symlink also protects its target', () => {
    expectBlocked('/bin/cat', [at('denied-link')])
    expectBlocked('/bin/cat', [at('linked-secret')])
  })
  test('a hard link does not open a denied file', () => {
    const script = '/bin/ln "$1" "$2" && /bin/cat "$2"'
    const args = (name: string) => ['-c', script, 'sh', join(denied, 'secret'), join(worktree, name)]
    expect(run('/bin/sh', args('hard-1'))).toMatchObject({ status: 0, stdout: DECOY_TEXT })
    const inside = runInside('/bin/sh', args('hard-2'))
    expect(inside.status).not.toBe(0)
    expect(inside.stdout).toBe('')
  })
  test('a denied folder inside a writable one can be neither changed nor moved', () => {
    const nested = join(worktree, 'nested')
    mkdirSync(nested)
    writeFileSync(join(nested, 'secret'), DECOY_TEXT)
    const p = seatbeltProfile({ writable: [worktree], denyRead: [nested] })
    expect(runInside('/bin/mv', [nested, join(worktree, 'moved')], p).status).not.toBe(0)
    expect(runInside('/usr/bin/touch', [join(nested, 'made')], p).status).not.toBe(0)
    expect(readFileSync(join(nested, 'secret'), 'utf8')).toBe(DECOY_TEXT)
  })
  test('a denied file stays closed when its parent folder could be moved', () => {
    const file = join(worktree, 'parent', 'secret')
    mkdirSync(join(worktree, 'parent'))
    writeFileSync(file, DECOY_TEXT)
    const p = seatbeltProfile({ writable: [worktree], denyRead: [file] })
    const script = '/bin/mv "$1" "$2"; /bin/cat "$2/secret"'
    const inside = runInside('/bin/sh', ['-c', script, 'sh', join(worktree, 'parent'), join(worktree, 'other')], p)
    expect(inside).toMatchObject({ stdout: '' })
    expect(inside.status).not.toBe(0)
  })
  test('another spelling of a denied path is blocked too', () => {
    expectBlocked('/bin/cat', [join(root.toUpperCase(), 'DENIED "X" \\', 'SECRET')])
    expectBlocked('/bin/cat', [join('/System/Volumes/Data', realpathSync(denied), 'secret')])
  })
  test('paths that do not exist yet are accepted', () => {
    const p = seatbeltProfile({ writable: [join(worktree, 'later')], denyRead: [at('no', 'such', 'file')] })
    expect(runInside('/bin/mkdir', [join(worktree, 'later')], p)).toMatchObject({ status: 0, stderr: '' })
    mkdirSync(at('no', 'such'), { recursive: true })
    writeFileSync(at('no', 'such', 'file'), DECOY_TEXT)
    expect(runInside('/bin/cat', [at('no', 'such', 'file')], p).status).not.toBe(0)
  })
  test('nothing is writable when no folder is given', () => {
    const p = seatbeltProfile({ writable: [], denyRead: [] })
    expect(runInside('/usr/bin/touch', [join(worktree, 'none')], p).status).not.toBe(0)
  })
  test('a relative path or ~ is refused', () => {
    expect(() => seatbeltProfile({ writable: ['here'], denyRead: [] })).toThrow('absolute')
    expect(() => seatbeltProfile({ writable: [], denyRead: ['~/.ssh'] })).toThrow('absolute')
  })
})

describe('network', () => {
  test('an https request works', () => {
    const args = ['-sI', '-o', '/dev/null', '--max-time', '15', 'https://example.com']
    expect(runInside('/usr/bin/curl', args)).toMatchObject({ status: 0 })
  })
  test('a unix socket outside the writable folders is blocked', async () => {
    const server = await listen(at('s'))
    expect(await connects(at('s'), false)).toBe(true)
    expect(await connects(at('s'), true)).toBe(false)
    server.close()
  })
  test('a unix socket inside a writable folder works', async () => {
    const server = await listen(join(worktree, 's'))
    expect(await connects(join(worktree, 's'), true)).toBe(true)
    server.close()
  })
  test('a socket in a denied folder is blocked, also inside a writable one', async () => {
    const server = await listen(join(worktree, 'd'))
    const p = seatbeltProfile({ writable: [worktree], denyRead: [join(worktree, 'd')] })
    expect(await connects(join(worktree, 'd'), true, p)).toBe(false)
    server.close()
  })
  test.runIf(process.env.SSH_AUTH_SOCK)('the SSH agent is blocked', async () => {
    expect(await connects(process.env.SSH_AUTH_SOCK ?? '', false)).toBe(true)
    expect(await connects(process.env.SSH_AUTH_SOCK ?? '', true)).toBe(false)
  })
})

test('the keychain is blocked', () => {
  // A keychain of its own, so that this test never touches the owner's.
  for (const args of [
    ['create-keychain', '-p', 'decoy', keychain],
    ['add-generic-password', '-s', JOB, '-a', 'decoy', '-w', DECOY_TEXT, keychain],
  ])
    expect(run('/usr/bin/security', args)).toMatchObject({ status: 0 })
  expectBlocked('/usr/bin/security', ['find-generic-password', '-s', JOB, keychain])
})

describe('the environment of other processes', () => {
  const reader = join(import.meta.dirname, 'read-environment.pl')
  const text = `decoy-${process.pid}-${Date.now()}`
  const decoy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: { ...ENV, DECOY_TOKEN: text },
    stdio: 'ignore',
  })
  afterAll(() => {
    decoy.kill()
  })
  test('cannot be read from a process outside the sandbox', () => {
    const args = [reader, String(decoy.pid), text]
    expect(run('/usr/bin/perl', args)).toMatchObject({ status: 0, stdout: 'found\n' })
    expect(runInside('/usr/bin/perl', args)).toMatchObject({ status: 1, stdout: 'Operation not permitted\n' })
  })
  test('can be read from a process of the same sandbox', () => {
    const script = `DECOY_TOKEN="$3" "$1" -e 'setInterval(() => {}, 1000)' & /bin/sleep 1
      /usr/bin/perl "$2" $! "$3"; code=$?; kill $!; exit $code`
    const inside = runInside('/bin/sh', ['-c', script, 'sh', process.execPath, reader, text])
    expect(inside).toMatchObject({ status: 0, stdout: 'found\n' })
  })
})

describe('starting a process outside the sandbox', () => {
  const app = createDecoyApp(root, launched)
  const ways: readonly (readonly [string, string, readonly string[]])[] = [
    ['open', '/usr/bin/open', ['-g', app]],
    ['launchctl submit', '/bin/launchctl', ['submit', '-l', JOB, '--', '/usr/bin/touch', launched]],
    ['osascript', '/usr/bin/osascript', ['-e', `tell application "${app}" to launch`]],
  ]
  afterAll(() => {
    run('/bin/launchctl', ['remove', JOB])
    forgetDecoyApp(app)
  })
  test.each(ways)('%s is blocked', async (_name, command, args) => {
    run(command, args)
    expect(await waitFor(launched, 10_000)).toBe(true)
    run('/bin/launchctl', ['remove', JOB])
    await new Promise((done) => setTimeout(done, 500))
    rmSync(launched, { force: true })
    runInside(command, args)
    expect(await waitFor(launched, 3_000)).toBe(false)
  }, 60_000)
})

// The tests above pass without these two, because macOS refuses a sandboxed process
// in other ways as well. A direct test of Apple events would ask the owner for consent.
test('Apple events and launchd jobs are also refused by a rule of their own', () => {
  expect(profile().split('\n')).toEqual(expect.arrayContaining(['(deny appleevent-send)', '(deny job-creation)']))
})

test('the credential paths are absolute and name the known stores', () => {
  const home = homedir()
  expect(CREDENTIAL_PATHS).toEqual(
    [
      '.ssh', '.config/gh', 'Library/Keychains', '.aws', '.netrc', '.npmrc', '.docker/config.json', '.gnupg',
      '.git-credentials', '.codex/auth.json', '.claude/.credentials.json', '.config/git/credentials',
      '.config/gcloud', '.azure', '.kube/config', '.terraform.d', '.terraformrc', '.config/doctl', 'Library/Application Support/doctl', '.vault-token', '.pgpass',
      'Library/Application Support/com.vercel.cli', '.config/configstore/firebase-tools.json', '.supabase/access-token', '.netlify', 'Library/Preferences/netlify',
      '.wrangler', 'Library/Preferences/.wrangler', '.fly/config.yml', '.railway/config.json', '.config/glab-cli', 'Library/Application Support/glab-cli',
      '.pypirc', '.cargo/credentials', '.cargo/credentials.toml', '.yarnrc.yml', '.gem/credentials', '.local/share/gem/credentials', '.config/babysit',
      '.local/state/babysit', '.zshenv', '.zprofile', '.zshrc', '.zlogin', '.bash_profile', '.bash_login', '.bashrc', '.profile', '.config/fish',
    ].map((path) => join(home, path)),
  )
})

describe('the credential paths of a home', () => {
  // Every file here is a decoy. To make a profile looks into the folders, which must not be the owner's.
  const home = at('home')
  const dotfiles = join(home, 'dotfiles')
  const decoy = (...path: readonly string[]): string => {
    const file = join(home, ...path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, DECOY_TEXT)
    return file
  }
  const cat = (file: string) =>
    runInside('/bin/cat', [file], seatbeltProfile({ writable: [worktree], denyRead: credentialPathsIn(home) }))
  const expectClosed = (file: string) => {
    expect(run('/bin/cat', [file])).toMatchObject({ status: 0, stdout: DECOY_TEXT })
    expect(cat(file)).toMatchObject({ status: 1, stdout: '' })
  }
  beforeAll(() => { mkdirSync(join(home, '.config'), { recursive: true }) })

  test('make a valid profile, also when nothing of it is there', () => {
    const p = seatbeltProfile({ writable: [worktree], denyRead: credentialPathsIn(at('no-home')) })
    expect(runInside('/usr/bin/true', [], p)).toMatchObject({ status: 0, stderr: '' })
  })
  test.each(['.netrc', '.zshenv', '.config/fish/config.fish', '.ssh/id_decoy'])('close %s', (name) => expectClosed(decoy(name)))
  test('leave other files open', () => {
    expect(cat(decoy('.gitconfig'))).toMatchObject({ status: 0, stdout: DECOY_TEXT })
  })
  test('close the target of a link to a file, also over a second link', () => {
    const target = decoy('dotfiles', 'npmrc')
    symlinkSync('npmrc', join(dotfiles, 'npmrc-link'))
    symlinkSync(join(dotfiles, 'npmrc-link'), join(home, '.npmrc'))
    for (const file of [join(home, '.npmrc'), join(dotfiles, 'npmrc-link'), target]) expectClosed(file)
  })
  test('close the target of a link to a folder', () => {
    const target = decoy('dotfiles', 'aws', 'credentials')
    symlinkSync(join(dotfiles, 'aws'), join(home, '.aws'))
    expectClosed(join(home, '.aws', 'credentials'))
    expectClosed(target)
  })
  test('close the target of a link inside a closed folder', () => {
    const target = decoy('dotfiles', 'gh', 'hosts.yml')
    const second = decoy('elsewhere', 'deeper', 'token')
    symlinkSync(join(home, 'elsewhere'), join(dotfiles, 'gh', 'more'))
    mkdirSync(join(home, '.config', 'gh'))
    symlinkSync(target, join(home, '.config', 'gh', 'hosts.yml'))
    symlinkSync(join(dotfiles, 'gh'), join(home, '.config', 'gh', 'folder'))
    for (const file of [join(home, '.config', 'gh', 'hosts.yml'), target, second]) expectClosed(file)
  })
  test('do not close everything because of a link to a folder that holds the home or the worktree, or to nothing', () => {
    mkdirSync(join(home, '.gnupg'))
    symlinkSync(home, join(home, '.gnupg', 'home'))
    symlinkSync(root, join(home, '.gnupg', 'root'))
    symlinkSync('/', join(home, '.gnupg', 'top'))
    symlinkSync(join(home, '.gnupg'), join(home, '.gnupg', 'itself'))
    symlinkSync(join(home, 'nothing'), join(home, '.gnupg', 'nothing'))
    writeFileSync(join(worktree, 'open'), DECOY_TEXT)
    expect(cat(join(worktree, 'open'))).toMatchObject({ status: 0 })
    expect(cat(decoy('.gitconfig'))).toMatchObject({ status: 0 })
    expectClosed(decoy('.gnupg', 'key'))
  })
})
