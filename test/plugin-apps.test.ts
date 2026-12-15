import { describe, expect, test } from 'bun:test'

import { chatPluginButtons, livesInBotChat } from '../client/plugin-apps'

const computer = { id: 'computer', name: 'Computer', enabled: true, screen: 'plugin/screen.ts' }

describe('plugin buttons in a bot chat', () => {
  test('a plugin switched on for the bot, enabled and with a screen, gets a button', () => {
    expect(chatPluginButtons(['slack', 'plugin:computer'], [computer])).toEqual([{ id: 'computer', name: 'Computer' }])
  })

  test('no button for a plugin the bot does not use, a disabled one, or one with no screen', () => {
    const board = { id: 'board', name: 'Board', enabled: true, screen: 'screen.ts' }
    expect(chatPluginButtons(['slack'], [computer, board])).toEqual([])
    expect(chatPluginButtons(['plugin:computer'], [{ ...computer, enabled: false }])).toEqual([])
    expect(chatPluginButtons(['plugin:computer'], [{ id: 'computer', name: 'Computer', enabled: true }])).toEqual([])
  })

  test('a plugin with no name shows its id, and an icon is kept', () => {
    expect(chatPluginButtons(['plugin:computer'], [{ id: 'computer', enabled: true, screen: 's.ts', icon: 'icon.svg' }])).toEqual([{ id: 'computer', name: 'computer', icon: 'icon.svg' }])
  })

  test('junk in the feeds shows nothing', () => {
    expect(chatPluginButtons(undefined, [computer])).toEqual([])
    expect(chatPluginButtons(['plugin:computer'], [null, 'x', { id: 7 }])).toEqual([])
  })
})

describe('the sidebar Plugins row', () => {
  test('a plugin a bot has switched on lives in that bot\'s chat, not the sidebar', () => {
    expect(livesInBotChat({ id: 'computer' }, [{ apps: ['plugin:computer'] }])).toBe(true)
  })

  test('a plugin no bot uses keeps its sidebar row', () => {
    expect(livesInBotChat({ id: 'computer' }, [{ apps: ['slack'] }, { apps: undefined }, {}])).toBe(false)
  })

  test('a queue source keeps its row so its queue items stay under it', () => {
    expect(livesInBotChat({ id: 'board', queueSource: true }, [{ apps: ['plugin:board'] }])).toBe(false)
  })
})
