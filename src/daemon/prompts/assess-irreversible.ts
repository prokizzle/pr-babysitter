import { touchesRiskyPlace } from '../../core/irreversible.js'
import { diffText, joined, returns, type Fence, type Material } from './common.js'

export const assessIrreversiblePrompt = (m: Material, fence: Fence): string => {
  const { files } = m.facts
  if (!files.ok) throw new Error(`the files of the PR cannot be read: ${files.reason}`)
  const { text, isCut } = diffText(files.value.filter((f) => touchesRiskyPlace([f])))
  return joined(
    'A pull request changes a database or infrastructure. Would running this change lose something that a later change cannot bring back? Do not change any file.',
    [
      'It would if data, a table, a column, a bucket, a disk or a key is deleted or overwritten, or if a type changes so that values are cut.',
      'It would not if it only adds something, or if everything can be created again from the code. The part that undoes a migration does not count. A file that was renamed is shown whole, because it can run again in its new place. If you cannot tell, it would.',
    ].join('\n'),
    fence.rule,
    fence.block('the change', text),
    isCut ? 'A part of the change is missing above. Read those files in the current folder. If you cannot, say that it is irreversible.' : '',
    returns('irreversible: true or false.', 'reason: what would be lost, or why nothing is, in one sentence.'),
  )
}
