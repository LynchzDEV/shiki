export type Spot = { left: number; top: number }
type Size = { width: number; height: number }

const MARGIN = 8
const BELOW_HEAD = 14

export function clampSpot(spot: Spot, size: Size, viewport: Size): Spot {
  const keep = (value: number, room: number): number => Math.max(MARGIN, Math.min(value, room - MARGIN))
  return { left: keep(spot.left, viewport.width - size.width), top: keep(spot.top, viewport.height - size.height) }
}

export const spotUnder = (button: { left: number; right: number }, headBottom: number, size: Size, viewport: Size): Spot =>
  clampSpot({ left: button.right - size.width, top: headBottom + BELOW_HEAD }, size, viewport)

export const MIN_WIDTH = 460
const MAX_SHARE = 0.6

export const windowWidth = (wanted: number, viewport: Size): number =>
  Math.max(MIN_WIDTH, Math.min(wanted, Math.floor(viewport.width * MAX_SHARE), Math.floor(viewport.height * MAX_SHARE * 16 / 10)))

export type DockSpace = { visible: number; header: number; composer: number; controls: number }
export type DockSize = { mode: 'screen' | 'controls' | 'overlay'; height: number }

const KEPT_FOR_MESSAGES = 160
const SMALLEST_SCREEN = 120

export function dockedSize(space: DockSpace): DockSize {
  const free = space.visible - space.header - space.composer
  const height = Math.floor(Math.min(space.visible / 2, free - KEPT_FOR_MESSAGES))
  if (height >= SMALLEST_SCREEN) return { mode: 'screen', height }
  return { mode: free < space.controls ? 'overlay' : 'controls', height: 0 }
}
