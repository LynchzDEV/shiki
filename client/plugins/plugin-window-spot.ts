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
