// Builders for the facts of one PR. The default PR is settled, green and has nothing open.
import type {
  Actor,
  Comment,
  PrFacts,
  Read,
  Reading,
  RepoProfile,
  Review,
  Thread,
} from '../../src/core/facts.js'
import type { GateInput } from '../../src/core/merge-gate.js'
import type { Known } from '../../src/core/people.js'
import { parseOwnerConfig, resolveSettings } from '../../src/core/settings.js'
import type { RepoSettings } from '../../src/core/settings-schema.js'

export const MINUTE = 60_000
export const NOW = Date.UTC(2026, 11, 30, 12)
export const HEAD = 'a'.repeat(40)
export const OLD_HEAD = 'b'.repeat(40)
const OPENED = NOW - 24 * 60 * MINUTE

export const read = <T>(value: T): Read<T> => ({ ok: true, value })
export const unreadable = (reason = 'timed out'): Read<never> => ({ ok: false, reason })

export const writer = (login: string): Actor => ({ login, kind: 'person', canWrite: true })
export const stranger = (login: string): Actor => ({ login, kind: 'person', canWrite: false })
export const bot = (login: string): Actor => ({ login, kind: 'bot', canWrite: false })

export const aComment = (over: Partial<Comment> = {}): Comment => ({
  id: 'issue-1',
  author: writer('rita'),
  body: 'text',
  at: NOW - 60 * MINUTE,
  version: 'v1',
  threadId: null,
  markerId: null,
  ...over,
})

export const aReading = (over: Partial<Reading> = {}): Reading => ({
  commentId: 'issue-1',
  version: 'v1',
  kind: 'none',
  quote: 'text',
  settles: [],
  waitsForPr: null,
  ...over,
})

export const aReview = (over: Partial<Review> = {}): Review => ({
  id: 'review-1',
  author: writer('rita'),
  vote: 'approved',
  sha: HEAD,
  at: NOW - 60 * MINUTE,
  ...over,
})

export const aThread = (over: Partial<Thread> = {}): Thread => ({
  id: 'thread-1',
  resolved: false,
  path: 'src/app.ts',
  line: 1,
  comments: ['inline-1'],
  ...over,
})

export const aKnown = (over: Partial<Known> = {}): Known => ({
  readings: [],
  ours: new Set(),
  handled: new Map(),
  settledByProgram: new Map(),
  resolvedOnce: new Set(),
  mergedPrs: new Set(),
  ourArmings: new Set(),
  armingUnfinished: false,
  ourPushes: new Set(),
  ...over,
})

export const aPr = (over: Partial<PrFacts> = {}): PrFacts => ({
  number: 7,
  title: 'feat: add a button',
  url: 'https://forge.example/a/app/pull/7',
  headSha: HEAD,
  headBranch: 'button',
  baseBranch: 'main',
  draft: false,
  fromFork: false,
  mergeable: 'yes',
  reviewDecision: 'none',
  armed: false,
  failed: 0,
  pending: 0,
  total: 1,
  labels: read([]),
  updatedAt: new Date(OPENED).toISOString(),
  state: 'open',
  author: writer('olga'),
  body: '',
  baseSha: 'c'.repeat(40),
  basePr: null,
  behindBase: false,
  mustBeCurrent: false,
  canPush: true,
  patchId: 'patch-1',
  lastPushAt: OPENED,
  readySince: OPENED,
  autoMerge: null,
  pushes: read([{ by: writer('olga'), sha: HEAD }]),
  checks: read([{ name: 'test', state: 'passed', runId: '1', attempt: 1, link: null }]),
  reviews: read([]),
  threads: read([]),
  comments: read([]),
  requested: read([]),
  files: read([{ path: 'src/app.ts', status: 'modified', patch: '@@ -1 +1 @@\n-a\n+b' }]),
  supersededBy: null,
  dependencyUpdate: read(null),
  ...over,
})

export const aProfile = (over: Partial<RepoProfile> = {}): RepoProfile => ({
  viewer: 'owner',
  methods: ['squash'],
  reviewBots: [],
  runsChecksOnPrs: true,
  recentPrsHadChecks: true,
  mergeQueue: false,
  ...over,
})

// The built-in defaults, as an empty config gives them.
export const someSettings = (over: Partial<RepoSettings> = {}): RepoSettings => {
  const config = parseOwnerConfig('', [])
  if (!config.ok) throw new Error(config.errors.join('\n'))
  return { ...resolveSettings(config.value, [], null, 'a/app').settings, ...over }
}

export const aGateInput = (over: Partial<GateInput> = {}): GateInput => ({
  facts: aPr(),
  settings: someSettings(),
  profile: aProfile(),
  known: aKnown(),
  headSeenAt: OPENED,
  irreversible: false,
  allowedIrreversible: false,
  allowedMajorUpdate: false,
  now: NOW,
  ...over,
})
