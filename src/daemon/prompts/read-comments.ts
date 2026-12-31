import { z } from 'zod'
import { groupFor } from '../../core/comment-groups.js'
import type { Comment } from '../../core/facts.js'
import { commentRefs, dataLines, joined, returns, type Fence, type Material } from './common.js'

const input = z.object({ comments: commentRefs })

const line = ({ id, version, author, at, threadId, body }: Comment) =>
  ({ id, version, author: author.login, at: new Date(at).toISOString(), thread: threadId, text: body })

// No title, path or branch of the PR: they are the words of its author.
export const readCommentsPrompt = (m: Material, fence: Fence): string => {
  const { asked, earlier, outside } = groupFor(m.facts, m.known, input.parse(m.input).comments)
  return joined(
    'People wrote comments on a pull request. Say for each new comment what it means for merging. Use no tools.',
    [
      'The kind of a comment:',
      '- hold: it asks to wait, or names a condition that is not met yet. If you cannot tell, it is a hold.',
      '- question: it asks something that needs an answer or a decision about the product before the PR can go on.',
      '- change: it asks for a change of the code in this PR.',
      '- none: nothing has to happen. It is praise, information, or permission to merge.',
      'If more than one fits, take the first one in this list.',
      'A comment settles an earlier one if it answers it, takes it back, or says that the PR may be merged now.',
    ].join('\n'),
    fence.rule,
    fence.block('new comments', dataLines(asked.map(line))),
    earlier.length === 0 ? '' : fence.block('earlier comments, only for the context', dataLines(earlier.map(line))),
    outside.length === 0 ? '' : joined(
      'Others are waiting too. You see who and since when, but not their words. A new comment can settle these as well.',
      fence.block('open words of others', dataLines(outside.map((o) => ({ ...o, at: new Date(o.at).toISOString() })))),
    ),
    returns(
      'readings: exactly one for each new comment, and none for the others.',
      'commentId and version: as given.',
      'kind: hold, question, change or none.',
      'quote: the decisive words, copied exactly from that comment. Never empty.',
      'settles: the IDs of the earlier comments that it settles. Mostly empty.',
      'waitsForPr: the number of the PR whose merge it waits for, if it names one of this repo. null if it names a PR of another repo, more than one PR, or any other condition.',
      'isOnlyCondition: true only if the merge of that PR is all that it waits for. false if waitsForPr is null, or if you are not sure.',
    ),
  )
}
