// A journal whose file is damaged while it is open, as by a disk that fails.
import { existsSync, statSync, writeFileSync } from 'node:fs'
import type { Journal } from '../../src/journal/journal.js'

// More than SQLite keeps in its memory, so that it has to read the file again.
export const fill = (journal: Journal): void =>
  journal.transaction(() => {
    for (let i = 0; i < 4000; i += 1)
      journal.append({ at: 1, repo: 'a/other', pr: 1, type: 'filler', actionId: null, reason: 'x'.repeat(1000), data: null })
  })

export const damageFile = (file: string): void => {
  for (const name of [file, `${file}-wal`])
    if (existsSync(name)) writeFileSync(name, Buffer.alloc(statSync(name).size, 0xaa), { flag: 'r+' })
}
