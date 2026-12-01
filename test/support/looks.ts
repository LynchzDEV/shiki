import type { EngineResolver, EngineResolverParams } from '../../server/jobs-engine-iface'

export const GOOD_SHAPE = { d: 'M50 30C72 30 86 46 86 66C86 84 70 92 50 92C30 92 14 84 14 66C14 46 28 30 50 30Z', f: [50, 64], e: 11, es: 1, spec: [36, 44], parts: [{ d: 'M20 50L26 18L44 34Z', fill: 'base', behind: true }] }
export const shapeWith = (e: number) => ({ ...GOOD_SHAPE, e })
export const resultLog = (answer: unknown): string => JSON.stringify({ type: 'result', is_error: false, result: typeof answer === 'string' ? answer : JSON.stringify(answer) })

export function answering(...answers: unknown[]): { calls: EngineResolverParams[]; resolver: EngineResolver } {
  const calls: EngineResolverParams[] = []
  const resolver: EngineResolver = params => {
    calls.push(params)
    return { cmd: 'echo', args: [resultLog(answers[Math.min(calls.length - 1, answers.length - 1)])], env: {} }
  }
  return { calls, resolver }
}
