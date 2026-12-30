// The GitHub plugin in this process, with the fake `gh`. By default GitHub answers with the recorded
// fixtures: PR 7 of octo/app, by olga, who can write. The viewer is owner.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { createForge } from '../../src/plugins/github/forge.js'

// Each `gh` and `git` is a process, and other tests keep the machine busy.
vi.setConfig({ testTimeout: 30_000 })

const FIXTURES = join(import.meta.dirname, '../fixtures/github')

// Fixtures and answers are plain JSON. Tests change copies of them.
export type Json = any

export interface Answer {
  readonly json?: Json
  readonly text?: string
  // What `--paginate --slurp` prints.
  readonly pages?: readonly Json[]
  readonly status?: number
  readonly error?: string
  readonly code?: number
  readonly headers?: Readonly<Record<string, string>>
}
export interface GhCall {
  readonly key: string
  readonly args: readonly string[]
  readonly stdin: string
  readonly env: Readonly<Record<string, string>>
}

export const fixture = (name: string): Json => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'))
export const prIn = (response: Json): Json => response.data.repository.pullRequest

export const REPO = 'octo/app'
export const API = `repos/${REPO}`
export const PR: Json = prIn(fixture('pull-request'))
export const HEAD: string = PR.headRefOid
export const MAIN: string = fixture('overview').data.repository.defaultBranchRef.target.oid
export const RUNS = `GET ${API}/actions/runs?head_sha=${MAIN}&branch=main&event=push&per_page=100&page=1`
export const ACTIVITY = `GET ${API}/activity?ref=refs/heads/olga%2Fbutton&per_page=100`
export const DIFF = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-const size = 1\n+const size = 2\n'

export const permission = (login: string) => `GET ${API}/collaborators/${login}/permission`
const canWrite = (login: string) => ({ [permission(login)]: { json: { permission: 'write' } } })
const noReferences = () => {
  const response = fixture('references')
  prIn(response).timelineItems.nodes = []
  return response
}

const defaults = (): Readonly<Record<string, Answer | readonly Answer[]>> => ({
  'graphql Overview': { json: fixture('overview') },
  'graphql PullRequest': { json: fixture('pull-request') },
  'graphql Checks': { json: fixture('checks') },
  'graphql Threads': { json: fixture('threads') },
  'graphql ReviewRequests': { json: fixture('review-requests') },
  'graphql ReviewRequestEvents': { json: fixture('review-request-events') },
  'graphql References': { json: noReferences() },
  'graphql Freshness': { json: freshness(HEAD, 0) },
  'graphql Profile': { json: fixture('profile') },
  [RUNS]: { json: fixture('runs') },
  [ACTIVITY]: { pages: [fixture('activity')] },
  [`GET ${API}/pulls/7/reviews?per_page=100`]: { pages: [fixture('reviews')] },
  [`GET ${API}/pulls/7/comments?per_page=100`]: { pages: [fixture('inline-comments')] },
  [`GET ${API}/issues/7/comments?per_page=100`]: { pages: [fixture('issue-comments')] },
  [`GET ${API}/pulls/7/files?per_page=100`]: { pages: [fixture('files')] },
  [`GET ${API}/pulls/7`]: { text: DIFF },
  ...canWrite('olga'),
  ...canWrite('rita'),
  ...canWrite('owner'),
})

export const freshness = (headRefOid: string, behindBy: number) => ({
  data: { repository: { pullRequest: { headRefOid, baseRef: { compare: { behindBy } } } } },
})

let folders: readonly string[] = []
export const temporaryFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), 'babysit-github-'))
  folders = [...folders, folder]
  return folder
}
afterEach(() => {
  folders.forEach((folder) => rmSync(folder, { recursive: true, force: true }))
  folders = []
})

export const fakeGitHub = () => {
  const folder = temporaryFolder()
  const save = (answers: object) => writeFileSync(join(folder, 'answers.json'), JSON.stringify(answers))
  const saved = (): Readonly<Record<string, Json>> => JSON.parse(readFileSync(join(folder, 'answers.json'), 'utf8'))
  save(defaults())
  appendFileSync(join(folder, 'calls.jsonl'), '')
  const env = { PATH: `${import.meta.dirname}:${process.env['PATH'] ?? ''}`, HOME: folder, FAKE_GH: folder }
  const forge = createForge(env)
  const { signal } = new AbortController()
  const clone = { repo: REPO, path: folder }

  const answer = (key: string, value: Answer | readonly Answer[]): void => save({ ...saved(), [key]: value })
  const calls = (): readonly GhCall[] =>
    readFileSync(join(folder, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return {
    folder,
    env,
    forge,
    signal,
    clone,
    answer,
    calls,
    keys: (): readonly string[] => calls().map((c) => c.key),
    // Everything that is not a read.
    writes: (): readonly GhCall[] =>
      calls().filter(({ key, stdin }) => !/^(GET|graphql|pr view|pr list|repo view|config get)/.test(key) || /^\s*mutation/.test(queryOf(stdin))),
    // Changes the PR that GitHub gives.
    pr: (over: Json): void => {
      const response = fixture('pull-request')
      Object.assign(prIn(response), over)
      answer('graphql PullRequest', { json: response })
    },
    rest: (path: string, ...pages: readonly Json[]): void =>
      answer(`GET ${API}/${path}?per_page=100`, { pages }),
    facts: (): Promise<PrFacts> => forge.facts({ ...clone, pr: 7 }, signal),
    overview: () => forge.overview(clone, signal),
    run,
  }
}
export type FakeGitHub = ReturnType<typeof fakeGitHub>

const queryOf = (stdin: string): string => {
  const body: Json = stdin === '' ? {} : JSON.parse(stdin)
  return String(body.query ?? '')
}

export const valueOf = <T>(read: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string }): T => {
  if (!read.ok) throw new Error(`the read failed: ${read.reason}`)
  return read.value
}

export const hasFile = (...path: readonly string[]): boolean => existsSync(join(...path))
export const run = (command: string, args: readonly string[], cwd: string, env: Record<string, string>): string =>
  execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
