import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { expect, test } from 'vitest'

const REPO = resolve(import.meta.dirname, '..')
const SOURCE_FILE = /\.[cm]?[jt]sx?$/
// `import x from 'y'`, `export ... from 'y'` and `import 'y'`, also across lines.
const STATIC_IMPORT = /^[ \t]*(?:import|export)\b(?:[^'"`;=()]*?\bfrom)?\s*['"]([^'"]+)['"]/gm
// `import('y')` and `require('y')`. A computed argument is captured as written,
// also one that only starts with a literal, such as `'./' + name`.
const CALLED_IMPORT = /\b(?:import|require)\s*\(\s*(?:['"]([^'"]+)['"](?=\s*[),])|([^)]*))/g

type SourceFile = { readonly path: string; readonly text: string }

// Throws on a missing folder, so that a mistyped path cannot pass.
const sourceFiles = (root: string): readonly SourceFile[] =>
  readdirSync(resolve(REPO, root), { recursive: true, encoding: 'utf8' })
    .filter((name) => SOURCE_FILE.test(name))
    .sort()
    .map((name) => ({
      path: join(root, name),
      text: readFileSync(resolve(REPO, root, name), 'utf8'),
    }))

const imports = (text: string): readonly string[] => [
  ...Array.from(text.matchAll(STATIC_IMPORT), (m) => m[1] ?? ''),
  ...Array.from(text.matchAll(CALLED_IMPORT), (m) => m[1] ?? `computed ${m[2]}`),
]

const resolvesInside = (file: string, specifier: string, folder: string): boolean =>
  resolve(REPO, dirname(file), specifier).startsWith(resolve(REPO, folder) + sep)

const badImports = (root: string, allowed: readonly string[]): readonly string[] =>
  sourceFiles(root).flatMap(({ path, text }) =>
    imports(text)
      .filter((s) => !(s.startsWith('.') ? resolvesInside(path, s, root) : allowed.includes(s)))
      .map((s) => `${path}: ${s}`),
  )

const matches = (root: string, pattern: RegExp): readonly string[] =>
  sourceFiles(root).flatMap(({ path, text }) =>
    text.split('\n').flatMap((line, i) => (pattern.test(line) ? [`${path}:${i + 1}`] : [])),
  )

// Packages are free to use; files may only come from the plugin itself, protocol or shared.
const crossPluginImports = (root: string): readonly string[] =>
  sourceFiles(root).flatMap(({ path, text }) => {
    const plugin = relative(root, path).split(sep)[0] ?? ''
    const reachable = [join(root, plugin), 'src/protocol', 'src/shared']
    // A computed import is never resolved: its target is unknown.
    return imports(text)
      .filter(
        (s) =>
          s.startsWith('computed ') ||
          (s.startsWith('.') && !reachable.some((folder) => resolvesInside(path, s, folder))),
      )
      .map((s) => `${path}: ${s}`)
  })

// A date built from a value is pure; `new Date`, `new Date()` and `Date()` read the clock.
const IMPURE = new RegExp(
  [
    /Date\.now|new Date\b(?!\s*\(\s*[^\s)])|\bDate\(\s*\)|\bperformance\./,
    /Math\.random|\bcrypto\./,
    /node:|process\./,
    /\bfetch\(|\bset(?:Timeout|Interval|Immediate)\b/,
  ]
    .map((part) => part.source)
    .join('|'),
)

test('core imports only core, zod and smol-toml', () =>
  expect(badImports('src/core', ['zod', 'smol-toml'])).toEqual([]))
test('core never reads the clock, randomness, disk, network or processes', () =>
  expect(matches('src/core', IMPURE)).toEqual([]))
test('core names no product', () =>
  expect(matches('src/core', /github|claude|codex|dependabot|renovate/i)).toEqual([]))
// protocol re-exports the core types that plugins need
test('plugins import only themselves, protocol and shared', () =>
  expect(crossPluginImports('src/plugins')).toEqual([]))
test('the checker finds a planted violation', () =>
  expect(badImports('tests/fixtures/bad-core', ['zod', 'smol-toml'])).toHaveLength(1))
test('the checker sees every way of importing', () =>
  expect(badImports('tests/fixtures/sneaky-core', [])).toHaveLength(6))
test('the checker finds a planted word', () =>
  expect(matches('tests/fixtures/bad-core', /node:/)).toEqual(['tests/fixtures/bad-core/index.ts:2']))
test('the checker finds every planted impurity and spares a date built from a value', () =>
  expect(matches('tests/fixtures/impure-core', IMPURE)).toEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((line) => `tests/fixtures/impure-core/index.ts:${line}`),
  ))
test('the checker finds a plugin reaching outside itself', () =>
  expect(crossPluginImports('tests/fixtures/bad-plugins')).toEqual([
    'tests/fixtures/bad-plugins/one/index.ts: ../two/index.js',
    'tests/fixtures/bad-plugins/one/index.ts: ../../../../src/core/decide.js',
    'tests/fixtures/bad-plugins/one/index.ts: computed `../${name}/index.js`',
    "tests/fixtures/bad-plugins/one/index.ts: computed './sub/' + name",
  ]))
test('a folder that does not exist is an error, not a pass', () =>
  expect(() => badImports('src/no-such-folder', [])).toThrow('ENOENT'))
