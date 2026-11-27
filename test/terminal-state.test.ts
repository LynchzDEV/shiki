import { describe, expect, test } from 'bun:test'
import { dragKind, dropCopy, findCount, findKeys, latestLine, sessionSlot, terminalKeys, nextActive, renameValue, restoreTarget, sessionState, splitPlan, dividerPair, statusPill, scrollAction, dragLines, KEY_ROW_BYTES, withCtrl, backToLiveText, liveJump } from '../client/terminal-state'

describe('sessionState', () => {
  test('working within 5 s of output, idle after, ended wins', () => {
    expect(sessionState(10_000, false, 14_999)).toBe('working')
    expect(sessionState(10_000, false, 15_000)).toBe('idle')
    expect(sessionState(null, false, 15_000)).toBe('idle')
    expect(sessionState(14_999, true, 15_000)).toBe('ended')
  })
})

describe('latestLine', () => {
  test('strips ANSI colours, OSC titles and carriage returns, returns the last non-empty line', () => {
    expect(latestLine('\x1b]0;title\x07\x1b[32m✓\x1b[0m done\r\n\n> \x1b[1mecho hi\x1b[0m\r\n   \n')).toBe('> echo hi')
  })
  test('truncates at 80 characters and is empty for no output', () => {
    expect(latestLine('x'.repeat(100)).length).toBe(80)
    expect(latestLine('x'.repeat(100)).endsWith('…')).toBe(true)
    expect(latestLine('')).toBe('')
  })
})

describe('nextActive', () => {
  test('keeps the current terminal when it survives', () => {
    expect(nextActive(['a', 'b', 'c'], 'b', 'c')).toBe('c')
  })
  test('falls to the next, then the previous, then null', () => {
    expect(nextActive(['a', 'b', 'c'], 'b', 'b')).toBe('c')
    expect(nextActive(['a', 'b', 'c'], 'c', 'c')).toBe('b')
    expect(nextActive(['a'], 'a', 'a')).toBeNull()
  })
})

describe('splitPlan', () => {
  test('maps zones to directions and refuses duplicates', () => {
    expect(splitPlan('b', ['a'], 'right')).toEqual({ id: 'b', direction: 'right' })
    expect(splitPlan('b', ['a'], 'bottom')).toEqual({ id: 'b', direction: 'below' })
    expect(splitPlan('a', ['a'], 'right')).toBeNull()
    expect(splitPlan('b', ['a'], null)).toBeNull()
  })
})

describe('dividerPair', () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
  test('a side-by-side divider pairs the panes left and right of it', () => {
    expect(dividerPair(box(400, 0, 404, 800), [box(0, 0, 395, 800), box(409, 0, 1000, 800)])).toEqual({ before: 0, after: 1, axis: 'width' })
  })
  test('a stacked divider pairs the panes above and below it', () => {
    expect(dividerPair(box(0, 300, 1000, 304), [box(0, 309, 1000, 800), box(0, 0, 1000, 295)])).toEqual({ before: 1, after: 0, axis: 'height' })
  })
  test('only panes alongside the divider count, the nearest on each side wins', () => {
    const panes = [box(0, 0, 195, 800), box(205, 0, 395, 395), box(205, 405, 395, 800), box(409, 0, 1000, 800)]
    expect(dividerPair(box(400, 0, 404, 395), panes)).toEqual({ before: 1, after: 3, axis: 'width' })
  })
  test('null when a side has no pane', () => {
    expect(dividerPair(box(400, 0, 404, 800), [box(0, 0, 395, 800)])).toBeNull()
  })
})

describe('renameValue', () => {
  test('trims, caps at 60, and rejects empty or unchanged names', () => {
    expect(renameValue('old', '  new name  ')).toBe('new name')
    expect(renameValue('old', 'x'.repeat(70))).toHaveLength(60)
    expect(renameValue('old', '   ')).toBeNull()
    expect(renameValue('old', 'old')).toBeNull()
  })
})

describe('dragKind', () => {
  test('tells a rail card from files from nothing', () => {
    expect(dragKind(['Files'])).toBe('files')
    expect(dragKind(['text/uri-list', 'text/plain'])).toBe('files')
    expect(dragKind(['text/plain'])).toBe('none')
  })
})

describe('findKeys', () => {
  const key = (key: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }> = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, ...extra })
  test('⌘F opens on a Mac and Ctrl+F elsewhere; Enter / Shift+Enter / Escape act only while open', () => {
    expect(findKeys(key('f', { metaKey: true }), false, true)).toBe('open')
    expect(findKeys(key('F', { ctrlKey: true }), true, false)).toBe('open')
    expect(findKeys(key('Enter'), true, true)).toBe('next')
    expect(findKeys(key('Enter', { shiftKey: true }), true, true)).toBe('prev')
    expect(findKeys(key('Escape'), true, true)).toBe('close')
    expect(findKeys(key('Enter'), false, true)).toBeNull()
    expect(findKeys(key('f'), false, true)).toBeNull()
  })
  test('Ctrl+F stays with the shell on a Mac and ⌘F is not a shortcut elsewhere', () => {
    expect(findKeys(key('f', { ctrlKey: true }), false, true)).toBeNull()
    expect(findKeys(key('f', { metaKey: true }), false, false)).toBeNull()
  })
})

describe('terminalKeys', () => {
  const key = (key: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...extra })
  test('Shift+Enter is a newline, ⌘K clears, ⌘⌫ kills the line, ⌘← / ⌘→ jump to line start / end', () => {
    expect(terminalKeys(key('Enter', { shiftKey: true }))).toBe('newline')
    expect(terminalKeys(key('k', { metaKey: true }))).toBe('clear')
    expect(terminalKeys(key('Backspace', { metaKey: true }))).toBe('kill-line')
    expect(terminalKeys(key('ArrowLeft', { metaKey: true }))).toBe('line-start')
    expect(terminalKeys(key('ArrowRight', { metaKey: true }))).toBe('line-end')
  })
  test('Ctrl+Enter reaches the app as its own key instead of a plain Enter', () => {
    expect(terminalKeys(key('Enter', { ctrlKey: true }))).toBe('send-now')
    expect(terminalKeys(key('Enter', { ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(terminalKeys(key('Enter', { ctrlKey: true, metaKey: true }))).toBeNull()
    expect(terminalKeys(key('Enter', { ctrlKey: true, altKey: true }))).toBeNull()
  })
  test('plain keys, Ctrl and Option combos, and ⌘C / ⌘V stay with the shell and the browser', () => {
    expect(terminalKeys(key('Enter'))).toBeNull()
    expect(terminalKeys(key('Enter', { shiftKey: true, metaKey: true }))).toBeNull()
    expect(terminalKeys(key('k'))).toBeNull()
    expect(terminalKeys(key('k', { ctrlKey: true }))).toBeNull()
    expect(terminalKeys(key('k', { metaKey: true, altKey: true }))).toBeNull()
    expect(terminalKeys(key('ArrowLeft', { altKey: true }))).toBeNull()
    expect(terminalKeys(key('c', { metaKey: true }))).toBeNull()
    expect(terminalKeys(key('v', { metaKey: true }))).toBeNull()
  })
})

describe('sessionSlot', () => {
  const key = (key: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...extra })
  test('⌘1 … ⌘9 pick the first to ninth terminal', () => {
    expect(sessionSlot(key('1'))).toBe(0)
    expect(sessionSlot(key('9'))).toBe(8)
  })
  test('⌘0, bare digits and digits with another modifier are not slots', () => {
    expect(sessionSlot(key('0'))).toBeNull()
    expect(sessionSlot(key('1', { metaKey: false }))).toBeNull()
    expect(sessionSlot(key('1', { shiftKey: true }))).toBeNull()
    expect(sessionSlot(key('1', { altKey: true }))).toBeNull()
    expect(sessionSlot(key('1', { ctrlKey: true }))).toBeNull()
  })
})

describe('dropCopy', () => {
  test('counts files in the overlay title and the toast, singular and plural', () => {
    expect(dropCopy(1)).toEqual({ title: 'Drop to add 1 file', toast: 'Added 1 file' })
    expect(dropCopy(3)).toEqual({ title: 'Drop to add 3 files', toast: 'Added 3 files' })
    expect(dropCopy(0)).toEqual({ title: 'Drop to add files', toast: 'Added files' })
  })
})

describe('findCount', () => {
  test('reads n of m, 0 of m before a match is chosen, and No matches', () => {
    expect(findCount(1, 3, 'a')).toBe('2 of 3')
    expect(findCount(-1, 3, 'a')).toBe('0 of 3')
    expect(findCount(-1, 0, 'a')).toBe('No matches')
    expect(findCount(-1, 0, '')).toBe('')
  })
  test('reads 1000+ once the addon stops counting', () => {
    expect(findCount(4, 1000, 'a')).toBe('5 of 1000+')
    expect(findCount(-1, 1000, 'a')).toBe('0 of 1000+')
  })
})

describe('restoreTarget', () => {
  test('the URL id wins, then the stored id, then the first session', () => {
    expect(restoreTarget('b', 'a', ['a', 'b'])).toBe('b')
    expect(restoreTarget('gone', 'a', ['c', 'a'])).toBe('a')
    expect(restoreTarget('gone', 'gone', ['c', 'a'])).toBe('c')
    expect(restoreTarget(null, null, [])).toBeNull()
  })
})

describe('statusPill', () => {
  test('connected is Live, connecting and ended stay muted, a disconnect offers Reconnect', () => {
    expect(statusPill('Connected · live Claude Code')).toEqual({ kind: 'live', text: 'Live' })
    expect(statusPill('Connecting…')).toEqual({ kind: 'muted', text: 'Connecting…' })
    expect(statusPill('Reconnecting…')).toEqual({ kind: 'muted', text: 'Reconnecting…' })
    expect(statusPill('Disconnected. Reconnect to try again.')).toEqual({ kind: 'down', text: 'Disconnected · Reconnect' })
    expect(statusPill('Session ended.')).toEqual({ kind: 'muted', text: 'Ended' })
  })
})

describe('scrollAction', () => {
  test('the normal buffer scrolls xterm itself, up is negative', () => {
    expect(scrollAction(false, 'up', 3)).toEqual({ kind: 'lines', amount: -3 })
    expect(scrollAction(false, 'down', 3)).toEqual({ kind: 'lines', amount: 3 })
  })
  test('an app with mouse tracking owns its scroll, so it gets wheel events', () => {
    expect(scrollAction(true, 'up', 2)).toEqual({ kind: 'wheel', deltaY: -2 })
    expect(scrollAction(true, 'down', 2)).toEqual({ kind: 'wheel', deltaY: 2 })
  })
  test('zero or negative line counts never flip the direction', () => {
    expect(scrollAction(false, 'down', 0)).toEqual({ kind: 'lines', amount: 0 })
    expect(scrollAction(true, 'up', -4)).toEqual({ kind: 'wheel', deltaY: 0 })
  })
})

describe('dragLines', () => {
  test('whole cells become lines and the remainder carries to the next move', () => {
    expect(dragLines(35, 15)).toEqual({ lines: 2, rest: 5 })
    expect(dragLines(-35, 15)).toEqual({ lines: -2, rest: -5 })
  })
  test('less than a cell scrolls nothing yet', () => {
    expect(dragLines(14, 15)).toEqual({ lines: 0, rest: 14 })
  })
  test('an unmeasured terminal (zero cell height) scrolls nothing and drops the drag', () => {
    expect(dragLines(80, 0)).toEqual({ lines: 0, rest: 0 })
  })
})

describe('KEY_ROW_BYTES', () => {
  test('each key in the phone key row sends the byte a hardware key would', () => {
    expect(KEY_ROW_BYTES).toEqual({ esc: '\x1b', tab: '\t', 'ctrl-c': '\x03', left: '\x1b[D', right: '\x1b[C', enter: '\r' })
  })
})

describe('withCtrl', () => {
  test('letters of either case become their control byte', () => {
    expect(withCtrl('c')).toBe('\x03')
    expect(withCtrl('C')).toBe('\x03')
    expect(withCtrl('a')).toBe('\x01')
    expect(withCtrl('z')).toBe('\x1a')
  })
  test('the punctuation a terminal maps with Ctrl', () => {
    expect(withCtrl('[')).toBe('\x1b')
    expect(withCtrl('\\')).toBe('\x1c')
    expect(withCtrl(']')).toBe('\x1d')
    expect(withCtrl('^')).toBe('\x1e')
    expect(withCtrl('_')).toBe('\x1f')
    expect(withCtrl('@')).toBe('\x00')
    expect(withCtrl(' ')).toBe('\x00')
  })
  test('anything else is left for the caller to send unchanged', () => {
    for (const other of ['1', '?', 'é', '', 'ab', '\x1b[A']) expect(withCtrl(other)).toBeNull()
  })
})

describe('backToLiveText', () => {
  test('counts new lines, singular for one, none when nothing arrived', () => {
    expect(backToLiveText(38)).toBe('↓ Back to live · 38 new lines')
    expect(backToLiveText(1)).toBe('↓ Back to live · 1 new line')
    expect(backToLiveText(0)).toBe('↓ Back to live')
  })
})

describe('liveJump', () => {
  test('at the bottom there is no anchor and nothing to count', () => {
    expect(liveJump(91, 91, null)).toEqual({ anchor: null, newLines: 0 })
    expect(liveJump(91, 91, 80)).toEqual({ anchor: null, newLines: 0 })
  })
  test('scrolling up anchors at the current bottom', () => {
    expect(liveJump(60, 91, null)).toEqual({ anchor: 91, newLines: 0 })
  })
  test('output while scrolled up counts from the anchor', () => {
    expect(liveJump(60, 129, 91)).toEqual({ anchor: 91, newLines: 38 })
  })
  test('a cleared buffer below the anchor never counts negative', () => {
    expect(liveJump(0, 10, 91)).toEqual({ anchor: 91, newLines: 0 })
  })
})
