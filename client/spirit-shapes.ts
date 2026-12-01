export type SpiritFill = 'light' | 'base' | 'mid' | 'deep' | 'white' | 'ink' | 'gold' | 'blush' | 'nori'
export type SpiritPart = { d: string; fill: SpiritFill; behind?: boolean }
export type SpiritShape = { d: string; f: [number, number]; e: number; es: number; spec: [number, number]; parts: SpiritPart[] }

export const SHAPE_EVENT = 'shiki-spirit-shape'
const FILLS: readonly string[] = ['light', 'base', 'mid', 'deep', 'white', 'ink', 'gold', 'blush', 'nori']
const CUSTOM_KIND = /^c-[0-9a-f]{16}$/
// Each page bundle gets its own copy of this module, so the shapes live on globalThis.
const REGISTRY = Symbol.for('shiki.spirit.shapes')

export function spiritShapes(): Map<string, SpiritShape> {
  const holder = globalThis as unknown as Record<symbol, Map<string, SpiritShape> | undefined>
  return holder[REGISTRY] ??= new Map()
}

const num = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const pair = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every(num)

function readPart(raw: unknown): SpiritPart | null {
  const part = raw as Record<string, unknown> | null
  if (typeof part?.d !== 'string' || typeof part.fill !== 'string' || !FILLS.includes(part.fill)) return null
  return { d: part.d, fill: part.fill as SpiritFill, ...(part.behind === true ? { behind: true } : {}) }
}

export function readShape(raw: unknown): SpiritShape | null {
  const shape = raw as Record<string, unknown> | null
  if (typeof shape?.d !== 'string' || !pair(shape.f) || !num(shape.e) || !num(shape.es) || !pair(shape.spec) || !Array.isArray(shape.parts)) return null
  const parts = shape.parts.map(readPart)
  if (parts.some(part => part === null)) return null
  return { d: shape.d, f: shape.f, e: shape.e, es: shape.es, spec: shape.spec, parts: parts as SpiritPart[] }
}

export function defineShape(kind: string, raw: unknown): void {
  const shape = CUSTOM_KIND.test(kind) ? readShape(raw) : null
  if (shape === null) return
  const shapes = spiritShapes()
  if (JSON.stringify(shapes.get(kind)) === JSON.stringify(shape)) return
  shapes.set(kind, shape)
  if (typeof dispatchEvent === 'function') dispatchEvent(new CustomEvent(SHAPE_EVENT, { detail: kind }))
}

export type SpiritLook = { kind: string; palette: string; shape?: SpiritShape }

export function readLook(value: unknown): SpiritLook | null {
  const look = value as Partial<Record<keyof SpiritLook, unknown>> | null | undefined
  if (typeof look?.kind !== 'string' || typeof look.palette !== 'string') return null
  const shape = readShape(look.shape)
  if (shape === null) return { kind: look.kind, palette: look.palette }
  defineShape(look.kind, shape)
  return { kind: look.kind, palette: look.palette, shape }
}
