import { describe, expect, test } from 'bun:test'

import { keyboardShown, viewportFit } from '../client/viewport-fit'

const unset = { height: null, top: null, resetScroll: false }

describe('fitting the page to what is visible above the keyboard', () => {
  test('desktop never sizes or moves the page, whatever the visible area', () => {
    expect(viewportFit('desktop', { height: 621, offsetTop: 300 })).toEqual(unset)
  })

  test('a browser without a visual viewport leaves the page alone', () => {
    expect(viewportFit('page', null)).toEqual(unset)
    expect(viewportFit('terminal', null)).toEqual(unset)
  })

  test('home and chat shrink to the area above the keyboard and never scroll the page back', () => {
    expect(viewportFit('page', { height: 621, offsetTop: 0 })).toEqual({ height: '621px', top: '0px', resetScroll: false })
  })

  test('home and chat follow the visible area down when the browser pans to show the caret', () => {
    expect(viewportFit('page', { height: 621.4, offsetTop: 299.6 })).toEqual({ height: '621px', top: '300px', resetScroll: false })
  })

  test('repeated resize and scroll events with the same numbers give the same fit and never a scroll reset', () => {
    const fits = Array.from({ length: 5 }, () => viewportFit('page', { height: 339, offsetTop: 300 }))
    expect(new Set(fits.map(fit => JSON.stringify(fit))).size).toBe(1)
    expect(fits.every(fit => !fit.resetScroll)).toBe(true)
  })

  test('the terminal keeps its scroll reset when the browser pans, and stays pinned to the top', () => {
    expect(viewportFit('terminal', { height: 339, offsetTop: 300 })).toEqual({ height: '339px', top: '0px', resetScroll: true })
    expect(viewportFit('terminal', { height: 339, offsetTop: 0 })).toEqual({ height: '339px', top: '0px', resetScroll: false })
  })

  test('a pinch-zoomed home or chat keeps its full layout instead of shrinking into the zoomed area', () => {
    expect(viewportFit('page', { height: 475, offsetTop: 200, scale: 2 })).toEqual(unset)
    expect(viewportFit('page', { height: 621, offsetTop: 0, scale: 1 })).toEqual({ height: '621px', top: '0px', resetScroll: false })
  })

  test('with the keyboard closed the page takes the full height again', () => {
    expect(viewportFit('page', { height: 951, offsetTop: 0 })).toEqual({ height: '951px', top: '0px', resetScroll: false })
  })
})

describe('telling whether the on-screen keyboard is up', () => {
  test('a visible area much shorter than the window means the keyboard is up', () => {
    expect(keyboardShown({ height: 339, offsetTop: 0 }, 669)).toBe(true)
    expect(keyboardShown({ height: 621, offsetTop: 0 }, 951)).toBe(true)
  })

  test('Safari’s toolbars showing or hiding is not the keyboard', () => {
    expect(keyboardShown({ height: 669, offsetTop: 0 }, 669)).toBe(false)
    expect(keyboardShown({ height: 880, offsetTop: 0 }, 951)).toBe(false)
  })

  test('a pinch zoom or a missing visual viewport is not the keyboard', () => {
    expect(keyboardShown({ height: 339, offsetTop: 100, scale: 2 }, 669)).toBe(false)
    expect(keyboardShown(null, 669)).toBe(false)
  })
})
