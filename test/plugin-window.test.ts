import { describe, expect, test } from 'bun:test'

import { clampSpot, dockedSize, spotUnder, windowWidth } from '../client/plugins/plugin-window-spot'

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

describe('the window docked under the chat header on phones and the open duo', () => {
  const space = (visible: number, composer = 100) => ({ visible, header: 80, composer, controls: 56 })

  test('a tall phone gives the screen half the visible height', () => {
    expect(dockedSize(space(951))).toEqual({ mode: 'screen', height: 475 })
  })

  test('the open duo gives it what is left after keeping 160px for messages', () => {
    expect(dockedSize(space(669))).toEqual({ mode: 'screen', height: 329 })
  })

  test('with the keyboard up there is no room for the screen, so only the controls row stays', () => {
    expect(dockedSize(space(339))).toEqual({ mode: 'controls', height: 0 })
    expect(dockedSize(space(339, 160))).toEqual({ mode: 'controls', height: 0 })
  })

  test('the screen shows down to 120px of room and drops to controls below that', () => {
    expect(dockedSize(space(460))).toEqual({ mode: 'screen', height: 120 })
    expect(dockedSize(space(459)).mode).toBe('controls')
  })

  test('when even the controls row would push the message box under the keyboard, it lies over the header instead', () => {
    expect(dockedSize(space(236))).toEqual({ mode: 'controls', height: 0 })
    expect(dockedSize(space(235))).toEqual({ mode: 'overlay', height: 0 })
    expect(dockedSize({ visible: 339, header: 134, composer: 168, controls: 64 })).toEqual({ mode: 'overlay', height: 0 })
  })
})
