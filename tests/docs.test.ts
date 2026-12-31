// The documents that users read say what the program does: each setting with its default, and examples that work.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { runCommand } from '../src/cli/program.js'
import { parseRepoConfig } from '../src/core/repo-config.js'
import { parseOwnerConfig, resolveSettings } from '../src/core/settings.js'
import { ownerFile, rulesFile, SITUATIONS, STOP_ITEMS } from '../src/core/settings-schema.js'
import { BUILT_IN_AGENTS } from '../src/daemon/built-in.js'
import { CACHES_IN_HOME } from '../src/daemon/package-caches.js'
import { parseConfig } from '../src/daemon/config-files.js'
import { isEventName } from '../src/daemon/event-names.js'
import { nameFor } from '../src/daemon/notice-rules.js'
import { targetsOf } from '../src/daemon/notifiers.js'
import { worktreesFolder } from '../src/daemon/state.js'
import { buildClaudeArgs } from '../src/plugins/claude/command-line.js'
import { PRICES } from '../src/plugins/codex/models.js'
import { CLOSED_IN_HOME } from '../src/sandbox/credential-paths.js'
import { on } from './fakes/decide.js'
import { aComment, HEAD, NOW, read, writer } from './fakes/facts.js'
import { aMachine } from './fakes/machine.js'
import { mustHave } from './fakes/must-have.js'

const ROOT = join(import.meta.dirname, '..')
const DOCS = ['README.md', 'docs/settings.md', 'docs/plugins.md', 'docs/trial.md'] as const
const textOf = (file: string): string => readFileSync(join(ROOT, file), 'utf8')

// The settings of somebody who set nothing.
const parsed = parseOwnerConfig('', [])
if (!parsed.ok) throw new Error('an empty config is valid')
const { global } = parsed.value
const { settings } = resolveSettings(parsed.value, [], null, 'octo/app')
const modelOf = (tier: 'cheap' | 'mid' | 'strong'): string => {
  const args = buildClaudeArgs({
    cwd: '/w', prompt: '', schema: {}, tier, model: null, writable: false, sandbox: true, extraWritable: [], denyWrite: [], denyRead: [], limitUsd: 1, limitMs: 1,
  })
  return mustHave(args[args.indexOf('--model') + 1], 'the model')
}

const toml = (value: string | number | boolean): string => `\`${JSON.stringify(value)}\``
const NONE = 'none'
const REQUIRED = 'must be set'
const IN_CODEX = (words: string): string => `[${words}](#models-and-prices-of-codex)`

// What the table of each key has to say as its default. A new key of the schema has to get its place here.
const DEFAULTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  '[autonomy]': { on_hard_call: toml(settings.modes.semantic_conflict.mode), second_opinion_retries: toml(settings.secondOpinionRetries) },
  '[autonomy.situations]': Object.fromEntries(SITUATIONS.map((s) => [s, toml(settings.modes[s].mode)])),
  '[always_stop]': Object.fromEntries(STOP_ITEMS.map((s) => [s, toml(settings.alwaysStop[s])])),
  '[defaults]': {
    merge: toml(settings.merge), merge_when: toml(settings.mergeWhen), wait_for_reviewers: toml(settings.waitForReviewers), hold_labels: `\`[${settings.holdLabels.map((l) => JSON.stringify(l)).join(', ')}]\``,
    dependency_updates: toml(settings.dependencyUpdates), check_command: settings.checkCommand ?? NONE, daily_limit_usd: toml(settings.dailyLimitUsd),
    job_limit_usd: toml(settings.jobLimitUsd), settle_minutes: toml(settings.settleMinutes),
    bot_review_wait_minutes: toml(settings.botReviewWaitMinutes), sandbox: toml(settings.sandbox),
  },
  '[jobs]': { total: toml(global.jobsTotal), per_repo: toml(global.jobsPerRepo) },
  '[summary]': { at: toml(global.summaryAt) },
  '[worktrees]': { dir: toml('~/worktrees') },
  '[sandbox]': { caches: NONE, closed: NONE },
  '[[agent]]': {
    name: REQUIRED,
    use: `${toml(BUILT_IN_AGENTS['claude'] ?? '')} for claude, ${toml(BUILT_IN_AGENTS['codex'] ?? '')} for codex, ${REQUIRED} for a plugin`,
    ...Object.fromEntries((['cheap', 'mid', 'strong'] as const).map((t) => [`models.${t}`, `${toml(modelOf(t))} for claude, ${IN_CODEX('by login')} for codex, ${NONE} for others`])),
    ...Object.fromEntries(['prices.cheap', 'prices.mid', 'prices.strong'].map((key) => [key, `${IN_CODEX('known for some models')} for codex, ${NONE} for others`])),
  },
  '[[notify]]': {
    plugin: `${REQUIRED}; without any \`[[notify]]\`, ${targetsOf(global).map((t) => toml(t.plugin)).join()}`,
    command: NONE,
    events: ['question.asked', 'limit.reached', 'program.problem', 'summary.ready'].map(toml).join(', '),
  },
  '[[plugin]]': { name: REQUIRED, command: REQUIRED },
  '[[rule]]': { id: REQUIRED, repo: REQUIRED, situation: REQUIRED, mode: REQUIRED, guidance: NONE, date: REQUIRED, question: REQUIRED },
}

interface Shape {
  readonly properties?: Readonly<Record<string, Shape>>
  readonly propertyNames?: { readonly enum?: readonly string[] }
  readonly additionalProperties?: Shape | boolean
  readonly items?: Shape
}
// Such as `autonomy.situations.semantic_conflict`. A list has the keys of its items.
const keysIn = (shape: Shape): readonly string[] => {
  if (shape.items !== undefined) return keysIn(shape.items)
  const named = shape.properties ?? Object.fromEntries((shape.propertyNames?.enum ?? []).map((n) => [n, {}]))
  const keys = Object.entries(named).flatMap(([name, inner]) => {
    const deeper = keysIn(inner)
    return deeper.length === 0 ? [name] : deeper.map((d) => `${name}.${d}`)
  })
  return keys
}
const schemaKeys = [...keysIn(z.toJSONSchema(ownerFile, { io: 'input' }) as Shape), ...keysIn(z.toJSONSchema(rulesFile, { io: 'input' }) as Shape)]
// `[defaults]` takes the keys of the other tables too.
const placeOf = (key: string): readonly [string, string] => {
  const [table = '', ...rest] = key.replace(/^defaults\.always_stop\b/, 'always_stop').replace(/^defaults\.(?=on_hard|second|situations)/, 'autonomy.').split('.')
  if (rest[0] === 'situations') return ['[autonomy.situations]', rest.slice(1).join('.')]
  const name = rest.join('.').replace(/\.(?:in|out)$/, '')
  return [['agent', 'notify', 'plugin', 'rule'].includes(table) ? `[[${table}]]` : `[${table}]`, name]
}

// The first cell is the key, and the third one its default.
const rowsUnder = (table: string): ReadonlyMap<string, string> => {
  const sections = textOf('docs/settings.md').split(/^#{2,3} /m)
  const section = sections.find((s) => s.split('\n', 1).join('').includes(`\`${table}\``)) ?? ''
  const rows = section.split('\n').filter((l) => l.startsWith('| `')).map((l) => l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()))
  return new Map(rows.map(([key = '', , value = '']) => [key.replaceAll('`', ''), value]))
}

describe('the settings', () => {
  test.each(schemaKeys.filter((k) => k !== 'repo'))('%s is documented with its default', (key) => {
    const [table, name] = placeOf(key)
    const expected = DEFAULTS[table]?.[name]
    expect(expected, `this test knows no default of ${key}`).toBeDefined()
    expect(rowsUnder(table).get(name)).toBe(expected)
  })
  test('that are documented all exist', () => {
    for (const [table, keys] of Object.entries(DEFAULTS))
      expect([...rowsUnder(table).keys()].toSorted(), table).toEqual(Object.keys(keys).toSorted())
    expect(Object.keys(DEFAULTS).toSorted()).toEqual([...new Set(schemaKeys.filter((k) => k !== 'repo').map((k) => placeOf(k)[0]))].toSorted())
  })
  test('the folder for worktrees is the one that is used', () => {
    expect(worktreesFolder(null, 'octo/app')).toBe(worktreesFolder('~/worktrees', 'octo/app'))
  })
  test('the folders that are always open or closed in the sandbox are listed', () => {
    const [, section = ''] = /^### `\[sandbox\]`$([\s\S]*?)(?=^## )/m.exec(textOf('docs/settings.md')) ?? []
    const [caches = '', closed = ''] = section.split('**Always closed**')
    const listed = (text: string) => [...text.matchAll(/`~\/([^`]+)`/g)].map(([, path = '']) => path)
    expect(listed(closed)).toEqual(CLOSED_IN_HOME)
    expect(listed(caches).filter((p) => CACHES_IN_HOME.some((c) => c === p))).toEqual(CACHES_IN_HOME)
  })
  test('each event that is named exists, and the ones by default are those', () => {
    const [, list = ''] = /^## The events$([\s\S]*?)(?=^## )/m.exec(textOf('docs/settings.md')) ?? []
    const events = [...list.matchAll(/^\| `([a-z_.]+)` /gm)].map(([, name = '']) => name)
    expect(events.length).toBeGreaterThan(15)
    expect(events.filter((e) => !isEventName(e))).toEqual([])
    const byDefault = events.filter((e) => nameFor(e, null) === e)
    expect(byDefault.map(toml).toSorted().join(', ')).toBe((DEFAULTS['[[notify]]']?.['events'] ?? '').split(', ').toSorted().join(', '))
  })
})

const blocksOf = (file: string, language: string): readonly string[] =>
  [...textOf(file).matchAll(new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\`$`, 'gm'))].map(([, block = '']) => block)

const REPOS = '[[repo]]\nrepo = "octo/app"\npath = "/src/app"\n[[repo]]\nrepo = "octo/site"\npath = "/src/site"\n'
// Each example names its file in the first line, and is read as that file.
const readAs = (block: string) => {
  const file = /^# (\S+)\n/.exec(block)?.[1]
  switch (file) {
    case '~/.config/babysit/config.toml': return parseConfig({ config: block, repos: REPOS, rules: '' })
    case '~/.config/babysit/rules.toml': return parseConfig({ config: '', repos: REPOS, rules: block })
    case '~/.config/babysit/repos.toml': return parseConfig({ config: '', repos: block, rules: '' })
    case '.babysit.toml': return parseRepoConfig(block)
    default: throw new Error(`an example names no file that is known: ${block}`)
  }
}

describe('the examples', () => {
  const blocks = DOCS.flatMap((file) => blocksOf(file, 'toml').map((block) => [file, block] as const))
  test('are there', () => expect(blocks.length).toBeGreaterThan(5))
  test.each(blocks)('in %s are valid: %s', (_, block) => {
    const read = readAs(block)
    expect(read.ok ? [] : read.errors).toEqual([])
    if (read.ok && read.value !== null && 'owner' in read.value) expect(read.value.owner.unwatched).toEqual([])
  })
  test('in JSON are valid, line by line', () => {
    const lines = DOCS.flatMap((file) => blocksOf(file, 'json')).flatMap((b) => b.trim().split('\n'))
    expect(lines.length).toBeGreaterThan(5)
    for (const line of lines) expect(() => JSON.parse(line) as unknown, line).not.toThrow()
  })
})

test.each(DOCS)('the commands in %s exist, with their options', async (file) => {
  const inText = [...textOf(file).matchAll(/`babysit ([a-z][^`\n]*)`/g)].map(([, words = '']) => words)
  const inBlocks = blocksOf(file, 'sh').flatMap((b) => [...b.matchAll(/^babysit (.*)$/gm)].map(([, words = '']) => words))
  const code = [...inText, ...inBlocks]
  for (const words of new Set(code)) {
    const [name = ''] = words.split(' ')
    let out = ''
    const io = { home: '/nowhere', cwd: '/', now: () => 0, out: (t: string) => { out += t }, err: (t: string) => { out += t }, prompt: null, machine: aMachine() }
    expect(await runCommand([name, '--help'], io), `babysit ${words}`).toBe(0)
    expect(out, `babysit ${words}`).toContain(`Usage: babysit ${name}`)
    for (const [option] of words.matchAll(/--[a-z-]+/g)) expect(out, `babysit ${words}`).toContain(option)
  }
})

test.each(DOCS)('the links in %s lead somewhere', (file) => {
  for (const [, target = ''] of textOf(file).matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
    const [path = '', anchor] = target.split('#')
    const full = path === '' ? join(ROOT, file) : join(ROOT, dirname(file), path)
    expect(existsSync(full), target).toBe(true)
    if (anchor === undefined) continue
    const anchors = [...readFileSync(full, 'utf8').matchAll(/^#+ (.+)$/gm)].map(([, h = '']) => h.toLowerCase().replace(/[^\w\- ]/g, '').replaceAll(' ', '-'))
    expect(anchors, target).toContain(anchor)
  }
})

describe('the promise not to merge while something is open', () => {
  const [, promise = ''] = /^- \*\*Merge while something is open\.\*\*([\s\S]*?)(?=^- )/m.exec(textOf('README.md')) ?? []
  const unread = { comments: read([aComment()]) }
  const autoMerge = { at: NOW - 1, by: writer('owner') }
  // Each of these leaves the merge to GitHub, although a comment is not read yet.
  test.each([
    ['`merge_when = "anytime"`', {
      settings: { mergeWhen: 'anytime' }, facts: { ...unread, armed: true, autoMerge }, history: { ourArmings: new Set([autoMerge.at]) },
    }],
    ['merge queue', { facts: { ...unread, armed: true, autoMerge: null }, history: { queuedHead: HEAD } }],
  ] as const)('names the exception: %s', (exception, situation) => {
    expect(on(situation).action).not.toMatchObject({ action: { type: 'disarm' } })
    expect(promise.replace(/\s+/g, ' ')).toContain(exception)
  })
  test('links to the setting', () => expect(promise).toContain('](docs/settings.md#defaults)'))
})

test('the models of Codex are in the settings with their prices, in the order of the program', () => {
  const rows = [...textOf('docs/settings.md').matchAll(/^\| `(gpt-[^`]+)` \| ([\d.]+) \| ([\d.]+) \|$/gm)]
  expect(rows.map(([, model, input, out]) => [model, { in: Number(input), out: Number(out) }])).toEqual(Object.entries(PRICES))
})
