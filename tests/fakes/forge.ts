// A forge in memory: PRs, checks, comments, merges, and worktrees that are real folders. It answers as the
// contract of a forge says. A test changes it as people and CI would, and can look at what the program did.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Check, PrFacts, PrSummary, RepoProfile } from '../../src/core/facts.js'
import type { ActResult, Forge, ForgeAction, Overview, WorkspaceRequest, WorkspaceResult } from '../../src/core/ports.js'
import type { Clock } from '../../src/daemon/clock.js'
import { PluginError, type PluginHandle } from '../../src/daemon/plugin-host.js'
import { aComment, aPr, aProfile, aReview, bot, writer } from './facts.js'

export const VIEWER = 'owner'

type RebaseStatus = 'ok' | 'conflicts' | 'not_rebased' | 'stopped'

interface FakePr {
  readonly facts: PrFacts
  // What the forge still misses before it allows a merge.
  readonly missing: string | null
  readonly rebase: RebaseStatus
}
interface FakeRepo {
  readonly prs: ReadonlyMap<number, FakePr>
  readonly profile: RepoProfile
  readonly health: Overview['health']
  readonly file: string | null
  // The default branch and the protected ones.
  readonly lasting: readonly string[]
}
interface Tree {
  readonly path: string
  readonly recorded: string
  readonly head: string
  readonly isMidRebase: boolean
}
export interface Call {
  readonly method: keyof Forge
  readonly repo: string
  readonly pr: number | null
}

const done = (detail: string, armedAt: number | null = null): ActResult => ({ done: true, detail, armedAt })
const notDone = (detail: string): ActResult => ({ done: false, detail, armedAt: null })

const summaryOf = (f: PrFacts): PrSummary => ({
  number: f.number, title: f.title, url: f.url, headSha: f.headSha, headBranch: f.headBranch, baseBranch: f.baseBranch,
  draft: f.draft, fromFork: f.fromFork, mergeable: f.mergeable, reviewDecision: f.reviewDecision, armed: f.armed,
  failed: f.failed, pending: f.pending, total: f.total, labels: f.labels, updatedAt: f.updatedAt,
})

export const fakeForge = (clock: Clock) => {
  let repos: ReadonlyMap<string, FakeRepo> = new Map()
  let trees: ReadonlyMap<string, Tree> = new Map()
  let calls: readonly Call[] = []
  let effects: readonly string[] = []
  let rate: Overview['rate'] = { remaining: 5000, limit: 5000, resetsAt: 0 }
  let made = 0
  let notes: readonly string[] = []
  let skew = 0
  let isDown = false
  let refusesToLeave = false
  let answers: readonly (ActResult | Error)[] = []
  let before: (call: Call) => void | Promise<void> = () => {}
  let after: (effect: string) => void = () => {}

  const newSha = () => (++made).toString(16).padStart(40, '0')
  const repoOf = (repo: string): FakeRepo => {
    const found = repos.get(repo)
    if (found === undefined) throw new PluginError('failed', `there is no repo ${repo}`)
    return found
  }
  const prOf = (repo: string, pr: number): FakePr => {
    const found = repoOf(repo).prs.get(pr)
    if (found === undefined) throw new PluginError('failed', `there is no PR ${pr}`)
    return found
  }
  // As the real one: the open PR that has the base branch as its head, or else the newest one that has ended.
  const factsOf = (repo: string, pr: number): PrFacts => {
    const { facts } = prOf(repo, pr)
    const { prs, lasting } = repoOf(repo)
    if (lasting.includes(facts.baseBranch)) return facts
    const ofBase = [...prs.values()].map((p) => p.facts).filter((f) => !f.fromFork && f.headBranch === facts.baseBranch)
    const parent = ofBase.find((f) => f.state === 'open') ?? ofBase.toSorted((a, b) => b.number - a.number)[0]
    return { ...facts, basePr: parent === undefined ? null : { number: parent.number, isOpen: parent.state === 'open' } }
  }
  const setRepo = (repo: string, over: Partial<FakeRepo>) => { repos = new Map([...repos, [repo, { ...repoOf(repo), ...over }]]) }
  const setPr = (repo: string, pr: number, over: Partial<FakePr>) =>
    setRepo(repo, { prs: new Map([...repoOf(repo).prs, [pr, { ...prOf(repo, pr), ...over }]]) })
  // Without its own `updatedAt`, a change is an activity on the PR.
  const change = (repo: string, pr: number, over: Partial<PrFacts>) => {
    const updatedAt = new Date(clock.now() + ++made).toISOString()
    setPr(repo, pr, { facts: { ...prOf(repo, pr).facts, updatedAt, ...over } })
  }
  const effect = (what: string) => { effects = [...effects, what]; after(what) }

  const merge = (repo: string, pr: number, { how, sha }: Extract<ForgeAction, { type: 'merge' }>): ActResult => {
    const { facts, missing } = prOf(repo, pr)
    if (facts.state === 'closed') return notDone('the PR is closed')
    if (facts.state === 'merged') return done('the PR is merged')
    if (facts.headSha !== sha) return notDone(`the PR is at ${facts.headSha}, not at ${sha}`)
    if (facts.armed && facts.autoMerge === null) return done('the PR is in the merge queue')
    if (missing === null && !repoOf(repo).profile.mergeQueue) {
      change(repo, pr, { state: 'merged', armed: false, autoMerge: null })
      effect(`merge ${repo}#${pr}`)
      return done('the PR is merged')
    }
    if (missing === null) {
      change(repo, pr, { armed: true, autoMerge: null })
      effect(`queue ${repo}#${pr}`)
      return done('the PR is in the merge queue')
    }
    if (how !== 'when_allowed') return notDone(missing)
    if (facts.autoMerge?.by.login === VIEWER) return done('auto-merge is on', facts.autoMerge.at)
    const at = clock.now() + skew
    change(repo, pr, { armed: true, autoMerge: { at, by: writer(VIEWER) } })
    effect(`arm ${repo}#${pr}`)
    return done('auto-merge is on', at)
  }

  // With the ID of the action as its marker, by which the real one also sees that it was posted before.
  const comment = (repo: string, pr: number, markerId: string, body: string) => {
    const { comments } = prOf(repo, pr).facts
    const all = comments.ok ? comments.value : []
    if (all.some((c) => c.markerId === markerId)) return
    const mine = aComment({ id: `ours-${all.length}`, author: writer(VIEWER), body, at: clock.now(), markerId })
    change(repo, pr, { comments: { ok: true, value: [...all, mine] } })
    effect(`reply ${repo}#${pr}`)
  }

  const act = (repo: string, pr: number, action: ForgeAction, actionId: string): ActResult => {
    const { facts } = prOf(repo, pr)
    switch (action.type) {
      case 'merge':
        return merge(repo, pr, action)
      case 'disarm':
        if (facts.armed) {
          change(repo, pr, { armed: false, autoMerge: null })
          effect(`disarm ${repo}#${pr}`)
        }
        return done('auto-merge is off')
      case 'resolve': {
        const threads = facts.threads.ok ? facts.threads.value : []
        if (!threads.some((t) => t.id === action.threadId)) return notDone(`there is no thread ${action.threadId}`)
        // Missing from the signature, as on the real one.
        change(repo, pr, {
          updatedAt: facts.updatedAt,
          threads: { ok: true, value: threads.map((t) => (t.id === action.threadId ? { ...t, resolved: true } : t)) },
        })
        effect(`resolve ${repo}#${pr}`)
        return done('the thread is resolved')
      }
      case 'reply':
        comment(repo, pr, actionId, action.text)
        return done('the reply is posted')
      case 'close':
        if (facts.state === 'open') {
          change(repo, pr, { state: 'closed' })
          effect(`close ${repo}#${pr}`)
        }
        return done('the PR is closed')
      case 'dismiss_bot_review': {
        const reviews = facts.reviews.ok ? facts.reviews.value : []
        const isOpen = reviews.some((r) => r.id === action.reviewId && r.vote === 'changes_requested')
        if (!isOpen) return done('the review does not block')
        if (facts.headSha !== action.sha) return notDone(`the PR is at ${facts.headSha}, not at ${action.sha}`)
        change(repo, pr, {
          reviewDecision: 'none',
          reviews: { ok: true, value: reviews.map((r) => (r.id === action.reviewId ? { ...r, vote: 'commented' } : r)) },
        })
        effect(`dismiss ${repo}#${pr}`)
        return done('the review is dismissed')
      }
      case 'rerun_failed': {
        const checks = facts.checks.ok ? facts.checks.value : []
        const isOfRun = (c: Check) => c.runId === action.runId && c.attempt === action.attempt && c.state === 'failed'
        if (!checks.some(isOfRun)) return done('the run was started again')
        change(repo, pr, {
          failed: 0, pending: checks.filter(isOfRun).length,
          checks: { ok: true, value: checks.map((c) => (isOfRun(c) ? { ...c, state: 'pending', attempt: action.attempt + 1 } : c)) },
        })
        effect(`rerun ${repo}#${pr}`)
        return done('the run was started again')
      }
      case 'note_scope':
        if (!notes.includes(actionId)) {
          notes = [...notes, actionId]
          effect(`note ${repo}#${pr}`)
        }
        return done('the note is in the text of the PR')
    }
  }

  const treeKey = ({ repo, pr }: WorkspaceRequest) => `${repo}#${pr}`
  const setTree = (p: WorkspaceRequest, tree: Tree | null) => {
    const others = [...trees].filter(([key]) => key !== treeKey(p))
    trees = new Map(tree === null ? others : [...others, [treeKey(p), tree]])
  }
  const stopped = (detail: string, tree?: Tree): WorkspaceResult =>
    ({ status: 'stopped', path: tree?.path ?? null, headSha: tree?.head ?? null, detail })
  const at = (status: WorkspaceResult['status'], tree: Tree, detail: string): WorkspaceResult =>
    ({ status, path: tree.path, headSha: tree.head, detail })

  const startTree = (p: WorkspaceRequest): WorkspaceResult => {
    const { headSha } = prOf(p.repo, p.pr).facts
    if (headSha !== p.expectSha) return stopped(`the worktree is of ${headSha}, not of ${p.expectSha}`)
    mkdirSync(p.folder, { recursive: true })
    const path = mkdtempSync(join(p.folder, `pr-${p.pr}-`))
    writeFileSync(join(path, '.git'), `gitdir: ${p.path}/.git/worktrees/${p.pr}\n`)
    const tree = { path, recorded: headSha, head: headSha, isMidRebase: false }
    setTree(p, tree)
    return at('ok', tree, 'started')
  }
  const rebase = (p: WorkspaceRequest, tree: Tree): WorkspaceResult => {
    if (tree.isMidRebase) return stopped('a rebase is not finished', tree)
    const status = prOf(p.repo, p.pr).rebase
    const next = { ...tree, head: status === 'ok' ? newSha() : tree.head, isMidRebase: status === 'conflicts' || status === 'stopped' }
    setTree(p, next)
    return at(status, next, `the rebase ended as ${status}`)
  }
  const push = (p: WorkspaceRequest, tree: Tree): WorkspaceResult => {
    const { facts } = prOf(p.repo, p.pr)
    if (facts.headSha !== tree.recorded) return stopped('the PR has a new head', tree)
    const pushes = facts.pushes.ok ? facts.pushes.value : []
    change(p.repo, p.pr, {
      headSha: tree.head, behindBase: false, mergeable: 'yes', lastPushAt: clock.now(),
      pushes: { ok: true, value: [...pushes, { by: writer(VIEWER), sha: tree.head }] },
    })
    const next = { ...tree, recorded: tree.head }
    setTree(p, next)
    effect(`push ${p.repo}#${p.pr}`)
    return at('ok', next, 'pushed')
  }
  const leave = (p: WorkspaceRequest, tree: Tree): WorkspaceResult => {
    if (refusesToLeave) return stopped('somebody else uses it', tree)
    const hasWork = tree.isMidRebase || tree.head !== tree.recorded
    if (p.op === 'leave' && hasWork) return stopped('it holds commits that were not pushed', tree)
    rmSync(tree.path, { recursive: true, force: true })
    setTree(p, null)
    return { status: 'ok', path: null, headSha: null, detail: 'removed' }
  }
  const workspace = (p: WorkspaceRequest): WorkspaceResult => {
    const tree = trees.get(treeKey(p))
    const isLeaving = p.op === 'leave' || p.op === 'discard'
    if (tree === undefined && p.op === 'start') return startTree(p)
    if (tree === undefined)
      return isLeaving ? { status: 'ok', path: null, headSha: null, detail: 'there is no worktree' } : stopped('no worktree')
    if (isLeaving) return leave(p, tree)
    if (tree.recorded !== p.expectSha) return stopped(`the worktree is of ${tree.recorded}, not of ${p.expectSha}`, tree)
    if (p.op === 'start') return at('ok', tree, 'the worktree was already there')
    return p.op === 'rebase' ? rebase(p, tree) : push(p, tree)
  }

  const answering = <P extends object, R>(method: keyof Forge, f: (p: P) => R) => async (p: P): Promise<R> => {
    const call = { method, repo: 'repo' in p ? String(p.repo) : '', pr: 'pr' in p ? Number(p.pr) : null }
    calls = [...calls, call]
    await before(call)
    if (isDown) throw new PluginError('down', 'the forge is down')
    return f(p)
  }

  const forge: Forge = {
    check: answering('check', () => ({ ok: true, problems: [] })),
    identify: answering('identify', ({ path }) => {
      const repo = [...repos.keys()].find((name) => `${path}/`.includes(`/${name}/`))
      if (repo === undefined) throw new PluginError('failed', `${path} is no clone`)
      return { repo, defaultBranch: 'main' }
    }),
    profile: answering('profile', ({ repo }) => repoOf(repo).profile),
    overview: answering('overview', ({ repo }) => {
      const { prs, health } = repoOf(repo)
      return { prs: [...prs.values()].filter((p) => p.facts.state === 'open').map((p) => summaryOf(p.facts)), health, rate }
    }),
    facts: answering('facts', ({ repo, pr }) => factsOf(repo, pr)),
    merged: answering('merged', ({ repo, prs }) => prs.filter((pr) => repoOf(repo).prs.get(pr)?.facts.state === 'merged')),
    readFile: answering('readFile', ({ repo, file }) => ({ text: file === '.babysit.toml' ? repoOf(repo).file : null })),
    saveLog: answering('saveLog', ({ dest }) => {
      writeFileSync(dest, 'the log\n')
      return { bytes: 8 }
    }),
    act: answering('act', ({ repo, pr, action, actionId }) => {
      const [answer, ...rest] = answers
      answers = rest
      if (answer instanceof Error) throw answer
      return answer ?? act(repo, pr, action, actionId)
    }),
    workspace: answering('workspace', workspace),
  }

  return {
    forge,
    calls: (method?: keyof Forge) => calls.filter((c) => method === undefined || c.method === method),
    forgetCalls: () => { calls = [] },
    effects: () => effects,
    factsOf: (repo: string, pr: number) => prOf(repo, pr).facts,
    addRepo: (repo: string) => {
      const health = { branch: 'main', sha: newSha(), red: [], pending: false, completed: true }
      repos = new Map([...repos, [repo, { prs: new Map(), profile: aProfile({ viewer: VIEWER }), health, file: null, lasting: ['main'] }]])
    },
    addPr: (repo: string, over: Partial<PrFacts> = {}, rest: Partial<Omit<FakePr, 'facts'>> = {}) => {
      const facts = aPr({ headBranch: `branch-${over.number ?? 7}`, ...over })
      setRepo(repo, { prs: new Map([...repoOf(repo).prs, [facts.number, { facts, missing: null, rebase: 'ok', ...rest }]]) })
    },
    change,
    set: (repo: string, pr: number, over: Partial<Omit<FakePr, 'facts'>>) => setPr(repo, pr, over),
    moveHead: (repo: string, pr: number): string => {
      const headSha = newSha()
      change(repo, pr, { headSha, lastPushAt: clock.now() })
      return headSha
    },
    profile: (repo: string, over: Partial<RepoProfile>) => setRepo(repo, { profile: { ...repoOf(repo).profile, ...over } }),
    setLasting: (repo: string, lasting: readonly string[]) => setRepo(repo, { lasting }),
    // On the default branch, so its head moves.
    putFile: (repo: string, file: string | null) => setRepo(repo, { file, health: { branch: 'main', sha: newSha(), red: [], pending: false, completed: true } }),
    setHealth: (repo: string, health: Overview['health']) => setRepo(repo, { health }),
    setRate: (next: Overview['rate']) => { rate = next },
    setSkew: (ms: number) => { skew = ms },
    setDown: (down: boolean) => { isDown = down },
    setRefusesToLeave: (refuses: boolean) => { refusesToLeave = refuses },
    // What the next actions answer, instead of being done.
    answerNext: (...next: readonly (ActResult | Error)[]) => { answers = [...answers, ...next] },
    beforeCall: (f: (call: Call) => void | Promise<void>) => { before = f },
    afterEffect: (f: (effect: string) => void) => { after = f },
  }
}
export type FakeForge = ReturnType<typeof fakeForge>

export const aBotReview = aReview({ id: 'review-9', author: bot('lint[bot]'), vote: 'changes_requested' })

// The same forge as a running plugin.
export const asPlugin = (forge: Forge): PluginHandle => ({
  name: 'fake forge',
  state: 'up',
  hello: null,
  call: (method, params) => (forge[method as keyof Forge] as (p: unknown) => Promise<unknown>)(params),
  stop: async () => {},
})
