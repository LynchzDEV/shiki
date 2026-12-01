import { createHash } from 'node:crypto'
import { z } from 'zod'

const PATH_MAX = 600
const NUMBERS_MAX = 160
const BOX_MIN = 0
const BOX_MAX = 100
const ARITY: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 }
const TOKEN = /([MLHVCSQTZmlhvcsqtz])|(-?(?:\d+\.?\d*|\.\d+))|([\s,]+)|(.)/g

export const SHAPE_FILLS = ['light', 'base', 'mid', 'deep', 'white', 'ink', 'gold', 'blush', 'nori'] as const
export const CUSTOM_KIND = /^c-[0-9a-f]{16}$/

type Point = [number, number]
type Token = { command: string } | { number: number }

function tokens(d: string): Token[] | string {
  const found: Token[] = []
  for (const [, command, number, , other] of d.matchAll(TOKEN)) {
    if (other !== undefined) return `has a character paths can't use: ${other}`
    if (command !== undefined) found.push({ command })
    else if (number !== undefined) found.push({ number: Number(number) })
  }
  return found
}

function commands(found: Token[]): Array<{ command: string; values: number[] }> | string {
  if (!('command' in (found[0] ?? {}))) return 'must start with M'
  const list: Array<{ command: string; values: number[] }> = []
  let index = 0
  while (index < found.length) {
    const head = found[index] as { command: string }
    if (!('command' in head)) return 'has a number with no command'
    index += 1
    const values: number[] = []
    while (index < found.length && 'number' in found[index]!) values.push((found[index++] as { number: number }).number)
    const arity = ARITY[head.command.toUpperCase()]!
    if (arity === 0 ? values.length > 0 : values.length === 0 || values.length % arity !== 0) return `has the wrong number of values after ${head.command}`
    if (arity === 0) list.push({ command: head.command, values })
    for (let at = 0; at < values.length; at += arity) {
      const repeat = at > 0 && head.command.toUpperCase() === 'M' ? (head.command === 'M' ? 'L' : 'l') : head.command
      list.push({ command: repeat, values: values.slice(at, at + arity) })
    }
  }
  return list
}

const inBox = ([x, y]: Point): boolean => x >= BOX_MIN && x <= BOX_MAX && y >= BOX_MIN && y <= BOX_MAX

function pointsOf(list: Array<{ command: string; values: number[] }>): Point[] {
  const seen: Point[] = []
  let current: Point = [0, 0]
  let start: Point = [0, 0]
  let lastCubic: Point | null = null
  let lastQuad: Point | null = null
  for (const { command, values } of list) {
    const upper = command.toUpperCase()
    const relative = command !== upper
    const at = (x: number, y: number): Point => relative ? [current[0] + x, current[1] + y] : [x, y]
    const reflect = (control: Point | null): Point => control === null ? current : [2 * current[0] - control[0], 2 * current[1] - control[1]]
    const v = values
    let next: Point = current
    let cubic: Point | null = null
    let quad: Point | null = null
    if (upper === 'M') { next = at(v[0]!, v[1]!); start = next }
    if (upper === 'L' || upper === 'T') next = at(v[0]!, v[1]!)
    if (upper === 'H') next = [relative ? current[0] + v[0]! : v[0]!, current[1]]
    if (upper === 'V') next = [current[0], relative ? current[1] + v[0]! : v[0]!]
    if (upper === 'Z') next = start
    if (upper === 'C') { seen.push(at(v[0]!, v[1]!)); cubic = at(v[2]!, v[3]!); next = at(v[4]!, v[5]!) }
    if (upper === 'S') { seen.push(reflect(lastCubic)); cubic = at(v[0]!, v[1]!); next = at(v[2]!, v[3]!) }
    if (upper === 'Q') { quad = at(v[0]!, v[1]!); next = at(v[2]!, v[3]!) }
    if (upper === 'T') { quad = reflect(lastQuad) }
    for (const point of [cubic, quad]) if (point !== null) seen.push(point)
    seen.push(next)
    lastCubic = cubic
    lastQuad = quad
    current = next
  }
  return seen
}

export function checkPath(d: string): string | null {
  if (d.length === 0) return 'is empty'
  if (d.length > PATH_MAX) return `is longer than ${PATH_MAX} characters`
  const found = tokens(d)
  if (typeof found === 'string') return found
  if (found.filter(token => 'number' in token).length > NUMBERS_MAX) return `has more than ${NUMBERS_MAX} numbers`
  const list = commands(found)
  if (typeof list === 'string') return list
  if (list[0]?.command.toUpperCase() !== 'M') return 'must start with M'
  return pointsOf(list).every(inBox) ? null : 'goes outside the 0 to 100 box'
}

const path = z.string().superRefine((d, context) => {
  const problem = checkPath(d)
  if (problem !== null) context.addIssue({ code: 'custom', message: `The path ${problem}.` })
})
const coordinate = (min: number, max: number) => z.number().finite().min(min).max(max)

export const shapeSchema = z.object({
  d: path,
  f: z.tuple([coordinate(20, 80), coordinate(20, 80)]),
  e: coordinate(5, 16),
  es: coordinate(0.6, 1.3),
  spec: z.tuple([coordinate(0, 100), coordinate(0, 100)]),
  parts: z.array(z.object({ d: path, fill: z.enum(SHAPE_FILLS), behind: z.boolean().optional() }).strict()).max(3),
}).strict()
export type Shape = z.infer<typeof shapeSchema>

export const checkShape = (raw: unknown): Shape => shapeSchema.parse(raw)

const canonical = (shape: Shape) => ({
  d: shape.d, f: shape.f, e: shape.e, es: shape.es, spec: shape.spec,
  parts: shape.parts.map(part => ({ d: part.d, fill: part.fill, behind: part.behind === true })),
})

export const shapeKind = (shape: Shape): string => `c-${createHash('sha256').update(JSON.stringify(canonical(shape))).digest('hex').slice(0, 16)}`
