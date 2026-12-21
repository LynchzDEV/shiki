const q = new URLSearchParams(location.search)
const root = document.getElementById('root')
const beforeImg = (p, d) => p.before && d.kind !== 'half' ? `<img class="before" src="before/${p.before}-${d.key}.jpg" width="${d.w}" height="${d.h}" alt="Before: ${p.title} at ${d.w}px">` : ''
const NEAR = new Set(['chat-cards', 'ai-picker', 'queue-menu', 'toasts', 'confirm', 'composer-draft', 'terminal-find', 'users', 'chat-menu'])
const devicesFor = p => p.optionB ? [...DEVICES.slice(0, 3), OPTION_B, DEVICES[3]] : DEVICES

function frameFigure(p, d) {
  const before = beforeImg(p, d)
  const note = p.dn?.[d.key]
  return `<figure class="pair" data-key="${d.key}"><figcaption><b>${d.label}</b> · ${d.w}×${d.h}${p.before ? (NEAR.has(p.id) ? ' · before is the nearest screen today' : '') : ' · drawn from code, no before'}</figcaption>
    <div class="frames">${before ? `<div class="col"><span class="tag">Before</span><div class="bezel">${before}</div></div>` : ''}<div class="col"><span class="tag after">After</span><div class="bezel">${render(d, p)}</div></div></div>${note ? `<p class="dn">${note}</p>` : ''}</figure>`
}

function gallery() {
  document.body.classList.add('gallery')
  const toc = PAGES.map((p, i) => `<a href="#${p.id}">${i + 1}. ${p.title}</a>`).join('')
  root.innerHTML = `<header class="g-head"><h1>Shikidan on phones and the iPhone Duo</h1>
    <p>Every page, redesigned on the Variant C prototype with smaller text. Each section shows the four page sizes Safari gives Shikidan: Duo folded 382×600, Duo open portrait 669×880, Duo open landscape 951×600, iPhone 390×844. Before is today’s app on a fresh test server; After is the proposal.</p>
    <div class="g-ctl"><label><input type="checkbox" id="g-before" checked> Show before</label><label><input type="checkbox" id="g-dark"> Dark theme</label><label>Zoom <select id="g-zoom"><option value="1">100%</option><option value="0.75">75%</option><option value="0.5" selected>50%</option></select></label></div>
    <nav class="toc">${toc}</nav>
    <div class="decide"><h2>Open Duo split: A, picked 2026-12-21</h2><p><b>A</b> (Nov 4, chosen): a 320px Sessions list and a 631px chat, wider than half. <b>B</b> (Nov 26, rejected): 50/50 so the divider sits on the fold. Both stay drawn in “One-bot chat” for the record.</p><p><b>Decided here:</b> Duo open portrait (669) uses the phone layout with a slide-in Sessions list. The Nov 26 D4 frame draws it as two columns, but its own rule says phone layout below 900px, which is also the app’s breakpoint; two columns would leave the chat 390px wide.</p></div></header>
    ${PAGES.map((p, i) => `<section class="g-sec" id="${p.id}"><h2>${i + 1}. ${p.title}</h2><ul class="notes">${p.notes.map(n => `<li>${n}</li>`).join('')}</ul><div class="strip">${devicesFor(p).map(d => frameFigure(p, d)).join('')}</div></section>`).join('')}`
  const zoom = document.getElementById('g-zoom')
  const apply = () => { document.body.style.setProperty('--z', zoom.value); document.body.classList.toggle('no-before', !document.getElementById('g-before').checked); document.querySelectorAll('.dev').forEach(f => f.dataset.theme = document.getElementById('g-dark').checked ? 'dark' : 'light') }
  for (const id of ['g-before', 'g-dark', 'g-zoom']) document.getElementById(id).addEventListener('change', apply)
  apply()
}

const S = 0.34
function overview() {
  document.body.classList.add('overview')
  root.innerHTML = `<header class="o-head"><h1>Shikidan mobile redesign · overview</h1><p>After mockups only. Duo folded 382 · Duo open portrait 669 · Duo open landscape 951 · iPhone 390. Full gallery with before shots: docs/design/mobile-redesign/index.html</p></header>` +
    PAGES.map((p, i) => `<section class="o-sec"><h2>${i + 1}. ${p.title}</h2><p>${p.notes[0]}</p><div class="o-row">${devicesFor(p).map(d => `<div class="o-f" style="width:${d.w * S}px;height:${d.h * S}px"><div style="transform:scale(${S});transform-origin:0 0">${render(d, p)}</div><span>${d.key === '951b' ? '951 B' : d.key}</span></div>`).join('')}</div></section>`).join('')
}

function single() {
  const p = PAGES.find(x => x.id === q.get('shot'))
  const d = [...DEVICES, OPTION_B].find(x => x.key === q.get('dev'))
  document.body.classList.add('single')
  root.innerHTML = render(d, p)
  if (q.get('theme') === 'dark') root.firstElementChild.dataset.theme = 'dark'
}

// self-check: overflow, wrapped bars, input size, tap size; returns a list of problems per frame
function check(frame) {
  const out = []
  const fr = frame.getBoundingClientRect()
  const scale = fr.width / parseFloat(frame.style.width)
  if (frame.dataset.nested === 'true') out.push('a button inside a button')
  const tag = el => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || el.placeholder || el.value || '').trim().slice(0, 30)}"`
  for (const b of frame.querySelectorAll('.bar, .tbar')) {
    if (b.getBoundingClientRect().height / scale > 48.5) out.push('bar taller than 48px: ' + tag(b))
    const kids = [...b.children].filter(k => k.getBoundingClientRect().width > 0)
    const tops = kids.map(k => Math.round(k.getBoundingClientRect().top + k.getBoundingClientRect().height / 2))
    if (Math.max(...tops) - Math.min(...tops) > 4 * scale) out.push('bar wraps: ' + tag(b))
  }
  for (const el of frame.querySelectorAll('input, textarea, select')) {
    if (el.closest('.g-ctl')) continue
    if (parseFloat(getComputedStyle(el).fontSize) < 16) out.push('control under 16px: ' + tag(el))
  }
  for (const el of frame.querySelectorAll('button, .row, .opt, .key, .choice')) {
    if (el.closest('.layer .scrim')) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || hiddenByClip(el, r)) continue
    const before = getComputedStyle(el, '::after')
    const extra = before.content !== 'none' && before.position === 'absolute' ? 8 : 0
    if (r.height / scale + extra < 43.5 && !el.closest('.att')) out.push(`tap target ${Math.round(r.height / scale)}px: ` + tag(el))
  }
  for (const el of frame.querySelectorAll('*')) {
    if (el.children.length > 0 && !['B', 'SMALL', 'SPAN', 'P', 'H1', 'H2', 'H3'].includes(el.tagName)) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 || hiddenByClip(el, r)) continue
    if (r.right > fr.right + 1 || r.left < fr.left - 1) out.push('outside the frame: ' + tag(el))
    const cs = getComputedStyle(el)
    if (el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== 'ellipsis' && cs.overflowX === 'visible' && el.clientWidth > 0 && !el.closest('.mockstrip, .tabs, .chips, .keys, .tray, .oc')) out.push('text overflows its box: ' + tag(el))
  }
  return out
}
function hiddenByClip(el, r) {
  for (let a = el.parentElement; a && !a.classList.contains('dev'); a = a.parentElement) {
    const cs = getComputedStyle(a)
    if (cs.overflow !== 'visible' || cs.overflowX !== 'visible') {
      const ar = a.getBoundingClientRect()
      if (r.right <= ar.left + 1 || r.left >= ar.right - 1 || r.bottom <= ar.top + 1 || r.top >= ar.bottom - 1) return true
      if (['auto', 'scroll', 'hidden'].includes(cs.overflowX) && (a.matches('.tabs, .chips, .keys, .mockstrip, .tray, .sq'))) return r.right > ar.right || r.left < ar.left
    }
  }
  return false
}
window.checkAll = () => [...document.querySelectorAll('.dev')].map(f => ({ page: f.dataset.page, dev: f.dataset.dev, problems: check(f) })).filter(x => x.problems.length)

if (q.has('shot')) single()
else if (q.has('overview')) overview()
else gallery()
