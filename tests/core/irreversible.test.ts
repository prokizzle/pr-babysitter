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

describe('comments inside a statement', () => {
  test.each<[string, readonly string[]]>([
    ['a block comment', ['DROP /* x */ TABLE users;']],
    ['a block comment in a DELETE', ['DELETE /* x */ FROM users;']],
    ['a line comment', ['DROP', '-- old', 'TABLE users;']],
    ['a hash comment', ['DROP # old', 'TABLE users;']],
    ['a comment over lines', ['DROP /* a;', 'b */ TABLE users;']],
  ])('%s does not hide it', (_, lines) => expect(found(SQL, ...lines)).toEqual([lines[0]]))
  test('line numbers stay right after a comment over lines', () => {
    expect(found(SQL, '/* one', 'two', '*/', 'SELECT 1;', 'DROP /* a', 'b */ TABLE users;', 'SELECT 2;')).toEqual([
      'DROP /* a',
    ])
  })
  test.each(["SELECT '--'; DROP TABLE users;", "SELECT '/*'; TRUNCATE users;", "SELECT '--'; DELETE FROM users;"])(
    'a comment sign in a text hides nothing: %s',
    (line) => expect(found(SQL, line)).toEqual([line]),
  )
  test('a comment does not reach into another part of the diff', () => {
    const patch = '@@ -1 +1 @@\n+DELETE FROM users /*\n context\n@@ -9 +9 @@\n+*/ WHERE id = 1'
    expect(findIrreversible([file(SQL, patch)])).toHaveLength(1)
  })
})

// For 16 times the lines, linear code takes about 16 times as long and quadratic code about 256 times. Only the time
// that this thread was really at work counts, not the time that it waited for a busy machine. What is left of the noise
// can only make a round slower, so one good round is enough. Slow code has none.
describe('the time grows with the number of lines, not with its square', () => {
  const FEW = 1000
  const TIMES = 16
  const LIMIT = TIMES * 4
  const ROUNDS = 8
  const linesOf = (line: string, count: number) => added(...Array.from({ length: count }, () => line))
  const work = (run: () => unknown): number => {
    const before = process.threadCpuUsage()
    run()
    const { user, system } = process.threadCpuUsage(before)
    return user + system
  }
  const isLinear = (run: (patch: string) => unknown, line: string): boolean => {
    const [few, many] = [linesOf(line, FEW), linesOf(line, FEW * TIMES)]
    return Array.from({ length: ROUNDS }).some(() => {
      const most = LIMIT * Math.min(...Array.from({ length: 5 }, () => work(() => run(few))))
      return work(() => run(many)) < most
    })
  }
  test.each(['TRUNCATE a;', 'DELETE FROM a;', '/*', 'ALTER TABLE a ADD b int'])('%s', (line) =>
    expect(isLinear((patch) => findIrreversible([file(SQL, patch)]), line)).toBe(true))
  test('and a slow regular expression would be noticed', () =>
    expect(isLinear((patch) => patch.match(/\/\*[\s\S]*?\*\//g), '/*')).toBe(false))
  test.each([
    ['TRUNCATE a;', 8000],
    ['DELETE FROM a;', 8000],
    ['/*', 0],
    ['ALTER TABLE a ADD b int', 0],
  ])('8,000 lines of %s are all read', (line, count) =>
    expect(found(SQL, ...Array.from({ length: 8000 }, () => line))).toHaveLength(count))
})

describe('DELETE FROM', () => {
  test.each<[string, readonly string[]]>([
    ['on one line', ['DELETE FROM users WHERE id = 1;']],
    ['on the next line', ['DELETE FROM users', 'where id = 1;']],
    ['with a subquery', ['DELETE FROM users WHERE id IN (SELECT id FROM old);']],
    ['after a quoted name', ['DELETE FROM "app"."users" WHERE id = 1;']],
    ['after an escaped name', ['execute("DELETE FROM \\"users\\" WHERE id = 1")']],
    ['after a name in backticks', ['DELETE FROM ONLY `users` WHERE id = 1;']],
    ['after a name that is filled in', ['execute "DELETE FROM #{table} WHERE id = 1"']],
    ['inside a comment', ['-- DELETE FROM users WHERE id = 1']],
  ])('is fine with its WHERE %s', (_, lines) => expect(found(SQL, ...lines)).toEqual([]))
  test.each<[string, readonly string[]]>([
    ['the next statement', ['DELETE FROM users;', 'SELECT 1 WHERE true;']],
    ['the next statement, without a semicolon', ['DELETE FROM users', 'UPDATE a SET b = 1 WHERE c = 2']],
    ['another call', ['op.execute("DELETE FROM users")', 'op.execute("x WHERE y")']],
    ['later code', ['execute "DELETE FROM users"', 'x.where(id: 1)']],
    ['later code in the words of SQL', ["execute 'DELETE FROM users'", 'x "a WHERE b"']],
    ['later code after a template', ['sql`DELETE FROM users`', 'where (x)']],
    ['a method after a text block', ['DELETE FROM users', 'SQL', 'x.where(id: 1)']],
    ['an option after a text block', ['DELETE FROM users', 'SQL', 'x({ where: 1 })']],
    ['a call after a name that is added', ['execute "DELETE FROM " + t', 'x "WHERE b"']],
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

const inFile = (path: string, text: string) =>
  findIrreversible([file(path, added(...text.split('\n')))]).map((f) => f.line)
const RUBY = `class A
  def up
    drop_table :a
  end

  def down
    drop_table :b

    execute <<~SQL
      DROP TABLE c;
    SQL
  end
  drop_table :d
end`
const JS = `module.exports = {
  async up(q) {
    await q.dropTable("a")
  },
  async down(q) {
    if (x) {
      await q.dropTable("b")
    }
  },
  other: q.dropTable("d"),
}`

describe('the undo part of a migration is not matched', () => {
  test.each([
    ['db/migrate/1.rb', RUBY, ['drop_table :a', 'drop_table :d']],
    ['db/migrate/1.rb', 'def self.down\n  drop_table :b\nend', []],
    ['migrations/1.js', JS, ['await q.dropTable("a")', 'other: q.dropTable("d"),']],
    ['migrations/1.js', 'exports.down = function (knex) {\n  return knex.dropTable("b")\n};', []],
    ['migrations/1.js', 'exports.down = knex => knex.schema.dropTable("b").dropTable("c");', []],
    ['migrations/1.js', 'exports.down = (knex) => { return knex.dropTable("b"); };', []],
    ['migrations/1.js', 'module.exports = {\n  down: async (q) => {\n    q.dropTable("b")\n  }\n}', []],
    ['migrations/1.ts', 'export const down: Migration = async (q) => {\n  q.dropTable("b")\n}', []],
    ['migrations/1.ts', 'export async function down(q: Q): Promise<void> {\n  q.dropTable("b")\n}', []],
    ['migrations/1.ts', '  public async down(q: Q): Promise<void> { await q.query("DROP TABLE b") }', []],
    ['migrations/1.php', '  public function down(): void\n  {\n    Schema::dropColumn("b");\n  }', []],
    ['migrations/1.cs', '  protected override void Down(M m)\n  {\n    m.DropTable("b");\n  }', []],
    ['migrations/1.py', 'def downgrade() -> None:\n    op.drop_table("b")\n\nop.drop_table("d")', ['op.drop_table("d")']],
    ['migrations/1.py', 'def down():\n    op.drop_table("b")', []],
    ['db/1.sql', '-- +goose Up\nDROP TABLE a;\n-- +goose Down\nDROP TABLE b;\nTRUNCATE c;', ['DROP TABLE a;']],
    ['db/1.sql', '-- migrate:down\nDROP TABLE b;\n-- migrate:up\nDROP TABLE a;', ['DROP TABLE a;']],
    ['db/1.down.sql', 'DROP TABLE b;', []],
  ])('%s: %s', (path, text, lines) => expect(inFile(path, text)).toEqual(lines))

  test('also when its start is not a new line', () => {
    const patch = '@@ -1,3 +1,4 @@\n def down\n-  drop_table :a\n+  drop_table :b\n end\n'
    expect(findIrreversible([file('db/migrate/1.rb', patch)])).toEqual([])
  })
  test('but the file is still a risky place', () => {
    expect(touchesRiskyPlace([file('db/1.down.sql', added('DROP TABLE b;'))])).toBe(true)
    expect(touchesRiskyPlace([file('db/migrate/1.rb', added(...RUBY.split('\n')))])).toBe(true)
  })
  test('a missing patch of an undo file still counts', () =>
    expect(findIrreversible([file('db/1.down.sql', null)])).toHaveLength(1))
})

describe('an unclear undo part is matched', () => {
  test.each([
    ['no end', 'db/migrate/1.rb', 'def down\n  drop_table :b'],
    ['the end of something else', 'db/migrate/1.rb', '  def down\n    drop_table :b\nend'],
    ['another method inside', 'db/migrate/1.rb', 'def down\n  end\n  def up\n  drop_table :b\nend'],
    ['text that is less indented', 'db/migrate/1.rb', '  def down\n    execute <<-SQL\nDROP TABLE b\n    SQL\n  end'],
    ['a block that closes early', 'migrations/1.js', 'down(q) {\n  x() }\n  async up(q) {\n  q.dropTable("b") }\n}'],
    ['a block that is left open', 'migrations/1.js', 'down(q) {\n  if (x) {\n  q.dropTable("b")\n}'],
    ['no closing brace', 'migrations/1.js', 'down(q) {\n  q.dropTable("b")'],
    ['no opening brace', 'migrations/1.js', 'down(q)\n  q.dropTable("b")\n}'],
    ['nothing after its name', 'migrations/1.js', 'q.dropTable("b")\ndown(q)'],
    ['a call', 'migrations/1.js', 'down(q).then(() => {\n  q.dropTable("b")\n})'],
    ['a call on one line', 'migrations/1.js', 'down(q).then(() => q.dropTable("b"))'],
    ['more on the same line', 'migrations/1.js', 'exports.down = k => k.a(); exports.up = k => k.dropTable("b")'],
    ['code after the closing brace', 'migrations/1.js', 'down(q) {\n}; q.dropTable("b")'],
    ['a marker in other code', 'migrations/1.js', '// -- +goose Down\nq.dropTable("b")'],
  ])('%s', (_, path, text) => expect(inFile(path, text)).toHaveLength(1))

  test('its start is outside the diff', () => {
    const patch = '@@ -9,2 +9,3 @@ def down\n   x\n+  drop_table :b\n end'
    expect(findIrreversible([file('db/migrate/1.rb', patch)])).toHaveLength(1)
  })
  test('the diff leaves lines out after its start', () => {
    const patch = '@@ -1 +1,2 @@\n+-- +goose Down\n@@ -9 +9,2 @@\n+DROP TABLE b;'
    expect(findIrreversible([file(SQL, patch)])).toHaveLength(1)
  })
  test('its start is a removed line', () => {
    const patch = '@@ -1,2 +1,2 @@\n--- +goose Down\n+DROP TABLE b;'
    expect(findIrreversible([file(SQL, patch)])).toHaveLength(1)
  })
})
