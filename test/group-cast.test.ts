import { afterAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('')
Object.assign(globalThis, { window, document: window.document })
const { answeringLine, castElement, castFaces, castSubline } = await import('../client/group-cast')
afterAll(() => { window.close(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })

const NOW = Date.UTC(2026, 10, 28, 12)
const bot = (id: string, name: string, kind: string, palette: string, awake = true) => ({ id, name, look: { kind, palette }, awake })
const BOTS = [bot('m', 'Market research', 'kumo', 'sky'), bot('b', 'Biz grill bot', 'kitsune', 'peach'), bot('s', 'Super Dev', 'hoshi', 'lilac')]
const cast = (input: Partial<Parameters<typeof castElement>[0]> = {}): HTMLElement => castElement({ bots: BOTS, answering: [], lastSpeaker: null, lastAnsweredAt: null, now: NOW, phone: false, canAdd: false, ...input })
const box = (element: HTMLElement, id: string): HTMLElement => element.querySelector<HTMLElement>(`.cast-bot[data-bot="${id}"] .cast-box`)!
const spiritOf = (element: HTMLElement, id: string): Element => box(element, id).querySelector('shiki-spirit')!
const NAMES = { 'u-2': 'Mai', 'u-5': 'Lena', 'u-4': 'Ken' }

describe('castSubline', () => {
  test('the sub-line counts bots and names people, the viewer first', () => {
    expect(castSubline(3, ['u-2', 'u-5'], 'u-2', NAMES, false)).toBe('Group · 3 bots · you and Lena')
    expect(castSubline(3, ['u-5', 'u-2', 'u-4'], 'u-2', NAMES, false)).toBe('Group · 3 bots · you, Lena and Ken')
    expect(castSubline(3, ['u-2', 'u-5'], 'u-1', NAMES, false)).toBe('Group · 3 bots · Mai and Lena')
    expect(castSubline(3, [], null, {}, true)).toBe('Group · 3 bots · you')
  })

  test('one bot and one person read in the singular, and full names shorten to the first name', () => {
    expect(castSubline(1, ['u-2'], 'u-2', NAMES, false)).toBe('Group · 1 bot · you')
    expect(castSubline(2, ['u-2', 'u-9'], 'u-1', { 'u-2': 'Mai Tanaka', 'u-9': 'Lena Weber' }, false)).toBe('Group · 2 bots · Mai and Lena')
  })
})

describe('castElement', () => {
  test('the answering bot is 56px with the accent ring', () => {
    const element = cast({ answering: ['b'] })
    expect(box(element, 'b').style.width).toBe('56px')
    expect(box(element, 'b').style.height).toBe('56px')
    expect(box(element, 'b').style.boxShadow).toContain('0 0 0 2px var(--accent)')
    expect([box(element, 'b').style.getPropertyValue('--k'), box(element, 'b').style.getPropertyValue('--tone')]).toEqual(['40%', 'var(--tone-peach)'])
    expect([spiritOf(element, 'b').getAttribute('size'), spiritOf(element, 'b').getAttribute('state')]).toEqual(['50', 'talking'])
    for (const id of ['m', 's']) {
      expect(box(element, id).style.width).toBe('44px')
      expect(box(element, id).style.boxShadow).toBe('var(--raised)')
      expect(box(element, id).style.getPropertyValue('--k')).toBe('24%')
      expect(spiritOf(element, id).getAttribute('size')).toBe('38')
    }
  })

  test('bots answering at once are all big and all say Writing an answer', () => {
    const element = cast({ answering: ['m', 'b'] })
    for (const id of ['m', 'b']) {
      expect(box(element, id).style.width).toBe('56px')
      expect(element.querySelector<HTMLElement>(`.cast-bot[data-bot="${id}"]`)!.title).toBe('Writing an answer')
    }
    expect(box(element, 's').style.width).toBe('44px')
  })

  test('phone sizes are 48 and 38 and names are hidden', () => {
    const element = cast({ answering: ['b'], phone: true })
    expect([box(element, 'b').style.width, box(element, 'm').style.width]).toEqual(['48px', '38px'])
    expect([spiritOf(element, 'b').getAttribute('size'), spiritOf(element, 'm').getAttribute('size')]).toEqual(['42', '32'])
    expect(element.querySelectorAll('.cast-name')).toHaveLength(0)
  })

  test('names sit under the spirits on desktop, the answering one stronger', () => {
    const element = cast({ answering: ['b'] })
    expect([...element.querySelectorAll('.cast-name')].map(name => name.textContent)).toEqual(['Market research', 'Biz grill bot', 'Super Dev'])
    expect(element.querySelector('.cast-bot[data-bot="b"]')!.hasAttribute('data-on')).toBe(true)
    expect(element.querySelector('.cast-bot[data-bot="m"]')!.hasAttribute('data-on')).toBe(false)
  })

  test('the newest finished speaker is happy and asleep bots sleep', () => {
    const element = castElement({ bots: [BOTS[0]!, BOTS[1]!, { ...BOTS[2]!, awake: false }], answering: [], lastSpeaker: 'm', lastAnsweredAt: NOW - 60_000, now: NOW, phone: false, canAdd: false })
    expect([spiritOf(element, 'm'), spiritOf(element, 'b'), spiritOf(element, 's')].map(spirit => spirit.getAttribute('state'))).toEqual(['happy', 'idle', 'sleep'])
  })

  test('cast boxes carry their doing and track', () => {
    const element = castElement({ bots: [BOTS[0]!, BOTS[1]!, { ...BOTS[2]!, awake: false }], answering: ['b'], lastSpeaker: 'm', lastAnsweredAt: NOW - 60_000, now: NOW, phone: false, canAdd: false })
    expect([...element.querySelectorAll<HTMLElement>('.cast-bot')].map(wrap => wrap.title)).toEqual(['Answered 1 min ago', 'Writing an answer', 'Not available'])
    expect([...element.querySelectorAll('shiki-spirit')].map(spirit => spirit.getAttribute('track'))).toEqual(['1', '1', '1'])
  })

  test('the answered time reads whole minutes, at least one, and hours from an hour on', () => {
    const doing = (ago: number): string => cast({ lastSpeaker: 'm', lastAnsweredAt: NOW - ago }).querySelector<HTMLElement>('.cast-bot[data-bot="m"]')!.title
    expect([doing(5_000), doing(59 * 60_000), doing(60 * 60_000), doing(3 * 60 * 60_000 + 59 * 60_000)]).toEqual(['Answered 1 min ago', 'Answered 59 min ago', 'Answered 1 h ago', 'Answered 3 h ago'])
    expect(cast().querySelector<HTMLElement>('.cast-bot')!.title).toBe('Idle')
  })

  test('Add bot shows for the owner on desktop when a bot can be added', () => {
    const add = cast({ canAdd: true }).querySelectorAll<HTMLElement>('.cast-add')
    expect(add).toHaveLength(1)
    expect(add[0]!.textContent).toBe('Add bot')
    expect(add[0]!.tagName).toBe('BUTTON')
    expect(add[0]!.querySelector<HTMLElement>('.cast-box')!.style.width).toBe('')
    expect(cast({ canAdd: false }).querySelector('.cast-add')).toBeNull()
    expect(cast({ canAdd: true, phone: true }).querySelector('.cast-add')).toBeNull()
  })
})

describe('the compact group faces and answering line', () => {
  test('the faces are the first three bots, the answering one marked, as overlapping 24px spirits', () => {
    const faces = castFaces([...BOTS, bot('x', 'Extra', 'mochi', 'mint')], ['b'])
    expect(faces.className).toBe('cast-faces')
    expect([...faces.querySelectorAll<HTMLElement>('.cast-face')].map(face => [face.dataset.bot, face.hasAttribute('data-on'), face.querySelector('shiki-spirit')!.getAttribute('size')])).toEqual([['m', false, '20'], ['b', true, '20'], ['s', false, '20']])
    expect(faces.getAttribute('aria-hidden')).toBe('true')
  })

  test('the line names whoever is answering, and is null when nobody is', () => {
    expect(answeringLine(BOTS, [])).toBeNull()
    expect(answeringLine(BOTS, ['b'])).toBe('Biz grill bot is answering…')
    expect(answeringLine(BOTS, ['m', 's'])).toBe('Market research and Super Dev are answering…')
    expect(answeringLine(BOTS, ['gone'])).toBeNull()
  })
})
