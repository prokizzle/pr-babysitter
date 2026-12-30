// Answers a question. In a terminal it asks for what is missing. What the answer means is up to the background program.
import { Option, type Command } from 'commander'
import { MODES } from '../core/settings-schema.js'
import type { Answered, AnswerRequest } from '../protocol/commands.js'
import { pathsFor, RULES_FILE } from '../shared/paths.js'
import { safeText } from '../shared/safe-text.js'
import { ask } from './client.js'
import { askAndPrint, type Io, type JsonOption } from './context.js'
import { renderQuestion } from './questions.js'

type Prompt = NonNullable<Io['prompt']>
type Choice = AnswerRequest['choice']

// true: the option was given without its value.
interface Options extends JsonOption {
  readonly approve?: true
  readonly reject?: true
  readonly instead?: string | true
  readonly always?: string | true
}

const MODE_NAMES = 'decide, second-opinion or ask-me'
const MOST_TRIES = 3

// Until the words can be used, but not for ever.
const askUntil = async <T>(prompt: Prompt, words: string, read: (typed: string) => T | undefined): Promise<T> => {
  for (let tries = 0; tries < MOST_TRIES; tries += 1) {
    const value = read((await prompt(words)).trim())
    if (value !== undefined) return value
  }
  throw new Error('That is no answer, so nothing was changed.')
}

const CHOICES: readonly Choice[] = ['approve', 'reject', 'instead']
const isChoice = (typed: string) => (choice: Choice): boolean => typed !== '' && choice.startsWith(typed.toLowerCase())
const toMode = (typed: string) => MODES.find((mode) => mode === typed)
const orNothing = (typed: string): string | undefined => (typed === '' ? undefined : typed)

const showQuestion = async (io: Io, id: string): Promise<void> => {
  io.out(`${renderQuestion(await ask(pathsFor(io.home).socket, 'question', { id }))}\n`)
}

const choiceFrom = async (io: Io, id: string, o: Options): Promise<Choice> => {
  const [given, ...more] = CHOICES.filter((choice) => o[choice] !== undefined)
  if (more.length > 0) throw new Error('Give only one of --approve, --reject and --instead.')
  if (given !== undefined) return given
  if (io.prompt === null) throw new Error('Say --approve, --reject or --instead <text>.')
  await showQuestion(io, id)
  return askUntil(io.prompt, 'approve, reject or instead? ', (typed) => CHOICES.find(isChoice(typed)))
}

const textFrom = async ({ prompt }: Io, given: string | true | undefined): Promise<string> => {
  const text = typeof given === 'string' ? orNothing(given.trim()) : undefined
  if (text !== undefined) return text
  if (prompt === null) throw new Error('--instead needs a text that says what to do.')
  return askUntil(prompt, 'What should be done instead? ', orNothing)
}

const modeFrom = async ({ prompt }: Io, given: string | true | undefined): Promise<AnswerRequest['always']> => {
  if (given === undefined) return null
  const mode = typeof given === 'string' ? toMode(given) : undefined
  if (mode !== undefined) return mode
  if (prompt === null) throw new Error(`--always needs a mode: ${MODE_NAMES}.`)
  return askUntil(prompt, `What should the program do in such a case from now on: ${MODE_NAMES}? `, toMode)
}

const ruleLine = (repo: string, { id, situation, mode, state }: NonNullable<Answered['rule']>): string => {
  const name = `rule ${safeText(id)}`
  const what = `${safeText(situation.replaceAll('_', ' '))} in ${safeText(repo)}, ${mode}`
  switch (state) {
    case 'stored':
      return `The ${name} is stored: ${what}.`
    case 'in_force':
      return `The ${name} is in force: ${what}.`
    case 'earlier':
      return `The ${name} of an earlier try is still in force: ${what}. To remove it, delete its [[rule]] from ${RULES_FILE}.`
    case 'gone':
      return `Its ${name} is no longer in force, and was not stored again.`
  }
}

const renderAnswered = ({ id, repo, pr, choice, isNew, dropped, rule }: Answered): string => {
  const name = `${safeText(repo)}#${pr}`
  const lines = [
    isNew ? `The answer to ${safeText(id)} is stored: ${choice}. ${name} goes on.` : `${safeText(id)} was answered like this before, so nothing was changed.`,
    ...(dropped ? ['The prepared change is thrown away.'] : []),
    ...(rule === null ? [] : [ruleLine(repo, rule)]),
  ]
  return lines.map((line) => `${line}\n`).join('')
}

export const answerCommand = (program: Command, io: Io): void => {
  program
    .command('answer')
    .description('Answer an open question. In a terminal, it asks for what is missing')
    .argument('<id>', 'the ID that `babysit questions` shows')
    .option('--approve', 'take the proposal')
    .option('--reject', 'do not take it')
    .option('--instead [text]', 'say what to do instead')
    .addOption(new Option('--always [mode]', 'also store a rule for such cases in this repo').choices(MODES))
    .option('--json', 'print JSON')
    .action(async (id: string, o: Options) => {
      const choice = await choiceFrom(io, id, o)
      const text = choice === 'instead' ? await textFrom(io, o.instead) : null
      const always = await modeFrom(io, o.always)
      await askAndPrint(io, o, 'answer', { id, choice, text, always }, renderAnswered)
    })
}
