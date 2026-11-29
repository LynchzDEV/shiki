import { afterAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'

const { window } = new JSDOM('')
Object.assign(globalThis, { window, document: window.document })
const { renderMarkdown } = await import('../client/markdown')
const { htmlBlocks, pageFileName, pageTitle, titleKey } = await import('../server/html-pages')
afterAll(() => { window.close(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })

const ORDERED = 'Intro\n\n```html\n<title>A</title>\n```\n\n```js\nx\n```\n\n- item\n\n  ```html\n  <p>b</p>\n  ```\n\n> ```html\n> <p>q</p>\n> ```\n'

function within(budgetMs: number, run: () => unknown): unknown {
  const start = performance.now()
  const result = run()
  expect(performance.now() - start).toBeLessThan(budgetMs)
  return result
}

describe('htmlBlocks', () => {
  test('numbers html blocks in order, including ones nested in lists and quotes', () => {
    expect(htmlBlocks(ORDERED, true)).toEqual([{ n: 1, html: '<title>A</title>\n' }, { n: 2, html: '<p>b</p>\n' }, { n: 3, html: '<p>q</p>\n' }])
  })

  test('a stopped turn counts only closed fences', () => {
    expect(htmlBlocks('```html\n<p>a</p>\n```\n', false)).toHaveLength(1)
    expect(htmlBlocks('```html\n<p>a</p>\n`````\n', false)).toHaveLength(1)
    expect(htmlBlocks('```html\n<p>a</p>\n   ```', false)).toHaveLength(1)
    expect(htmlBlocks('~~~html\n<p>t</p>\n~~~', false)).toEqual([{ n: 1, html: '<p>t</p>\n' }])
    expect(htmlBlocks('```html\n<p>a</p>\n```\t\n', false)).toEqual([])
    expect(htmlBlocks('```html\n<p>a</p>```', false)).toEqual([])
    expect(htmlBlocks('```html\n<p>cut', false)).toEqual([])
  })

  test('a turn that ended normally counts its unclosed blocks too', () => {
    expect(htmlBlocks('```html\n<p>cut', true)).toEqual([{ n: 1, html: '<p>cut\n' }])
    expect(htmlBlocks('> ```html\n> <p>q</p>\n\nafter', true)).toEqual([{ n: 1, html: '<p>q</p>\n' }])
    expect(htmlBlocks('> ```html\n> <p>q</p>\n\nafter', false)).toEqual([])
    expect(htmlBlocks('```html\n<p>1</p>\n```\n\n```html\n<p>2', true)).toHaveLength(2)
    expect(htmlBlocks('```html\n<p>1</p>\n```\n\n```html\n<p>2', false)).toEqual([{ n: 1, html: '<p>1</p>\n' }])
  })

  test('only a first info word of exactly html counts', () => {
    expect(htmlBlocks('```html title=x\n<p>x</p>\n```', true)).toHaveLength(1)
    expect(htmlBlocks('```HTML\n<p>x</p>\n```', true)).toEqual([])
    expect(htmlBlocks('```html5\n<p>x</p>\n```', true)).toEqual([])
  })

  test('blank blocks and raw html are not pages', () => {
    expect(htmlBlocks('```html\n```', true)).toEqual([])
    expect(htmlBlocks('```html\n   \n```', true)).toEqual([])
    expect(htmlBlocks('<iframe srcdoc="x"></iframe> hi', true)).toEqual([])
  })

  test('CRLF text reads as LF', () => {
    expect(htmlBlocks('```html\r\n<p>r</p>\r\n```', true)).toEqual([{ n: 1, html: '<p>r</p>\n' }])
  })

  test('finds the same html the chat card shows', () => {
    const samples = [
      ORDERED,
      '```html\n<p>a</p>\n```\n', '```html\n<p>a</p>\n`````\n', '```html\n<p>a</p>\n   ```', '~~~html\n<p>t</p>\n~~~',
      '```html\n<p>a</p>\n```\t\n', '```html\n<p>a</p>```', '```html\n<p>cut', '> ```html\n> <p>q</p>\n\nafter',
      '```html\n<p>1</p>\n```\n\n```html\n<p>2', '```html title=x\n<p>x</p>\n```', '```HTML\n<p>x</p>\n```', '```html5\n<p>x</p>\n```',
      '<iframe srcdoc="x"></iframe> hi', '```html\r\n<p>r</p>\r\n```',
    ]
    for (const sample of samples) {
      const host = document.createElement('div')
      host.append(renderMarkdown(sample, { htmlPreview: 'click' }))
      const shown = [...host.querySelectorAll('.code-card')]
        .filter((card) => card.querySelector('.preview-run') !== null)
        .map((card) => card.querySelector('pre code')!.textContent)
      expect(htmlBlocks(sample, true).map((block) => block.html)).toEqual(shown)
    }
  })

  test('stays fast on adversarial text', () => {
    expect(within(200, () => htmlBlocks('*a'.repeat(50000), true))).toEqual([])
    expect(within(200, () => htmlBlocks('```html\n' + '<'.repeat(200000) + '\n```', false))).toHaveLength(1)
  })
})

describe('pageTitle', () => {
  test('reads the title, else the first h1, cleaned', () => {
    expect(pageTitle('<!doctype html><title>Q3 sales</title><h1>Other</h1>')).toBe('Q3 sales')
    expect(pageTitle('<TITLE data-x="1"> Q3 &amp; Q4\n board </TITLE >')).toBe('Q3 & Q4 board')
    expect(pageTitle('<title> </title><h1 class="big">Sales <em>board</em></h1>')).toBe('Sales board')
    expect(pageTitle('<p>no heading</p>')).toBeNull()
  })

  test('decodes entities once, with &amp; last', () => {
    expect(pageTitle('<title>&amp;lt;</title>')).toBe('&lt;')
    expect(pageTitle('<title>&lt;b&gt; &quot;hi&quot; &#39;yo&#39;&nbsp;!</title>')).toBe('<b> "hi" \'yo\' !')
    expect(pageTitle('<title>&#65;&#x42;&#9999999;</title>')).toBe('AB&#9999999;')
  })

  test('turns control characters into spaces', () => {
    expect(pageTitle('<title>a\u001b[31mb\u0085c</title>')).toBe('a [31mb c')
  })

  test('is cut to 120 characters and reads only the first 64 KiB', () => {
    expect(pageTitle(`<title>${'x'.repeat(200)}</title>`)).toBe('x'.repeat(120))
    expect(pageTitle(`${' '.repeat(70000)}<title>late</title>`)).toBeNull()
  })

  test('stays fast on adversarial html', () => {
    expect(within(200, () => pageTitle('<title>'.repeat(30000)))).toBeNull()
    expect(within(200, () => pageTitle('<h1>'.repeat(50000)))).toBeNull()
    expect(within(200, () => pageTitle('<title>' + '<'.repeat(60000) + '</title>'))).toBe('<'.repeat(120))
    expect(within(200, () => pageTitle('<title '.repeat(10000)))).toBeNull()
  })
})

describe('titleKey', () => {
  test('folds case, width and spacing', () => {
    expect(titleKey('  Q3   Sales ')).toBe('q3 sales')
    expect(titleKey('Ｑ３ Sales')).toBe('q3 sales')
  })
})

describe('pageFileName', () => {
  test('keeps letters and digits, joins the rest with dashes', () => {
    expect(pageFileName('Q3 Sales: board!')).toBe('q3-sales-board.html')
    expect(pageFileName('../../etc/passwd')).toBe('etc-passwd.html')
    expect(pageFileName('รายงาน ยอดขาย')).toBe('รายงาน-ยอดขาย.html')
    expect(pageFileName('')).toBe('page.html')
    expect(pageFileName('x'.repeat(100))).toBe(`${'x'.repeat(60)}.html`)
  })
})
