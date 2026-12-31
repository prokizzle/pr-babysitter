// Asks the person at the terminal for one line.
import { createInterface } from 'node:readline'

export const promptOn = (input: NodeJS.ReadableStream, output: NodeJS.WritableStream) => (words: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const terminal = createInterface({ input, output })
    // Also after Ctrl-C and Ctrl-D. After an answer it changes nothing.
    terminal.on('close', () => reject(new Error('Nothing was answered, and nothing was changed.')))
    terminal.question(words, (line) => {
      resolve(line)
      terminal.close()
    })
  })
