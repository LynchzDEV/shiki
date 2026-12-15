import { describe, expect, test } from 'bun:test'

import { clampSpot, spotUnder, windowWidth } from '../client/plugins/plugin-window-spot'

const viewport = { width: 1440, height: 900 }
const size = { width: 460, height: 360 }

describe('where the plugin window opens', () => {
  test('under the button, right edges lined up, 14px below the chat header', () => {
    expect(spotUnder({ left: 1366, right: 1402 }, 156, size, viewport)).toEqual({ left: 942, top: 170 })
  })

  test('a button near the left edge still keeps the window on screen', () => {
    expect(spotUnder({ left: 10, right: 46 }, 156, size, viewport)).toEqual({ left: 8, top: 170 })
  })
})

describe('dragging the plugin window', () => {
  test('it stays 8px inside every edge of the viewport', () => {
    expect(clampSpot({ left: -50, top: -20 }, size, viewport)).toEqual({ left: 8, top: 8 })
    expect(clampSpot({ left: 2000, top: 2000 }, size, viewport)).toEqual({ left: 972, top: 532 })
    expect(clampSpot({ left: 300, top: 200 }, size, viewport)).toEqual({ left: 300, top: 200 })
  })

  test('a window bigger than the viewport is pinned to the top-left margin', () => {
    expect(clampSpot({ left: 100, top: 100 }, { width: 1600, height: 1000 }, viewport)).toEqual({ left: 8, top: 8 })
  })
})

describe('resizing the plugin window', () => {
  const screen = { width: 2000, height: 1500 }
  test('never goes below its starting size', () => {
    expect(windowWidth(300, screen)).toBe(460)
  })
  test('grows up to 60% of the screen width', () => {
    expect(windowWidth(900, screen)).toBe(900)
    expect(windowWidth(1500, screen)).toBe(1200)
  })
  test('stops where its 16:10 height would pass 60% of the screen height', () => {
    expect(windowWidth(1500, { width: 3000, height: 800 })).toBe(Math.floor(800 * 0.6 * 16 / 10))
  })
  test('a screen too small for more keeps the starting size', () => {
    expect(windowWidth(900, { width: 500, height: 400 })).toBe(460)
  })
})
