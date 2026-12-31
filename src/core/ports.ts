// What the program needs from the outside: a forge, agents and notifiers. Plugins provide them.
// Times are epoch milliseconds.
import type { PrFacts, PrSummary, RepoProfile } from './facts.js'

export type Nothing = Readonly<Record<string, never>>

export interface CheckReport {
  readonly ok: boolean
  readonly problems: readonly { readonly what: string; readonly fix: string }[]
}

export interface Checkable {
  // Whether the logins and tools that it needs are there.
  check(p: Nothing): Promise<CheckReport>
}

export interface Clone {
  readonly repo: string
  readonly path: string
}

export interface PrRef extends Clone {
  readonly pr: number
}

export interface Overview {
  readonly prs: readonly PrSummary[]
  // Of the default branch. null: not known.
  readonly health: {
    readonly branch: string
    readonly sha: string
    readonly red: readonly { readonly workflow: string; readonly url: string }[]
    // Of the latest run of each workflow on this commit: whether one still runs, and whether one is done.
    readonly pending: boolean
    readonly completed: boolean
  } | null
  readonly rate: { readonly remaining: number; readonly limit: number; readonly resetsAt: number }
}

export type ForgeAction =
  | { readonly type: 'reply'; readonly commentId: string; readonly text: string; readonly resolve: boolean }
  | { readonly type: 'resolve'; readonly threadId: string }
  | { readonly type: 'dismiss_bot_review'; readonly reviewId: string; readonly sha: string }
  | { readonly type: 'rerun_failed'; readonly runId: string; readonly attempt: number }
  | {
      readonly type: 'merge'
      readonly how: 'now' | 'admin' | 'when_allowed'
      readonly method: 'squash' | 'rebase' | 'merge'
      readonly sha: string
    }
  | { readonly type: 'disarm' }
  | { readonly type: 'close'; readonly text: string }
  | { readonly type: 'note_scope'; readonly text: string }

export interface ActResult {
  readonly done: boolean
  readonly detail: string
  // The forge's own time. Also set if the action is not done but may have left auto-merge on.
  readonly armedAt: number | null
}

export interface WorkspaceRequest extends PrRef {
  // Where worktrees go.
  readonly folder: string
  readonly op: 'start' | 'rebase' | 'push' | 'leave' | 'discard'
  readonly expectSha: string
}

export interface WorkspaceResult {
  readonly status: 'ok' | 'not_rebased' | 'conflicts' | 'stopped'
  readonly path: string | null
  readonly headSha: string | null
  readonly detail: string
}

export interface Forge extends Checkable {
  identify(p: { readonly path: string }): Promise<{ readonly repo: string; readonly defaultBranch: string }>
  profile(p: Clone): Promise<RepoProfile>
  overview(p: Clone): Promise<Overview>
  facts(p: PrRef): Promise<PrFacts>
  // Which of these have merged.
  merged(p: Clone & { readonly prs: readonly number[] }): Promise<readonly number[]>
  // From the default branch only. null: there is no such file.
  readFile(p: Clone & { readonly file: string }): Promise<{ readonly text: string | null }>
  saveLog(p: Clone & { readonly runId: string; readonly dest: string }): Promise<{ readonly bytes: number }>
  act(p: PrRef & { readonly actionId: string; readonly action: ForgeAction }): Promise<ActResult>
  workspace(p: WorkspaceRequest): Promise<WorkspaceResult>
}

export interface AgentRun {
  readonly cwd: string
  readonly prompt: string
  // The JSON schema of the output.
  readonly schema: object
  readonly tier: 'cheap' | 'mid' | 'strong'
  // null: the agent's own default for the tier.
  readonly model: string | null
  readonly writable: boolean
  readonly sandbox: boolean
  readonly extraWritable: readonly string[]
  readonly denyRead: readonly string[]
  // Folders that nothing of the job may change, also if a folder above is open.
  readonly denyWrite: readonly string[]
  readonly limitUsd: number
  readonly limitMs: number
}

// US dollars for a million tokens.
export interface Price {
  readonly in: number
  readonly out: number
}

interface AgentCost {
  readonly usd: number | null
  readonly tokens: { readonly in: number; readonly out: number } | null
  // Of the model that ran, for an agent that reports no dollars. Without it, the plugin knows none.
  readonly price?: Price | null | undefined
}

export type AgentResult =
  | (AgentCost & { readonly ok: true; readonly output: unknown })
  | (AgentCost & {
      readonly ok: false
      // unavailable: its service takes no work now, such as at a usage limit. It says nothing about the job.
      readonly why: 'budget' | 'time' | 'login' | 'unavailable' | 'crash' | 'bad_output'
      readonly detail: string
    })

// What a plugin knows of the models of its agent.
export interface AgentModels {
  // The model that a tier gets if the owner names none. A tier that is not here gets one that the plugin cannot name.
  readonly defaults: Readonly<Partial<Record<AgentRun['tier'], { readonly model: string; readonly isSmall: boolean }>>>
  // By the name of the model.
  readonly prices: Readonly<Record<string, Price>>
}

export interface AgentReport extends CheckReport {
  readonly models?: AgentModels | undefined
}

export interface Agent extends Checkable {
  check(p: Nothing): Promise<AgentReport>
  run(p: AgentRun, signal?: AbortSignal): Promise<AgentResult>
}

export interface Notice {
  readonly event: string
  readonly title: string
  readonly body: string
  readonly data: unknown
}

export interface Notifier extends Checkable {
  notify(p: Notice): Promise<Nothing>
}
