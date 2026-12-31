// Many problems name the program that they are about, and some do not.
export const withName = (name: string, words: string): string =>
  words.toLowerCase().includes(name.toLowerCase()) ? words : `${name}: ${words}`

export const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
