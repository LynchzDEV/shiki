import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { main, VERSION, type MainDeps } from '../cli/shiki'

let configDir: string
let cwd: string

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), 'mc-cli-pages-config-'))
  cwd = await mkdtemp(join(tmpdir(), 'mc-cli-pages-cwd-'))
})

afterEach(async () => {
  await rm(configDir, { recursive: true, force: true })
  await rm(cwd, { recursive: true, force: true })
})

type Call = { method: string; path: string; search: URLSearchParams }

const HTML = '<title>Sales board</title>\n'
const version = (v: number, overrides: Record<string, unknown> = {}) => ({ id: v === 1 ? 'c1.1' : `t${v}.1`, v, turn: v === 1 ? 'c1' : `t${v}`, at: Date.now() - 60_000, title: 'Sales board', mode: 'auto', strict: false, ...overrides })
const ROW = { id: 'c1.1', title: 'Sales board', chat: { id: 'c1', title: 'Q3 planning' }, updatedAt: Date.now() - 60_000, versions: [version(1), version(2), version(3)] }
const LIST = { pages: [ROW], total: 1, indexing: false }

function shown(v = 3, overrides: Record<string, unknown> = {}) {
  return { page: ROW, version: version(v, overrides), html: HTML }
}

function harness(reply: (call: Call) => Response) {
  const calls: Call[] = []
  let out = ''
  let err = ''
  const deps: MainDeps = {
    fetch: async (request) => {
      const url = new URL(request.url)
      const call = { method: request.method, path: url.pathname, search: url.searchParams }
      calls.push(call)
      return reply(call)
    },
    stdout: (chunk) => { out += chunk },
    stderr: (chunk) => { err += chunk },
    env: { SKD_CONFIG_DIR: configDir },
    cwd,
  }
  return { deps, calls, out: () => out, err: () => err }
}

describe('shiki pages', () => {
  test('lists id, title, chat, versions and when it changed', async () => {
    const h = harness(() => Response.json(LIST))
    expect(await main(['pages'], h.deps)).toBe(0)
    expect(h.calls[0]!.path).toBe('/api/pages')
    expect(h.calls[0]!.search.get('limit')).toBe('50')
    const [head, row] = h.out().split('\n')
    expect(head).toMatch(/^ID\s+TITLE\s+CHAT\s+VERSIONS\s+UPDATED$/)
    for (const part of ['c1.1', 'Sales board', 'Q3 planning', '3']) expect(row).toContain(part)
    expect(h.err()).toBe('')
  })

  test('passes search, limit and offset', async () => {
    const h = harness(() => Response.json(LIST))
    expect(await main(['pages', 'list', '--search', 'sales', '--limit', '5', '--offset', '5'], h.deps)).toBe(0)
    const search = h.calls[0]!.search
    expect([search.get('q'), search.get('limit'), search.get('offset')]).toEqual(['sales', '5', '5'])
  })

  test('passes bot and group, with shiki meaning the built-in bot', async () => {
    const h = harness(() => Response.json(LIST))
    expect(await main(['pages', '--bot', 'shiki'], h.deps)).toBe(0)
    expect(await main(['pages', '--bot', 'ana'], h.deps)).toBe(0)
    expect(await main(['pages', '--group', 'g1'], h.deps)).toBe(0)
    expect(h.calls.map((call) => [call.search.get('bot'), call.search.get('group')])).toEqual([['shikidan', null], ['ana', null], [null, 'g1']])
  })

  test('refuses a limit that is not a whole number', async () => {
    const h = harness(() => Response.json(LIST))
    expect(await main(['pages', '--limit', 'x'], h.deps)).toBe(2)
    expect(h.err()).toContain('--limit must be a whole number')
    expect(h.calls).toEqual([])
  })

  test('says how to see more when there are more pages', async () => {
    const h = harness(() => Response.json({ pages: Array.from({ length: 50 }, (_, index) => ({ ...ROW, id: `p${index}.1` })), total: 51, indexing: false }))
    expect(await main(['pages'], h.deps)).toBe(0)
    expect(h.err()).toBe('Showing 1-50 of 51; use --offset 50 for more.\n')
  })

  test('says ids may shift while older chats are still being indexed', async () => {
    const h = harness(() => Response.json({ ...LIST, indexing: true }))
    expect(await main(['pages'], h.deps)).toBe(0)
    expect(h.err()).toBe('Still looking through older chats; ids and version numbers may shift until it finishes. Run again soon for the full list.\n')
  })

  test('says so when there are no pages', async () => {
    const h = harness(() => Response.json({ pages: [], total: 0, indexing: false }))
    expect(await main(['pages'], h.deps)).toBe(0)
    expect(h.out()).toBe('No pages yet.\n')
  })
})

describe('shiki pages show', () => {
  test('prints the page facts, a blank line, then the html exactly', async () => {
    const h = harness(() => Response.json(shown()))
    expect(await main(['pages', 'show', 'c1.1'], h.deps)).toBe(0)
    expect(h.calls[0]!.path).toBe('/api/pages/c1.1')
    for (const part of ['Sales board', 'v3 of 3', 'Q3 planning (c1)', 'runs at once']) expect(h.out()).toContain(part)
    expect(h.out().endsWith(`\n\n${HTML}`)).toBe(true)
  })

  test('names the preview mode', async () => {
    const click = harness(() => Response.json(shown(3, { mode: 'click' })))
    await main(['pages', 'show', 'c1.1'], click.deps)
    expect(click.out()).toContain('needs Run preview')
    const strict = harness(() => Response.json(shown(3, { strict: true })))
    await main(['pages', 'show', 'c1.1'], strict.deps)
    expect(strict.out()).toContain('strict: no scripts or network')
  })

  test("shows the version's own title", async () => {
    const h = harness(() => Response.json(shown(2, { title: 'Sales board v2' })))
    await main(['pages', 'show', 'c1.1', '--page-version', '2'], h.deps)
    expect(h.out()).toContain('title: Sales board v2')
    expect(h.calls[0]!.search.get('v')).toBe('2')
  })

  test('--version after a pages command still prints the shiki version', async () => {
    const h = harness(() => Response.json(shown()))
    expect(await main(['pages', 'show', 'c1.1', '--version'], h.deps)).toBe(0)
    expect(h.out()).toBe(`shiki ${VERSION}\n`)
    expect(h.calls).toEqual([])
  })

  test('--json prints the server json', async () => {
    const body = shown()
    const h = harness(() => Response.json(body))
    expect(await main(['pages', 'show', 'c1.1', '--json'], h.deps)).toBe(0)
    expect(h.out()).toBe(`${JSON.stringify(body)}\n`)
  })

  test('shows the server refusal', async () => {
    const h = harness(() => Response.json({ error: 'page not found' }, { status: 404 }))
    expect(await main(['pages', 'show', 'nope.1'], h.deps)).toBe(1)
    expect(h.err()).toContain('page not found')
  })
})

describe('shiki pages save', () => {
  test('writes the html to a file named after the title', async () => {
    const h = harness(() => Response.json(shown()))
    expect(await main(['pages', 'save', 'c1.1'], h.deps)).toBe(0)
    expect(await readFile(join(cwd, 'sales-board.html'), 'utf8')).toBe(HTML)
    expect(h.out()).toBe('Saved sales-board.html.\n')
  })

  test("names the file after the chosen version's title", async () => {
    const h = harness(() => Response.json(shown(2, { title: 'Sales board v2' })))
    expect(await main(['pages', 'save', 'c1.1', '--page-version', '2'], h.deps)).toBe(0)
    expect(await readFile(join(cwd, 'sales-board-v2.html'), 'utf8')).toBe(HTML)
  })

  test('writes to the file given', async () => {
    const h = harness(() => Response.json(shown()))
    expect(await main(['pages', 'save', 'c1.1', 'out.html'], h.deps)).toBe(0)
    expect(await readFile(join(cwd, 'out.html'), 'utf8')).toBe(HTML)
  })

  test('never overwrites a file', async () => {
    await writeFile(join(cwd, 'out.html'), 'mine')
    const h = harness(() => Response.json(shown()))
    expect(await main(['pages', 'save', 'c1.1', 'out.html'], h.deps)).toBe(1)
    expect(h.err()).toContain('out.html already exists; give another file name.')
    expect(await readFile(join(cwd, 'out.html'), 'utf8')).toBe('mine')
  })
})

describe('man page', () => {
  test('documents the three commands and the index file', async () => {
    const man = await readFile(join(import.meta.dir, '..', 'man', 'shiki.1'), 'utf8')
    const lines = man.split('\n').filter((line) => /^\.(B|BI|BR) /.test(line))
    for (const command of ['shiki pages', 'shiki pages show', 'shiki pages save']) {
      expect(lines.some((line) => line.replace(/\\-/g, '-').includes(`"${command}`) || line.replace(/\\-/g, '-').includes(` ${command}`))).toBe(true)
    }
    expect(man).toContain('pages\\-index.json')
  })
})
