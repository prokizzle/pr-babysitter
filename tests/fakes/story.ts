// The life of one PR, told in short steps: what people write and push, what the CI says, what the agents return. The
// program under it is the real one with a real clone. Only the forge and the agents are fake.
import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as really } from 'node:timers/promises'
import { vi } from 'vitest'
import type { Actor, PrFacts } from '../../src/core/facts.js'
import type { Answer as OwnersAnswer, JobKind, Question } from '../../src/core/history.js'
import type { AgentRun, Forge, ForgeAction } from '../../src/core/ports.js'
import { answer as answerCommand, questions as questionsCommand } from '../../src/daemon/answers.js'
import type { Engine } from '../../src/daemon/engine.js'
import { createJobs } from '../../src/daemon/jobs.js'
import { sandboxFolders } from '../../src/daemon/package-caches.js'
import type { Journal } from '../../src/journal/journal.js'
import { answered, fakeAgents, kindOf, type Answer } from './agent.js'
import { aWorld, APP, type World } from './engine.js'
import { aComment, aThread, MINUTE, read, writer } from './facts.js'
import { mustHave } from './must-have.js'
import { gitForge, type Ci, type Files } from './git-forge.js'
import { aTemporaryHome } from './worktree.js'

// They run git many times.
vi.setConfig({ testTimeout: 60_000 })

const GREEN: Ci = () => ({ test: 'passed' })

export const START: Files = {
  'src/a.ts': 'export const a = 1\n', 'src/a.test.ts': "test('a', () => expect(a).toBe(1))\n",
  'pnpm-lock.yaml': 'lock: 1\n', '.gitignore': 'node_modules/\n',
}

export interface StoryOptions {
  // Lines of config.toml.
  readonly settings?: string
  readonly main?: Files
  // What the PR changes.
  readonly files?: Files
  readonly pr?: Partial<PrFacts>
  readonly ci?: Ci
  readonly prs?: readonly number[]
}

interface Says {
  readonly id: string
  readonly inThread?: boolean
  // How an agent reads it. For the comments of people.
  readonly means?: 'hold' | 'change' | 'question' | 'none'
  readonly settles?: readonly string[]
  readonly waitsForPr?: number
  readonly pr?: number
}

type Items = Readonly<Record<string, readonly ['fixed' | 'no_change' | 'already_done', string]>>

export interface Edit {
  readonly files?: Files
  // By default one commit with all files.
  readonly message?: string
  readonly items?: Items
  readonly over?: object
}

const edit = (cwd: string, files: Files): void => {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) { rmSync(join(cwd, path)); continue }
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), text)
  }
}

// An agent that changes these files and says so.
export const changing = ({ files = {}, message = 'fix: repair it', items = {}, over = {} }: Edit) => async (run: AgentRun) => {
  edit(run.cwd, files)
  const paths = Object.keys(files)
  return answered({
    summary: 'It is done.', commits: paths.length === 0 ? [] : [{ message, paths }], tests: [], hardCall: null, needsRefactor: null, missingCredential: null,
    ...(run.schema !== undefined && kindOf(run.schema) === 'refactor' ? {} : {
      items: Object.entries(items).map(([commentId, [result, reply]]) => ({ commentId, result, reply })),
    }),
    ...over,
  })
}
// The same, but only after something else has happened.
export const after = (happened: Promise<void>, answer: ReturnType<typeof changing>): Answer =>
  async (run) => { await happened; return answer(run) }
export const diagnosing = (over: object = {}): Answer =>
  answered({ failure: 'expected 1', file: 'src/a.ts:1', cause: 'a typo', fix: 'write 1', flake: false, kind: 'code', gaps: [], needsRefactor: false, ...over })
export const deciding = (choice: string, over: object = {}): Answer =>
  answered({ choice, reason: 'it fits best', alternatives: [], confidence: 'high', cannotFix: false, proceed: null, ...over })
export const reviewing = (...where: readonly string[]): Answer => answered({ weakensChecks: where.length > 0, where, reason: 'as I read it' })

const inWords = (action: ForgeAction, sha: string): string | null => {
  switch (action.type) {
    case 'reply':
      return `reply to ${action.commentId}: ${action.text.replaceAll(sha.slice(0, 7), '<sha>')}`
    case 'resolve':
      return `resolve ${action.threadId}`
    case 'rerun_failed':
      return 'run the failed checks again'
    case 'note_scope':
      return `note: ${action.text}`
    default:
      return action.type
  }
}

export interface Life {
  readonly journal?: Journal
}

export const aStory = async (o: StoryOptions = {}) => {
  aTemporaryHome()
  const w: World = aWorld(`${o.settings ?? '[defaults]\nsandbox = false\n'}`)
  const { fake, time, journal } = w
  const clone = w.watched().path
  let ci: Ci = o.ci ?? GREEN
  const git = gitForge(fake, APP, clone, () => ci)
  const agents = fakeAgents()
  const prs = o.prs ?? [7]
  let happened: readonly string[] = []
  let meanings: ReadonlyMap<string, Says> = new Map()
  let engine: Engine | null = null
  let stopping: Promise<void> | null = null

  git.make({ ...START, ...o.main })
  for (const pr of prs) {
    fake.addPr(APP, { number: pr, headBranch: `branch-${pr}`, headSha: '0'.repeat(40), pushes: read([]), ...(pr === 7 ? o.pr : {}) })
    await git.branch(pr, [{ files: o.files ?? { [`src/of-${pr}.ts`]: 'one\n' }, message: `feat: change ${pr}` }], fake.factsOf(APP, pr).author)
  }
  const note = (pr: number, what: string) => { happened = [...happened, prs.length === 1 ? what : `#${pr} ${what}`] }

  // As the plugin: what is done already is not done again, and counts as done.
  const forge: Forge = {
    ...fake.forge,
    act: async (p) => {
      const before = fake.effects().length
      const words = inWords(p.action, fake.factsOf(APP, p.pr).headSha)
      let isTold = false
      // The program can be killed in the moment in which it happens.
      try {
        const result = await fake.forge.act(p)
        isTold = result.done
        return result
      } finally {
        if (fake.effects().length > before && words !== null) note(p.pr, words)
        if (isTold && p.action.type === 'rerun_failed') git.finishRerun(p.pr)
      }
    },
    workspace: async (p) => {
      const old = git.log(p.pr)
      const result = await git.workspace(p)
      if (p.op === 'push' && result.status === 'ok') {
        const added = git.log(p.pr).filter((m) => !old.includes(m))
        note(p.pr, `push ${added.length === 0 ? 'a rebase' : added.join(', ')}`)
        await afterPush()
      }
      return result
    },
  }
  let afterPush: () => void | Promise<void> = () => {}

  const readings: Answer = async ({ prompt }) =>
    answered({
      readings: [...meanings.values()].filter(({ id }) => prompt.includes(`"id":"${id}"`)).map(({ id, means = 'none', settles = [], waitsForPr = null, pr = 7 }) => {
        const { comments } = fake.factsOf(APP, pr)
        const c = comments.ok ? comments.value.find((m) => m.id === id) : undefined
        return { commentId: id, version: c?.version ?? '', kind: means, quote: c?.body ?? '', settles, waitsForPr, isOnlyCondition: true }
      }),
    })
  agents.usually('read_comments', readings)
  const start = async (over: Life & { readonly forge?: Forge } = {}) => {
    const j = over.journal ?? journal
    const folders = () => sandboxFolders(homedir(), w.config.current().owner.global.sandbox)
    const jobs = createJobs({
      forge: { saveLog: fake.forge.saveLog }, journal: j, clock: time.clock, log: () => {}, zone: 'UTC', global: () => w.config.current().owner.global,
      folders, start: (target) => agents.start(target),
    })
    engine = await w.start({ forge: over.forge ?? forge, journal: j, agents: { jobs, folders } })
    return engine
  }
  // A program that was killed cannot say it.
  const working = () => {
    try { return engine?.status().repos.reduce((sum, r) => sum + r.working, 0) ?? 0 } catch { return 0 }
  }
  // git is not part of the clock, so the clock waits until what runs has ended. Agents may still work.
  const looked = async () => {
    await time.pass(0)
    for (let n = 0; n < 2; n += 1) await engine?.checkNow()
  }
  const passesMeanwhile = async (minutes: number) => {
    await looked()
    for (let n = 0; n < minutes; n += 1) {
      await time.pass(MINUTE)
      await looked()
    }
  }
  const idle = async () => {
    await looked()
    while (working() > 0) {
      await really(5)
      await looked()
    }
  }
  const passes = async (minutes: number) => {
    await idle()
    for (let n = 0; n < minutes; n += 1) {
      await time.pass(MINUTE)
      await idle()
    }
  }
  const says = (by: Actor, body: string, s: Says) => {
    const pr = s.pr ?? 7
    const { comments, threads } = fake.factsOf(APP, pr)
    const threadId = s.inThread === true ? `thread-${s.id}` : null
    const comment = aComment({ id: s.id, author: by, body, threadId, at: time.clock.now() })
    meanings = new Map([...meanings, [s.id, s]])
    fake.change(APP, pr, {
      comments: read([...(comments.ok ? comments.value : []), comment]),
      ...(threadId === null ? {} : { threads: read([...(threads.ok ? threads.value : []), aThread({ id: threadId, comments: [s.id] })]) }),
    })
  }
  const history = (pr = 7) => journal.history(APP, pr)
  const question = (pr = 7): Question | undefined => history(pr).questions.find((q) => q.state === 'open')
  // As the owner's commands do it.
  const commands = () => {
    const deps = { engine: mustHave(engine, 'the engine'), config: w.config, journal, clock: time.clock, zone: 'UTC' }
    return { answer: answerCommand(deps), questions: questionsCommand(deps) }
  }
  return {
    commands, w, fake, git, agents, journal, history, says, start, forge, idle, passes, passesMeanwhile, working, question,
    engine: () => engine,
    stop: async () => { stopping = engine?.stop() ?? null; await stopping },
    ci: (next: Ci) => { ci = next },
    afterPush: (f: () => void | Promise<void>) => { afterPush = f },
    // What anybody can see on the forge, in the order in which it happened.
    happened: () => happened,
    // The jobs that agents did.
    jobs: () => agents.asked().map(({ run }) => kindOf(run.schema)) as readonly JobKind[],
    line: (pr = 7) => engine?.status().repos[0]?.prs.find((p) => p.pr === pr)?.line ?? '',
    answers: async (answer: Partial<OwnersAnswer>, pr = 7) => {
      const { choice = 'approve', text = null, mode = null } = answer
      await commands().answer({ id: mustHave(question(pr)?.id, 'the question'), choice, text, always: mode })
      await passes(1)
    },
    pushes: (by: string, files: Files, message = 'feat: more') => git.pushes(7, writer(by), files, message),
    events: (type: string, pr = 7) => journal.timeline(APP, pr).filter((e) => e.type === type),
  }
}
export type Story = Awaited<ReturnType<typeof aStory>>
