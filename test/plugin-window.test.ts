import { describe, expect, test } from 'bun:test'

import { clampSpot, spotUnder } from '../client/plugins/plugin-window-spot'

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
