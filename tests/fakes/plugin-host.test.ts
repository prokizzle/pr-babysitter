// The checks of the fakes that other tests rely on.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, test } from 'vitest'
import { isAlive } from './plugin-host.js'

// Its child has ended, and it never clears it away.
const NEVER_CLEARS = `my $child = fork; exit 0 if $child == 0; $| = 1;
for (1 .. 500) { last if \`ps -o stat= -p $child\` =~ /^Z/; select undef, undef, undef, 0.01 }
print "$child\\n"; sleep 60;`

test('a process that has ended counts as ended before it is cleared away, and one that runs does not', async () => {
  const parent = spawn('/usr/bin/perl', ['-e', NEVER_CLEARS], { stdio: ['ignore', 'pipe', 'inherit'] })
  const ended = once(parent, 'exit')
  try {
    const [line] = (await once(parent.stdout, 'data')) as [Buffer]
    const child = Number(String(line))
    // The system still has its number.
    expect(process.kill(child, 0)).toBe(true)
    expect(isAlive(child)).toBe(false)
    expect(isAlive(parent.pid ?? 0)).toBe(true)
  } finally {
    parent.kill('SIGKILL')
    await ended
  }
  expect(isAlive(parent.pid ?? 0)).toBe(false)
})
