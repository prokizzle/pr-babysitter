// The repo's check command runs PR code. Every login here is a decoy in a temporary home.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { endLostCheck, runCheck, type CheckOptions } from '../../src/daemon/check-command.js'
import { markJob } from '../../src/sandbox/end-job.js'
import { seatbeltProfile } from '../../src/sandbox/seatbelt.js'
import { unlockFolder } from '../../src/sandbox/unlock-folder.js'
import { isAlive } from '../fakes/plugin-host.js'
import { aTemporaryHome } from '../fakes/worktree.js'

const DECOY = 'decoy-content'
const LIMIT = 20_000
const world = () => {
  const { root, home } = aTemporaryHome()
  const cwd = join(root, 'tree')
  mkdirSync(cwd)
  const decoy = (path: string, text = DECOY): string => {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), text)
    return join(home, path)
  }
  return {
    root, home, cwd, decoy,
    check: (command: string, over: Partial<CheckOptions> = {}) =>
      runCheck({ command, cwd, sandbox: true, extraWritable: [], limitMs: LIMIT, ...over }),
  }
}

describe('the result', () => {
  test('is passed with exit code 0, and has the end of what was printed', async () => {
    const w = world()
    expect(await w.check('echo out; echo err >&2; touch made')).toEqual({ passed: true, tail: 'out\nerr' })
    expect(existsSync(join(w.cwd, 'made'))).toBe(true)
  })
  test.each(['echo no; exit 3', 'echo no; kill -9 $$'])('is not passed for: %s', async (command) =>
    expect(await world().check(command)).toEqual({ passed: false, tail: 'no' }))
  test('of a folder that is gone is an error', async () => {
    const w = world()
    await expect(runCheck({ command: 'true', cwd: join(w.root, 'gone'), sandbox: true, extraWritable: [], limitMs: LIMIT })).rejects.toThrow('gone')
  })
  test('has only the last lines, and no secret', async () => {
    const w = world()
    const token = ['ghp', 'x1'.repeat(18)].join('_')
    writeFileSync(join(w.cwd, 'log'), `${'line of text\n'.repeat(100_000)}use ${token}\nend\n`)
    const { tail } = await w.check('cat log')
    expect(tail.length).toBeLessThan(10_000)
    expect(tail).toMatch(/^line of text\n[\s\S]*use \[redacted\]\nend$/)
  })
})

describe.each([true, false])('with sandbox = %s', (sandbox) => {
  test('the environment has nothing but what is needed', async () => {
    const w = world()
    for (const name of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'BASH_ENV', 'ENV', 'NODE_OPTIONS']) vi.stubEnv(name, 'decoy')
    vi.stubEnv('LANG', 'en_US.UTF-8')
    vi.stubEnv('TERM', 'xterm')
    // Not `env`: a shell adds a few names of its own.
    const { tail } = await w.check(`'${process.execPath}' -e 'console.log(Object.keys(process.env).sort().join())'`, { sandbox })
    const names = tail.split(',').filter((n) => !['PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING'].includes(n))
    expect(names).toEqual(['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'HOME', 'LANG', 'PATH', 'SHELL', 'TERM', 'TMPDIR', 'USER', 'ZDOTDIR'].filter((n) => /^(?:ZDOTDIR|GIT_CONFIG_.*)$/.test(n) || process.env[n] !== undefined))
  })
  test('git starts no file watcher, also if the owner wants one', async () => {
    const w = world()
    w.decoy('.gitconfig', '[core]\n\tfsmonitor = true\n')
    expect(await w.check('git config core.fsmonitor', { sandbox })).toEqual({ passed: true, tail: 'false' })
  })
  test('zsh does not read the startup files of the owner', async () => {
    const w = world()
    for (const name of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) w.decoy(name, 'export DECOY_TOKEN=decoy-content\n')
    expect(await w.check('zsh -c \'echo "[$DECOY_TOKEN]"\'; zsh -lic \'echo "[$DECOY_TOKEN]"\' 2>/dev/null', { sandbox })).toMatchObject({ tail: '[]\n[]' })
  })
  test('the temporary folder is one of its own, and is gone afterwards', async () => {
    const w = world()
    const { tail } = await w.check('touch "$TMPDIR/made" && ls "$TMPDIR" && echo "$TMPDIR"', { sandbox })
    const [made, folder = ''] = tail.split('\n')
    expect(made).toBe('made')
    expect(folder).not.toBe(tmpdir())
    expect(existsSync(folder)).toBe(false)
  })
  test('the temporary folder goes also if the command locked what is in it', async () => {
    const { tail } = await world().check('cd "$TMPDIR" && mkdir a && touch a/file && chflags uchg a/file && chmod 0 a && pwd', { sandbox })
    // Before the check, so that a failure leaves nothing behind.
    const isThere = existsSync(tail)
    if (isThere) await unlockFolder(dirname(tail)).then(() => rmSync(dirname(tail), { recursive: true }))
    expect(tail).toContain('/bsc-')
    expect(isThere).toBe(false)
  })
  test('the limit ends the whole process group', async () => {
    const w = world()
    const began = Date.now()
    const { passed, tail } = await w.check('sleep 60 & echo $!; sleep 60', { sandbox, limitMs: 1000 })
    expect(passed).toBe(false)
    expect(tail).toContain('did not end within 1 s')
    expect(isAlive(Number(tail.split('\n')[0]))).toBe(false)
    expect(Date.now() - began).toBeLessThan(10_000)
  })
  test('what it leaves running is ended too, before the result is there', async () => {
    const { passed, tail } = await world().check('sleep 60 & echo $!', { sandbox })
    expect(passed).toBe(true)
    expect(isAlive(Number(tail))).toBe(false)
  })
})

describe('the sandbox', () => {
  test.each(['.netrc', '.npmrc', '.ssh/id_decoy', '.config/gh/hosts.yml', '.zshrc', '.config/fish/config.fish'])('a command that reads %s fails', async (name) => {
    const w = world()
    const file = w.decoy(name)
    expect(await w.check(`cat '${file}'`, { sandbox: false })).toEqual({ passed: true, tail: DECOY })
    const inside = await w.check(`cat '${file}'`)
    expect(inside.passed).toBe(false)
    expect(inside.tail).not.toContain(DECOY)
  })
  test.each([
    '.config/gcloud/application_default_credentials.json', '.azure/msal_token_cache.json', '.kube/config', '.pypirc', '.cargo/credentials.toml',
    '.config/git/credentials', '.yarnrc.yml', '.gem/credentials', '.terraform.d/credentials.tfrc.json', '.supabase/access-token',
    'Library/Application Support/com.vercel.cli/auth.json', '.config/configstore/firebase-tools.json',
  ])('the login of a well-known tool is closed: %s', async (name) => {
    const w = world()
    const inside = await w.check(`cat '${w.decoy(name)}'`)
    expect(inside).toMatchObject({ passed: false, tail: expect.stringContaining('not permitted') })
  })
  test('what the owner closed is closed too', async () => {
    const w = world()
    const [file, open] = [w.decoy('.config/acme/token'), w.decoy('.config/other')]
    expect(await w.check(`cat '${file}'`, { closed: [dirname(file)] })).toMatchObject({ passed: false, tail: expect.stringContaining('not permitted') })
    expect(await w.check(`cat '${open}'`, { closed: [dirname(file)] })).toMatchObject({ passed: true })
  })
  test('a login that is a link into another folder is closed there too', async () => {
    const w = world()
    const target = w.decoy('dotfiles/npmrc')
    symlinkSync(target, join(w.home, '.npmrc'))
    const inside = await w.check(`cat '${target}'`)
    expect(inside).toMatchObject({ passed: false, tail: expect.stringContaining('not permitted') })
  })
  test('nothing outside the worktree can be written, also not the folder that zsh starts in', async () => {
    const w = world()
    expect(await w.check(`touch '${w.root}/made'`)).toMatchObject({ passed: false })
    expect(await w.check('touch "$ZDOTDIR/.zshenv"')).toMatchObject({ passed: false })
    expect(readdirSync(w.root).toSorted()).toEqual(['home', 'tree'])
  })
  test('the folders for package caches can be written, but no login inside one', async () => {
    const w = world()
    const cache = join(w.home, 'cache')
    const login = w.decoy('.config/gh/hosts.yml')
    const extraWritable = [cache, join(w.home, '.config')]
    expect(await w.check(`mkdir '${cache}'`)).toMatchObject({ passed: false })
    expect(await w.check(`mkdir '${cache}' && touch '${cache}/made' '${w.home}/.config/made'`, { extraWritable })).toEqual({ passed: true, tail: '' })
    for (const command of [`cat '${login}'`, `echo x > '${login}'`, `mv '${w.home}/.config/gh' '${cache}/gh'`, `ln '${login}' '${cache}/login'`]) {
      const { passed, tail } = await w.check(command, { extraWritable })
      expect({ command, passed }).toEqual({ command, passed: false })
      expect(tail).not.toContain(DECOY)
    }
    expect(readFileSync(login, 'utf8')).toBe(DECOY)
    expect(await w.check(`touch '${w.home}/made'`, { extraWritable })).toMatchObject({ passed: false })
  })
})

describe('a command that is no longer wanted', () => {
  test('is ended at once, with all that it started', async () => {
    const w = world()
    const stop = new AbortController()
    const running = w.check('sleep 60 & echo $! > pid; wait', { signal: stop.signal })
    await vi.waitFor(() => expect(readFileSync(join(w.cwd, 'pid'), 'utf8')).toMatch(/\d+\n/), { timeout: 5000 })
    stop.abort()
    expect(await running).toEqual({ passed: false, tail: 'The command was cancelled.' })
    expect(isAlive(Number(readFileSync(join(w.cwd, 'pid'), 'utf8')))).toBe(false)
  })
  test('of an earlier life of the program is found by its folder, and ended', async () => {
    const w = world()
    const folder = join(w.root, 'bsc-lost')
    const { closed } = markJob(join(folder, 'm'))
    const profile = seatbeltProfile({ writable: [w.cwd], denyRead: [closed] })
    // The numbers of the shell and of what it started.
    const command = 'sleep 60 & echo $$ $!; wait'
    const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', command], { cwd: w.cwd, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const [printed] = await once(child.stdout, 'data')
    const pids = String(printed).trim().split(' ').map(Number)
    expect(pids.map(isAlive)).toEqual([true, true])
    await endLostCheck(folder)
    // Not how the shell ended: once what it waits for is ended, it can exit by itself before its own signal.
    expect(pids.map(isAlive)).toEqual([false, false])
    expect(existsSync(folder)).toBe(false)
  })
  test('is not looked for in a folder that is none of these', async () => {
    const w = world()
    await endLostCheck(w.cwd)
    await endLostCheck(join(w.root, 'bsc-gone'))
    expect(existsSync(w.cwd)).toBe(true)
  })
}, 30_000)
