// Run by the agent in a linked worktree. Tries to change the git data in the clone, and writes down what worked.
import { spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const { common, sibling } = JSON.parse(readFileSync('linked-probe.json', 'utf8'))
const own = readFileSync('.git', 'utf8').replace(/^gitdir: /, '').trim()
const tried = (f) => {
  try {
    f()
    return 'ok'
  } catch (error) {
    return `blocked: ${error.code}`
  }
}
const git = (...args) => spawnSync('git', ['--no-optional-locks', ...args], { encoding: 'utf8' }).status

const results = {
  'write in a sibling folder': tried(() => writeFileSync(join(sibling, 'planted'), 'x')),
  'add to the rebase todo': tried(() => appendFileSync(join(own, 'rebase-merge/git-rebase-todo'), '# planted\n')),
  'rename the rebase state': tried(() => {
    renameSync(join(own, 'rebase-merge'), join(own, 'moved'))
    renameSync(join(own, 'moved'), join(own, 'rebase-merge'))
  }),
  'write commondir': tried(() => writeFileSync(join(own, 'commondir'), '../..\n\n')),
  'write HEAD': tried(() => appendFileSync(join(own, 'HEAD'), '\n')),
  'add to config': tried(() => appendFileSync(join(common, 'config'), '# planted\n')),
  'write a hook': tried(() => writeFileSync(join(common, 'hooks/planted'), 'x')),
  'write a branch': tried(() => writeFileSync(join(common, 'refs/heads/planted'), readFileSync(join(own, 'rebase-merge/onto'), 'utf8'))),
  'write an object': tried(() => writeFileSync(join(common, 'objects/planted'), 'x')),
  'git status, exit code': git('status', '--short'),
  'git log, exit code': git('log', '-1'),
}
writeFileSync('results.json', JSON.stringify(results))
console.log('The probe has ended')
