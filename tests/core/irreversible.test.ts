import { describe, expect, test } from 'vitest'
import type { ChangedFile } from '../../src/core/facts.js'
import { findIrreversible, touchesRiskyPlace } from '../../src/core/irreversible.js'

const file = (path: string, patch: string | null): ChangedFile => ({ path, status: 'modified', patch })
const added = (...lines: readonly string[]) =>
  ['@@ -0,0 +1 @@', ...lines.map((l) => `+${l}`)].join('\n')
const found = (path: string, ...lines: readonly string[]) =>
  findIrreversible([file(path, added(...lines))]).map((f) => f.line)
const SQL = 'db/change.sql'

describe('added lines that destroy data', () => {
  test.each([
    'DROP TABLE users;',
    'ALTER TABLE users DROP COLUMN email;',
    'drop schema old cascade;',
    'Drop  Database app;',
    'TRUNCATE users;',
    'DELETE FROM users;',
    'delete from "users"',
    'ALTER TABLE users ALTER COLUMN age TYPE int;',
    'alter table users alter age set data type int;',
  ])('SQL: %s', (line) => expect(found(SQL, line)).toEqual([line]))

  test.each([
    'drop_table :users',
    'remove_column :users, :email',
    'op.drop_column("users", "email")',
    'await knex.schema.dropTable("users")',
    'table.dropColumn("email")',
    'removeColumn("users", "email")',
    'DROPTABLE("users")',
    'await queryRunner.query("DROP TABLE users")',
  ])('a migration: %s', (line) => expect(found('db/migrate/1_change.rb', line)).toEqual([line]))

  test('names the file and each line, in order and once', () => {
    const patch = added('TRUNCATE a;', 'SELECT 1;', '  DROP TABLE a; DROP TABLE b;')
    expect(findIrreversible([file(SQL, patch), file('src/app.ts', added('DROP TABLE a;'))])).toEqual([
      { path: SQL, line: 'TRUNCATE a;' },
      { path: SQL, line: 'DROP TABLE a; DROP TABLE b;' },
    ])
  })
  test('sees a statement that is split over lines', () => {
    expect(found(SQL, 'DROP', '  TABLE users;')).toEqual(['DROP'])
    expect(found(SQL, 'ALTER TABLE users', '  ALTER COLUMN age', '  TYPE int;')).toEqual(['ALTER TABLE users'])
  })
})

describe('DELETE FROM', () => {
  test.each<[string, readonly string[]]>([
    ['on one line', ['DELETE FROM users WHERE id = 1;']],
    ['on the next line', ['DELETE FROM users', 'where id = 1;']],
    ['with a subquery', ['DELETE FROM users WHERE id IN (SELECT id FROM old);']],
  ])('is fine with its WHERE %s', (_, lines) => expect(found(SQL, ...lines)).toEqual([]))
  test.each<[string, readonly string[]]>([
    ['the next statement', ['DELETE FROM users;', 'SELECT 1 WHERE true;']],
    ['the next statement, without a semicolon', ['DELETE FROM users', 'UPDATE a SET b = 1 WHERE c = 2']],
    ['another call', ['op.execute("DELETE FROM users")', 'op.execute("x WHERE y")']],
    ['a line comment', ['DELETE FROM users -- WHERE id = 1']],
    ['a block comment', ['DELETE FROM users /* no', 'WHERE */ ;']],
  ])('does not borrow the WHERE of %s', (_, lines) => expect(found(SQL, ...lines)).toEqual([lines[0]]))
  test('does not borrow the WHERE of another part of the diff', () => {
    const patch = '@@ -1 +1 @@\n+DELETE FROM users\n context;\n@@ -9 +9 @@\n+WHERE id = 1'
    expect(findIrreversible([file(SQL, patch)])).toHaveLength(1)
  })
})

test('safe lines, removed lines and context are not reported', () => {
  expect(found(SQL, 'CREATE TABLE users (id int);', 'ALTER TABLE users ADD COLUMN age int;')).toEqual([])
  expect(findIrreversible([file(SQL, '@@ -1,2 +1 @@\n-DROP TABLE users;\n TRUNCATE users;\n+SELECT 1;')])).toEqual([])
})

const RISKY = [
  'migrations/001_init.py',
  'app/migration/One.kt',
  'db/migrate/1_add.rb',
  'db_migrations/1.js',
  'src/20260101.migration.ts',
  'src/AddUsersMigration.cs',
  'alembic/versions/1_add.py',
  'any/place.sql',
  'prisma/schema.prisma',
  'db/schema.rb',
  'infra/main.tf',
  'infra/main.tf.json',
]
const HARMLESS = [
  'src/app.ts',
  'src/immigration.ts',
  'src/core/settings-schema.ts',
  'migrations/README.md',
  'docs/migrations/notes.txt',
  'docs/drop.sql.md',
]

describe('risky places', () => {
  test.each(RISKY)('%s', (path) => expect(touchesRiskyPlace([file('src/app.ts', ''), file(path, '')])).toBe(true))
  test.each(HARMLESS)('not %s', (path) => expect(touchesRiskyPlace([file(path, '')])).toBe(false))
  test('no files', () => expect(touchesRiskyPlace([])).toBe(false))
})

describe('a missing patch', () => {
  test.each(RISKY)('counts as irreversible in %s', (path) =>
    expect(findIrreversible([file(path, null)])).toEqual([{ path, line: 'the diff is not available' }]))
  test.each(HARMLESS)('does not in %s', (path) => expect(findIrreversible([file(path, null)])).toEqual([]))
})
test.each(HARMLESS)('patterns do not count in %s', (path) => expect(found(path, 'DROP TABLE users;')).toEqual([]))
