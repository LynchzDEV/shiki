import { afterAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('')
Object.assign(globalThis, { window, document: window.document })
const { HTML_PREVIEW_CSP, STRICT_PREVIEW_CSP, renderMarkdown } = await import('../client/markdown')
afterAll(() => { window.close(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })

function render(source: string): HTMLElement {
  const host = document.createElement('div')
  host.append(renderMarkdown(source))
  return host
}

describe('renderMarkdown', () => {
  test('fences, headings, lists, quotes and paragraphs keep their classes in order', () => {
    const host = render(['# Plan', 'First line', 'second line', '', '- one', '- two', '', '1. a', '2. b', '', '> note', '', '```ts', 'const x = 1', '```', '', 'tail'].join('\n'))
    expect([...host.children].map((node) => `${node.tagName.toLowerCase()}.${node.className}`)).toEqual([
      'h1.md-heading md-h1', 'p.md-para', 'ul.md-list', 'ol.md-list', 'blockquote.md-quote', 'div.code-card', 'p.md-para',
    ])
    expect([...host.querySelectorAll('ul.md-list li')].map((li) => li.textContent)).toEqual(['one', 'two'])
    expect([...host.querySelectorAll('ol.md-list li')].map((li) => li.textContent)).toEqual(['a', 'b'])
    const pre = host.querySelector<HTMLElement>('pre.md-code')!
    expect(pre.dataset.lang).toBe('ts')
    expect(pre.querySelector('code')!.textContent).toBe('const x = 1\n')
  })

  test('a fenced code block gets a code card with its language and a copy button', () => {
    const host = render('```ts\nconst x = 1\n```')
    const card = host.querySelector<HTMLElement>('.code-card')!
    expect(card.querySelector<HTMLElement>('.code-head .code-lang')!.textContent).toBe('ts')
    const button = card.querySelector<HTMLButtonElement>('.code-head .copy-button')!
    expect(button.type).toBe('button')
    expect(card.querySelector('pre.md-code')!.querySelector('code')!.textContent).toBe('const x = 1\n')
  })

  test('a fence without a language labels itself text', () => {
    expect(render('```\nplain\n```').querySelector<HTMLElement>('.code-lang')!.textContent).toBe('text')
  })

  test('html inside a fence stays text inside the code card', () => {
    const code = render('```\n<script>alert(1)</script>\n```').querySelector('.code-card code')!
    expect(code.textContent).toContain('<script>alert(1)</script>')
    expect(code.querySelector('script')).toBeNull()
  })

  test('deep headings cap at md-h3 and an empty source renders nothing', () => {
    expect(render('#### deep').querySelector('h4')!.className).toBe('md-heading md-h3')
    expect(render('').childNodes.length).toBe(0)
  })

  test('links open in a new tab with a safe rel', () => {
    const link = render('[a](http://x.dev)').querySelector('a.md-link')!
    expect(link.getAttribute('href')).toBe('http://x.dev')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  test('gfm tables and strikethrough render', () => {
    const host = render(['| a | b |', '| - | - |', '| 1 | 2 |', '', '~~gone~~'].join('\n'))
    expect(host.querySelectorAll('table.md-table th').length).toBe(2)
    expect(host.querySelector('del')!.textContent).toBe('gone')
  })

  test('raw html is sanitized', () => {
    const host = render('<img src=x onerror=alert(1)>')
    expect(host.innerHTML).not.toContain('onerror')
  })

  test('model html cannot set element ids that hijack page templates', () => {
    expect(render('<p id="assistant-row">x</p>').querySelector('[id]')).toBeNull()
  })

  test('model html cannot style elements', () => {
    expect(render('<div style="position:fixed">x</div>').querySelector('[style]')).toBeNull()
  })

  test('model html cannot render forms or inputs', () => {
    const host = render('<form action="https://evil.test"><input></form>')
    expect(host.querySelector('form')).toBeNull()
    expect(host.querySelector('input')).toBeNull()
  })

  test('markdown images do not load', () => {
    expect(render('![t](https://evil.test/p.png)').querySelector('img')).toBeNull()
  })
})

describe('HTML previews in finished replies', () => {
  const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'">`
  const page = '<!doctype html><h1>Sales</h1><script>document.title = "x"</script>'
  const preview = (source: string): HTMLElement => {
    const host = document.createElement('div')
    host.append(renderMarkdown(source, { htmlPreview: 'auto' }))
    return host
  }

  test('an html block becomes a locked sandboxed frame whose page starts with the CSP, in a code card headed HTML', () => {
    const card = preview(`Here:\n\n\`\`\`html\n${page}\n\`\`\``).querySelector<HTMLElement>('.code-card')!
    const frame = card.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(frame.getAttribute('loading')).toBe('lazy')
    expect(HTML_PREVIEW_CSP).toBe(CSP)
    expect(frame.srcdoc).toBe(`<!doctype html>${CSP}${page}\n`)
    expect(frame.hidden).toBe(false)
    expect(card.querySelector<HTMLElement>('pre.md-code')!.hidden).toBe(true)
    expect(card.querySelector('.code-lang')!.textContent).toBe('HTML')
    expect([...card.querySelectorAll('.code-head button')].map(button => button.textContent)).toEqual(['Code', 'Copy'])
  })

  test('the Code toggle swaps the preview and the source, and says which one shows', () => {
    const card = preview(`\`\`\`html\n${page}\n\`\`\``).querySelector<HTMLElement>('.code-card')!
    const toggle = card.querySelector<HTMLButtonElement>('.code-toggle')!
    const frame = card.querySelector<HTMLElement>('.html-frame')!
    const pre = card.querySelector<HTMLElement>('pre.md-code')!
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    toggle.click()
    expect([toggle.getAttribute('aria-pressed'), frame.hidden, pre.hidden]).toEqual(['true', true, false])
    toggle.click()
    expect([toggle.getAttribute('aria-pressed'), frame.hidden, pre.hidden]).toEqual(['false', false, true])
  })

  test('a strict turn’s html block has no network or scripts, and opens on Code', () => {
    for (const mode of ['auto', 'click'] as const) {
      const host = document.createElement('div')
      host.append(renderMarkdown('```html\n<p>hi</p>\n```', { htmlPreview: mode, strict: true }))
      const frame = host.querySelector('iframe')!
      expect(STRICT_PREVIEW_CSP).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:")
      expect(frame.srcdoc.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${STRICT_PREVIEW_CSP}">`)).toBe(true)
      expect(frame.srcdoc).toContain('img-src data: blob:')
      expect(frame.srcdoc).not.toContain('https:')
      expect(frame.getAttribute('sandbox')).toBe('')
      expect(host.querySelector('.preview-run')).toBeNull()
      const toggle = host.querySelector<HTMLButtonElement>('.code-toggle')!
      expect([toggle.getAttribute('aria-pressed'), host.querySelector<HTMLElement>('.html-frame')!.hidden, host.querySelector<HTMLElement>('pre.md-code')!.hidden]).toEqual(['true', true, false])
      toggle.click()
      expect([toggle.getAttribute('aria-pressed'), host.querySelector<HTMLElement>('.html-frame')!.hidden]).toEqual(['false', false])
    }
    const loose = document.createElement('div')
    loose.append(renderMarkdown('```html\n<p>hi</p>\n```', { htmlPreview: 'auto' }))
    expect(loose.querySelector('iframe')!.srcdoc).toContain(HTML_PREVIEW_CSP)
    expect(loose.querySelector('.code-toggle')!.getAttribute('aria-pressed')).toBe('false')
  })

  test('other languages stay code cards, and without the option an html block does too', () => {
    expect(preview('```svg\n<svg></svg>\n```').querySelector('iframe')).toBeNull()
    expect(preview('```js\nalert(1)\n```').querySelector('.code-card pre')).not.toBeNull()
    const plain = render(`\`\`\`html\n${page}\n\`\`\``)
    expect(plain.querySelector('iframe')).toBeNull()
    expect(plain.querySelector('.code-lang')!.textContent).toBe('html')
  })

  test('on click, an html block is a code card with Run preview, which renders this block\'s preview once', () => {
    const host = document.createElement('div')
    host.append(renderMarkdown(`\`\`\`html\n${page}\n\`\`\`\n\n\`\`\`html\n<p>two</p>\n\`\`\``, { htmlPreview: 'click' }))
    const [first, second] = [...host.querySelectorAll<HTMLElement>('.code-card')]
    expect(host.querySelector('iframe')).toBeNull()
    expect(first!.querySelector<HTMLElement>('pre.md-code')!.hidden).toBe(false)
    const run = first!.querySelector<HTMLButtonElement>('.code-head .preview-run')!
    expect([run.textContent, run.classList.contains('text-button')]).toEqual(['Run preview', true])
    document.body.append(host)
    run.focus()
    run.click()
    expect(document.activeElement).toBe(first!.querySelector('.code-toggle'))
    host.remove()
    expect(host.querySelectorAll('iframe')).toHaveLength(1)
    const frame = first!.querySelector('iframe')!
    expect([frame.getAttribute('sandbox'), frame.srcdoc]).toEqual(['allow-scripts', `<!doctype html>${CSP}${page}\n`])
    expect([...first!.querySelectorAll('.code-head button')].map(button => button.textContent)).toEqual(['Code', 'Copy'])
    expect(second!.querySelector('.preview-run')).not.toBeNull()
  })

  test('raw HTML in the reply text itself still never becomes a frame', () => {
    expect(preview('<iframe srcdoc="<script>alert(1)</script>"></iframe> hi').querySelector('iframe')).toBeNull()
  })
})
