import type { Command } from 'commander'
import type { OpenQuestion, QuestionsReply } from '../protocol/commands.js'
import { safeText } from '../shared/safe-text.js'
import { askAndPrint, type Io, type JsonOption } from './context.js'

const preparedLines = ({ path, files }: NonNullable<OpenQuestion['prepared']>): readonly string[] => [
  `Prepared change in ${safeText(path)}:`, ...files.map((file) => `  ${safeText(file)}`),
]

// The text names the proposal, and what each answer does. Its own line ends are those of the program.
export const renderQuestion = (q: OpenQuestion): string => {
  const title = q.title === null ? '' : `  ${safeText(q.title)}`
  const details = [
    ...(q.link === null ? [] : [safeText(q.link)]),
    ...q.text.split('\n').map(safeText),
    ...(q.prepared === null ? [] : preparedLines(q.prepared)),
  ]
  return [`${safeText(q.id)}  ${safeText(q.repo)}#${q.pr}${title}`, ...details.map((line) => `  ${line}`)].map((line) => `${line}\n`).join('')
}

const howTo = ({ id, canBeAlways }: OpenQuestion): string =>
  `  To answer: babysit answer ${safeText(id)} --approve, --reject or --instead "<text>"${canBeAlways ? ', and --always <mode> for a rule' : ''}\n`

const renderQuestions = ({ questions, problems }: QuestionsReply): string => {
  const failed = problems.map((p) => `Problem: ${safeText(p)}\n`).join('')
  const open = questions.map((q) => `${renderQuestion(q)}${howTo(q)}`).join('\n')
  return `${failed}${questions.length === 0 && problems.length === 0 ? 'No question is open.\n' : open}`
}

export const questionsCommand = (program: Command, io: Io): void => {
  program
    .command('questions')
    .description('Show the open questions, with what each answer does')
    .option('--json', 'print JSON')
    .action(async (options: JsonOption) => askAndPrint(io, options, 'questions', {}, renderQuestions))
}
