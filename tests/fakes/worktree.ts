// A clone with a worktree at a PR's commit, as the workflow's script makes it. The home is a temporary one with a git
// identity of its own, so nothing of this machine's own git configuration is used.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { linksOf, stateOf, type OwnGit } from '../../src/daemon/git-data.js'

let folders: readonly string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
  folders = []
})

export const OWNER = 'Olga Owner <olga@example.com>'

// A folder that goes after the test, with a home in it.
export const aTemporaryHome = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bsw-')))
  folders = [...folders, root]
  const home = join(root, 'home')
  mkdirSync(home)
  vi.stubEnv('HOME', home)
  vi.stubEnv('XDG_CONFIG_HOME', join(home, '.config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  return { root, home }
}

export const aWorktree = () => {
  const { root, home } = aTemporaryHome()
  const [clone, tree] = [join(root, 'clone'), join(root, 'tree')]
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Olga Owner\n\temail = olga@example.com\n[init]\n\tdefaultBranch = main\n')
  const git = (cwd: string, ...args: readonly string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  const write = (path: string, text: string, folder = tree): void => {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
  const commitIn = (folder: string, files: Readonly<Record<string, string>>, message = 'feat: change'): string => {
    for (const [path, text] of Object.entries(files)) write(path, text, folder)
    git(folder, 'add', '-A')
    git(folder, 'commit', '-q', '-m', message)
    return git(folder, 'rev-parse', 'HEAD')
  }
  git(root, 'init', '-q', '--template=', clone)
  const start = commitIn(clone, { 'app.txt': 'one\n', 'src/a.ts': 'a\n', '.gitignore': 'build/\n' })
  git(clone, 'worktree', 'add', '-q', '--detach', tree, start)
  // A program that leaves a mark when it runs. git would run it as a file watcher or a hook.
  const mark = join(root, 'it-ran')
  const program = join(root, 'program.sh')
  writeFileSync(program, `#!/bin/sh\ntouch '${mark}'\n`)
  chmodSync(program, 0o755)
  const gitFile = readFileSync(join(tree, '.git'), 'utf8')
  const own: OwnGit = { path: tree, gitFile, gitLinks: linksOf(tree, gitFile), gitState: null }
  return {
    root, home, clone, tree, start, mark, program, write, commitIn,
    git: (...args: readonly string[]) => git(tree, ...args),
    inClone: (...args: readonly string[]) => git(clone, ...args),
    gitFile, own,
    // As it is recorded before code of others runs.
    ownNow: (): OwnGit => ({ ...own, gitState: stateOf(tree, gitFile) }),
    // A repository whose own settings make git run the program.
    plant: (path: string): void => {
      git(root, 'init', '-q', '--template=', join(tree, path))
      git(join(tree, path), 'commit', '-q', '--allow-empty', '-m', 'x')
      git(join(tree, path), 'config', 'core.fsmonitor', program)
    },
  }
}
