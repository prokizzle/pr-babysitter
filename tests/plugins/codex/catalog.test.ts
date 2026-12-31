import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createCatalog, readCatalog } from '../../../src/plugins/codex/catalog.js'
import type { Ended } from '../../../src/shared/agent-program.js'

const HOUR = 3_600_000
const ended = (stdout: string, over: Partial<Ended> = {}): Ended => ({ isLate: false, code: 0, stdout, stderr: '', answer: null, ...over })
const listing = (...slugs: readonly string[]) => JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: 'list', priority: 1 })) })

describe('what the program printed', () => {
  test('only models that it lists count', () => {
    const models = [{ slug: 'a', visibility: 'list' }, { slug: 'b', visibility: 'hide' }, { slug: 'c', visibility: 'none' }]
    expect(readCatalog(ended(JSON.stringify({ models, more: 1 })))).toEqual(['a'])
  })
  test.each([
    ['nothing', ended('')], ['no JSON', ended('Error: x')], ['another shape', ended('{"models":[{"name":"a"}]}')], ['a list', ended('[]')],
    ['a failure', ended(listing('a'), { code: 2 })], ['too late', ended(listing('a'), { isLate: true, code: null })],
    ['too much', ended(JSON.stringify({ models: [], more: 'x'.repeat(9 * 1024 * 1024) }))],
  ])('%s is no catalog', (_, said) => expect(readCatalog(said)).toBeNull())
})

describe('the answer', () => {
  let folder: string
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'bsc-catalog-')) })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))
  const { signal } = new AbortController()

  // Each `open` is a new process of the plugin. They share the file.
  const world = () => {
    let now = 1000 * HOUR
    let says: Ended | Error = ended(listing('a'))
    let asked = 0
    const file = join(folder, 'codex-models.json')
    const ask = async () => {
      asked += 1
      if (says instanceof Error) throw says
      return says
    }
    return {
      file, asked: () => asked,
      open: (login: string | null = 'me') => {
        const catalog = createCatalog({ ask, file, now: () => now })
        catalog.loginIs(login)
        return catalog
      },
      pass: (ms: number) => { now += ms },
      say: (next: Ended | Error) => { says = next },
    }
  }

  test('is kept for the next processes, for six hours', async () => {
    const w = world()
    expect(await w.open().offered(signal)).toEqual(['a'])
    w.say(ended(listing('b')))
    w.pass(6 * HOUR - 1)
    expect(await w.open().offered(signal)).toEqual(['a'])
    expect(w.asked()).toBe(1)
    w.pass(1)
    expect(await w.open().offered(signal)).toEqual(['b'])
    expect(readdirSync(folder)).toEqual(['codex-models.json'])
    expect(statSync(w.file).mode & 0o777).toBe(0o600)
  })
  test('is asked for again when the login changes, also in the same process', async () => {
    const w = world()
    const catalog = w.open()
    await catalog.offered(signal)
    w.say(ended(listing('b')))
    expect(await w.open('other').offered(signal)).toEqual(['b'])
    catalog.loginIs('third')
    await catalog.offered(signal)
    expect(w.asked()).toBe(3)
  })
  test('is asked for again after it was forgotten', async () => {
    const w = world()
    const catalog = w.open()
    await catalog.offered(signal)
    catalog.forget()
    expect(existsSync(w.file)).toBe(false)
    await catalog.offered(signal)
    expect(w.asked()).toBe(2)
    catalog.forget()
    expect(() => catalog.forget()).not.toThrow()
  })
  test('is neither taken from the file nor kept there while nobody knows the login', async () => {
    const w = world()
    await w.open().offered(signal)
    w.say(ended(listing('b')))
    const unknown = w.open(null)
    expect(await unknown.offered(signal)).toEqual(['b'])
    await unknown.offered(signal)
    expect(w.asked()).toBe(2)
    expect(await w.open().offered(signal)).toEqual(['a'])
  })
  test.each([['a bad answer', ended('x')], ['an error', new Error('codex was not found')]])('that is missing because of %s is empty, and only this process keeps that', async (_, bad) => {
    const w = world()
    w.say(bad)
    const catalog = w.open()
    expect([await catalog.offered(signal), await catalog.offered(signal)]).toEqual([[], []])
    expect(w.asked()).toBe(1)
    expect(existsSync(w.file)).toBe(false)
    w.say(ended(listing('a')))
    expect(await w.open().offered(signal)).toEqual(['a'])
  })
  test('of a cancelled call is an error, and is not kept', async () => {
    const w = world()
    const catalog = w.open()
    w.say(new Error('cancelled'))
    await expect(catalog.offered(AbortSignal.abort())).rejects.toThrow('cancelled')
    w.say(ended(listing('a')))
    expect(await catalog.offered(signal)).toEqual(['a'])
  })
  test.each(['', 'x', '{}', '{"at":"x","login":"me","offered":["z"],"refused":[]}', JSON.stringify({ at: 2000 * HOUR, login: 'me', offered: ['z'], refused: [] })])('in a file that is broken, or from the future, does not count: %s', async (text) => {
    const w = world()
    writeFileSync(w.file, text)
    expect(await w.open().offered(signal)).toEqual(['a'])
    expect(readFileSync(w.file, 'utf8')).toContain('"a"')
  })
  describe('after a refusal', () => {
    test('leaves the model out, here and in the next processes, which ask again', async () => {
      const w = world()
      w.say(ended(listing('a', 'b')))
      const catalog = w.open()
      await catalog.offered(signal)
      catalog.refuse('a')
      expect(await catalog.offered(signal)).toEqual(['b'])
      expect(w.asked()).toBe(1)
      w.say(ended(listing('a', 'c')))
      expect([await w.open().offered(signal), await w.open().offered(signal)]).toEqual([['c'], ['c']])
      expect(w.asked()).toBe(2)
    })
    test('keeps what other processes were refused', async () => {
      const w = world()
      w.say(ended(listing('a', 'b', 'c')))
      const [one, two] = [w.open(), w.open()]
      await one.offered(signal)
      await two.offered(signal)
      one.refuse('a')
      two.refuse('b')
      expect(await w.open().offered(signal)).toEqual(['c'])
    })
    test('remembers it when the next question has no answer', async () => {
      const w = world()
      const catalog = w.open()
      await catalog.offered(signal)
      catalog.refuse('a')
      w.say(ended('x'))
      expect(await w.open().offered(signal)).toEqual([])
      w.say(ended(listing('a', 'b')))
      expect(await w.open().offered(signal)).toEqual(['b'])
    })
    test('forgets it with the login, and six hours after the first answer', async () => {
      const w = world()
      const catalog = w.open()
      await catalog.offered(signal)
      w.pass(HOUR)
      catalog.refuse('a')
      expect(await w.open('other').offered(signal)).toEqual(['a'])
      const again = w.open()
      await again.offered(signal)
      again.refuse('a')
      w.pass(HOUR)
      expect(await w.open().offered(signal)).toEqual([])
      w.pass(5 * HOUR)
      expect(await w.open().offered(signal)).toEqual(['a'])
    })
    test('keeps it only in this process while nobody knows the login', async () => {
      const w = world()
      const catalog = w.open(null)
      await catalog.offered(signal)
      catalog.refuse('a')
      expect(await catalog.offered(signal)).toEqual([])
      expect(existsSync(w.file)).toBe(false)
    })
  })
  test('works too without a place for the file, and creates none', async () => {
    const missing = join(folder, 'missing')
    const catalog = createCatalog({ ask: async () => ended(listing('a')), file: join(missing, 'codex-models.json'), now: () => 0 })
    catalog.loginIs('me')
    expect(await catalog.offered(signal)).toEqual(['a'])
    expect(existsSync(missing)).toBe(false)
  })
})
