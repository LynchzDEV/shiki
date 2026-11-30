import { afterAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('')
Object.assign(globalThis, { window, document: window.document, requestAnimationFrame: (cb: FrameRequestCallback): number => { cb(0); return 0 } })
const { collectRowStates, followList, listStateOf, rowScrollOf, setListState, setRowScroll, trackListScroll, trackRowScroll } = await import('../client/tool-row-scroll')
afterAll(() => { window.close(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })

function toolReply(rowOpen: boolean, stepsOpen = true): { reply: HTMLElement; steps: HTMLDetailsElement; row: HTMLDetailsElement; out: HTMLElement } {
  const reply = document.createElement('div')
  const steps = document.createElement('details')
  steps.className = 'tool-fold'
  steps.open = stepsOpen
  const row = document.createElement('details')
  row.className = 'tool-row'
  row.dataset.key = '0'
  row.open = rowOpen
  const detail = document.createElement('div')
  detail.className = 'tool-detail'
  const out = document.createElement('pre')
  out.className = 'term-out'
  const card = document.createElement('div')
  card.className = 'tool-card'
  detail.append(out)
  row.append(document.createElement('summary'), detail)
  card.append(row)
  steps.append(card)
  reply.append(steps)
  trackRowScroll(row)
  return { reply, steps, row, out }
}

const scrollTo = (out: HTMLElement, top: number): void => {
  out.scrollTop = top
  out.dispatchEvent(new window.Event('scroll'))
}

describe('tool row scroll state across rebuilds', () => {
  test('a scrolled row keeps its position through a rebuild while collapsed', () => {
    const old = toolReply(true)
    scrollTo(old.out, 150)
    expect(old.row.dataset.scroll).toBe('150')
    old.row.open = false
    const state = collectRowStates(old.reply).get('0')!
    expect(state).toEqual({ open: false, scrollTop: 150 })

    const fresh = toolReply(false)
    fresh.row.open = state.open
    setRowScroll(fresh.row, state.scrollTop)
    fresh.row.open = true
    fresh.row.dispatchEvent(new window.Event('toggle'))
    expect(fresh.out.scrollTop).toBe(150)
  })

  test('a row left open under a collapsed steps list restores when the list opens', () => {
    const old = toolReply(true)
    scrollTo(old.out, 90)
    old.steps.open = false
    expect(collectRowStates(old.reply).get('0')).toEqual({ open: true, scrollTop: 90 })

    const fresh = toolReply(true, false)
    setRowScroll(fresh.row, 90)
    fresh.steps.open = true
    fresh.steps.dispatchEvent(new window.Event('toggle'))
    expect(fresh.out.scrollTop).toBe(90)
  })

  test('scrolling again replaces the saved position', () => {
    const old = toolReply(true)
    scrollTo(old.out, 40)
    scrollTo(old.out, 260)
    old.row.open = false
    expect(rowScrollOf(old.row)).toBe(260)
  })

  test('a row nobody scrolled reports zero', () => {
    expect(collectRowStates(toolReply(true).reply).get('0')).toEqual({ open: true, scrollTop: 0 })
  })
})

describe('pending restorations under repeated updates', () => {
  test('repeated updates to a collapsed row restore the latest position once', () => {
    const fresh = toolReply(false)
    setRowScroll(fresh.row, 150)
    setRowScroll(fresh.row, 260)
    fresh.row.open = true
    fresh.row.dispatchEvent(new window.Event('toggle'))
    expect(fresh.out.scrollTop).toBe(260)
  })

  test('a pending restore targets the row current output pane after a re-render', () => {
    const fresh = toolReply(false)
    setRowScroll(fresh.row, 120)
    fresh.out.remove()
    const next = document.createElement('pre')
    next.className = 'term-out'
    fresh.row.querySelector('.tool-detail')!.append(next)
    trackRowScroll(fresh.row)
    setRowScroll(fresh.row, 120)
    fresh.row.open = true
    fresh.row.dispatchEvent(new window.Event('toggle'))
    expect(next.scrollTop).toBe(120)
    expect(fresh.out.scrollTop).toBe(0)
  })

  test('repeated updates while the steps list stays collapsed restore once', () => {
    const fresh = toolReply(true, false)
    setRowScroll(fresh.row, 150)
    setRowScroll(fresh.row, 150)
    fresh.steps.open = true
    fresh.steps.dispatchEvent(new window.Event('toggle'))
    expect(fresh.out.scrollTop).toBe(150)
  })

  test('a row collapsed while the steps list is closed restores when it reopens', () => {
    const fresh = toolReply(true, false)
    setRowScroll(fresh.row, 70)
    fresh.row.open = false
    fresh.steps.open = true
    fresh.steps.dispatchEvent(new window.Event('toggle'))
    expect(fresh.out.scrollTop).toBe(0)
    fresh.row.open = true
    fresh.row.dispatchEvent(new window.Event('toggle'))
    expect(fresh.out.scrollTop).toBe(70)
  })
})

describe('a running reply\'s tool list follows the newest call', () => {
  const ROW = 41
  function toolList(rows: number): { reply: HTMLElement; list: HTMLElement; grow: (more: number) => void } {
    const reply = document.createElement('div')
    const list = document.createElement('div')
    list.className = 'tool-card'
    let count = rows
    let top = 0
    Object.defineProperty(list, 'clientHeight', { get: () => 3 * ROW })
    Object.defineProperty(list, 'scrollHeight', { get: () => Math.max(3 * ROW, count * ROW) })
    Object.defineProperty(list, 'scrollTop', { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, Math.max(0, count * ROW - 3 * ROW))) } })
    reply.append(list)
    trackListScroll(list)
    return { reply, list, grow: (more) => { count += more } }
  }
  const readerScrolls = (list: HTMLElement, top: number): void => { list.scrollTop = top; list.dispatchEvent(new window.Event('scroll')) }

  test('a new call while the list sits at its end scrolls the newest call into view', () => {
    const { list, grow } = toolList(3)
    grow(7)
    followList(list)
    expect(list.scrollTop).toBe(7 * ROW)
  })

  test('a reader who scrolled up inside the list stays put while calls arrive', () => {
    const { list, grow } = toolList(10)
    followList(list)
    readerScrolls(list, ROW)
    grow(1)
    followList(list)
    expect(list.scrollTop).toBe(ROW)
  })

  test('a reader who scrolls back to the end is followed again', () => {
    const { list, grow } = toolList(10)
    readerScrolls(list, ROW)
    readerScrolls(list, 7 * ROW)
    grow(1)
    followList(list)
    expect(list.scrollTop).toBe(8 * ROW)
  })

  test('a row the reader opened holds the list in place while calls arrive', () => {
    const { list, grow } = toolList(10)
    followList(list)
    readerScrolls(list, 7 * ROW)
    const row = document.createElement('details')
    row.className = 'tool-row'
    row.open = true
    list.append(row)
    grow(1)
    followList(list)
    expect(list.scrollTop).toBe(7 * ROW)
    row.open = false
    followList(list)
    expect(list.scrollTop).toBe(8 * ROW)
  })

  test('a rebuilt reply keeps the reader\'s place, or follows when they were at the end', () => {
    const old = toolList(10)
    readerScrolls(old.list, 2 * ROW)
    const fresh = toolList(11)
    setListState(fresh.reply, listStateOf(old.reply))
    expect(fresh.list.scrollTop).toBe(2 * ROW)
    const following = toolList(10)
    followList(following.list)
    const next = toolList(11)
    setListState(next.reply, listStateOf(following.reply))
    expect(next.list.scrollTop).toBe(8 * ROW)
  })
})
