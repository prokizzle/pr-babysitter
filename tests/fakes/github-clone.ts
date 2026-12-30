// PR 7 in real git repositories: `octo/app` on the "server", the owner's clone, and olga's clone from
// which she pushes. The fake `gh` tells the same story as the server. Nothing of this machine's own git
// configuration is used.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { WorkspaceRequest } from '../../src/core/ports.js'
import { API, fakeGitHub, fixture, freshness, PR, REPO, run, type Json } from './github.js'

export const BRANCH = 'olga/button'

export const githubClone = () => {
  const gh = fakeGitHub()
  const at = (...path: readonly string[]) => join(gh.folder, ...path)
  const server = at('server', REPO)
  const [clone, olgas, folder] = [at('clone'), at('olgas'), at('worktrees')]
  const env = { ...gh.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' }
  const git = (cwd: string, ...args: readonly string[]): string => run('git', args, cwd, env)

  writeFileSync(at('.gitconfig'), '[user]\n\tname = Olga\n\temail = olga@example.com\n[init]\n\tdefaultBranch = main\n')
  mkdirSync(server, { recursive: true })
  git(server, 'init', '-q', '--bare', '--template=')
  git(gh.folder, 'clone', '-q', '--template=', `file://${server}`, olgas)

  // The head moves with every commit that olga pushes.
  const commit = (branch: string, files: Readonly<Record<string, string>>, message = 'change'): string => {
    const isNew = git(olgas, 'branch', '--list', branch) === ''
    git(olgas, 'checkout', '-q', ...(isNew ? ['-b'] : []), branch)
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(olgas, name)), { recursive: true })
      writeFileSync(join(olgas, name), text)
      if (name.startsWith('.husky/')) chmodSync(join(olgas, name), 0o755)
    }
    git(olgas, 'add', '-A')
    git(olgas, 'commit', '-q', '-m', message)
    git(olgas, 'push', '-q', '--force', 'origin', branch)
    tell()
    return git(olgas, 'rev-parse', 'HEAD')
  }
  const tip = (branch: string): string => {
    try {
      return git(server, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`)
    } catch {
      return PR.headRefOid
    }
  }
  // Lets the fake GitHub say what the server has.
  const tell = (over: Json = {}): void => {
    const headRefOid = tip(BRANCH)
    gh.pr({ headRefOid })
    const overview = fixture('overview')
    overview.data.repository.pullRequests.nodes[0].headRefOid = headRefOid
    gh.answer('graphql Overview', { json: overview })
    gh.answer('graphql Freshness', { json: freshness(headRefOid, 0) })
    gh.answer('graphql MergeState', { json: { data: { viewer: { login: 'owner' }, repository: { pullRequest: {
      id: 'PR_7', state: 'OPEN', headRefOid, isInMergeQueue: false, autoMergeRequest: null } } } } })
    gh.answer('pr view', { json: {
      state: 'OPEN', headRefName: BRANCH, baseRefName: 'main', headRefOid, isCrossRepository: false,
      headRepository: { name: 'app' }, headRepositoryOwner: { login: 'octo' }, autoMergeRequest: null,
      maintainerCanModify: false, url: `file://${server}/pull/7`, ...over,
    } })
  }
  gh.answer('repo view', { json: { defaultBranchRef: { name: 'main' } } })
  gh.answer(`GET ${API}/branches/${encodeURIComponent(BRANCH)}`, { json: { protected: false } })
  gh.answer('pr list', { json: [] })
  gh.answer('pr merge', { text: '' })
  gh.answer('graphql ReadFile', { json: { data: { repository: { object: null } } } })

  commit('main', { 'app.txt': 'one\n', 'list.txt': 'a\n' })
  const head = commit(BRANCH, { 'button.txt': 'button\n' })
  git(gh.folder, 'clone', '-q', '--template=', `file://${server}`, clone)

  const ask = (op: WorkspaceRequest['op'], expectSha: string) =>
    gh.forge.workspace({ repo: REPO, path: clone, pr: 7, folder, op, expectSha }, gh.signal)
  return {
    gh, clone, folder, olgas, head, git, commit, tip, tell, ask,
    // Commits in the program's worktree, as the program does after an agent's work.
    change: (tree: string, name: string, text: string): string => {
      writeFileSync(join(tree, name), text)
      git(tree, 'add', '-A')
      git(tree, 'commit', '-q', '-m', `fix: ${name}`)
      return git(tree, 'rev-parse', 'HEAD')
    },
    worktrees: (): readonly string[] => (existsSync(folder) ? readdirSync(folder) : []),
    // What the script was asked to do, as far as `gh` can see it.
    reads: (): number => gh.keys().filter((k) => k === 'pr view').length,
    ownersView: (): Json => ({
      head: git(clone, 'symbolic-ref', 'HEAD'),
      refs: git(clone, 'for-each-ref'),
      stashes: git(clone, 'stash', 'list'),
      status: git(clone, 'status', '--porcelain'),
      staged: git(clone, 'diff', '--cached'),
      config: readFileSync(join(clone, '.git/config'), 'utf8'),
      file: readFileSync(join(clone, 'app.txt'), 'utf8'),
    }),
  }
}
export type GithubClone = ReturnType<typeof githubClone>
