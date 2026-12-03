export const longToken = (prefix: string): string => `${prefix}${Array.from({ length: 5 }, () => crypto.randomUUID().replaceAll('-', '')).join('')}`.slice(0, 150)

export const tokenRuns = (text: string, token: string): string[] =>
  Array.from({ length: token.length - 11 }, (_, at) => token.slice(at, at + 12)).filter(run => text.includes(run))
