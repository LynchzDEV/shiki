const DEVICES = [
  { key: '382', w: 382, h: 600, label: 'Duo folded', kind: 'phone' },
  { key: '669', w: 669, h: 880, label: 'Duo open, portrait', kind: 'phone' },
  { key: '951', w: 951, h: 600, label: 'Duo open, landscape', kind: 'split' },
  { key: '390', w: 390, h: 844, label: 'iPhone', kind: 'phone' },
]
const OPTION_B = { key: '951b', w: 951, h: 600, label: 'Duo open, landscape · option B (50/50)', kind: 'half' }

const I = (name, cls = '') => `<svg${cls ? ` class="${cls}"` : ''}><use href="#${name}"/></svg>`
const eng = name => `<img src="assets/${name}.svg" alt="">`

const SPIRIT_BODY = {
  mochi: '<ellipse cx="20" cy="24" rx="14" ry="11.5"/>',
  kitsune: '<path d="M8 13 11 4l6 7M32 13l-3-9-6 7"/><ellipse cx="20" cy="24" rx="14" ry="11.5"/>',
  kumo: '<path d="M9 31a6 6 0 0 1 0-12 9 9 0 0 1 17-4 7 7 0 0 1 5 16Z"/>',
  hoshi: '<path d="m20 7 4 9 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1Z"/>',
  tama: '<circle cx="20" cy="22" r="13"/>',
  ofuda: '<rect x="10" y="8" width="20" height="26" rx="4"/>',
}
const spirit = (kind, tone) => `<svg viewBox="0 0 40 40" aria-hidden="true"><g style="fill:color-mix(in srgb, var(--tone-${tone}) 62%, #fff)">${SPIRIT_BODY[kind]}</g><ellipse cx="15" cy="24" rx="1.6" ry="2" fill="#3a3550"/><ellipse cx="25" cy="24" rx="1.6" ry="2" fill="#3a3550"/><ellipse cx="11.5" cy="28" rx="2.4" ry="1.4" fill="#f2a4bd" opacity=".7"/><ellipse cx="28.5" cy="28" rx="2.4" ry="1.4" fill="#f2a4bd" opacity=".7"/><path d="M18.5 28.5q1.5 1.2 3 0" stroke="#3a3550" stroke-width="1" fill="none"/></svg>`

const BOTS = {
  shiki: { name: 'Shiki', tone: 'lilac', kind: 'mochi', about: 'Knows all of Shikidan', power: 'full', engine: 'claude' },
  sm: { name: 'Shiki Maintainer', tone: 'peach', kind: 'kitsune', about: 'Keeps the Shikidan repo healthy', power: 'full', engine: 'claude' },
  mm: { name: 'Moni Maintainer', tone: 'sky', kind: 'kumo', about: 'Answers questions about MoNi', power: 'read', engine: 'claude' },
  biz: { name: 'Biz grill bot', tone: 'sakura', kind: 'mochi', about: 'Grills a plan before it ships', power: 'talk', engine: 'claude' },
}
const tile = (b, size = '') => `<span class="tile ${size}" style="--tone:var(--tone-${BOTS[b].tone})">${spirit(BOTS[b].kind, BOTS[b].tone)}</span>`
const tone = b => `--tone:var(--tone-${BOTS[b].tone})`
const POWER = { full: '<span class="badge red">' + I('terminal-icon') + 'Full access</span>', read: '<span class="badge">' + I('eye-icon') + 'Reads files</span>', talk: '<span class="badge">' + I('mk-chat') + 'Talk only</span>' }

const ib = (icon, label, extra = '') => `<button class="ib" aria-label="${label}" title="${label}">${I(icon)}${extra}</button>`
const sessionsBtn = (n = 3) => ib('sidebar-icon', 'Sessions', n ? `<span class="count">${n}</span>` : '')
const row = ({ lead = '', t, s = '', e = '', more = false, chev = false, cls = '', style = '' }) => {
  const tag = e.includes('<button') ? 'div' : 'button'
  return `<${tag} class="row ${cls}" ${style ? `style="${style}"` : ''}>${lead}<span class="b"><span class="t">${t}</span>${s ? `<span class="s">${s}</span>` : ''}</span>${e ? `<span class="e">${e}</span>` : ''}${chev ? I('chevron-icon', 'chev') : ''}${more ? `<span class="more">${I('more-icon')}</span>` : ''}</${tag}>`
}
const opt = ({ icon = '', lead = '', t, s = '', end = '', cls = '' }) => `<button class="opt ${cls}">${icon ? I(icon) : lead}<span class="b">${t}${s ? `<span class="s">${s}</span>` : ''}</span>${end}</button>`
const h = (t, n = '') => `<div class="h"><span>${t}</span>${n !== '' ? `<span>${n}</span>` : ''}</div>`
const btn = (label, cls = '', icon = '') => `<button class="btn ${cls}">${icon ? I(icon) : ''}${label}</button>`
const field = (label, input) => `<label class="field"><span>${label}</span>${input}</label>`
const input = (value, { ph = false, mono = false, type = 'text' } = {}) => `<input class="input${mono ? ' mono' : ''}" type="${type}" ${ph ? `placeholder="${value}"` : `value="${value}"`}>`
const select = value => `<select class="input"><option>${value}</option></select>`
const sw = on => `<span class="sw${on ? ' on' : ''}"></span>`

function bar(d, { nav = 'sessions', lead = '', title, sub = '', live = false, chip = '', actions = [], cls = '', style = '' }) {
  const left = nav === 'back' ? ib('back-icon', 'Back') : nav === 'sessions' && d.kind === 'phone' ? sessionsBtn() : '<span style="width:8px;flex:none"></span>'
  return `<header class="bar ${cls}" ${style ? `style="${style}"` : ''}>${left}<span class="t">${lead}<span class="tt"><b>${title}</b>${sub ? `<small${live ? ' class="now"' : ''}>${sub}</small>` : ''}</span></span>${chip}${actions.join('')}${ib('more-icon', 'More')}</header>`
}
const aiChip = (engine = 'claude', label = 'Claude') => `<button class="aichip" aria-label="AI: ${label}"><span>${eng(engine)}${label}${I('chevron-icon')}</span></button>`

function composer({ bot = '', text = '', ph = 'Write a message here…', send = 'off', tray = '' } = {}) {
  const chip = bot ? `<button class="botchip" style="${tone(bot)}"><span>${tile(bot)}<b>${BOTS[bot].name}</b>${I('chevron-icon', 'cv')}</span></button>` : ''
  return `<div class="composer${tray ? ' has-tray' : ''}">${tray ? `<div class="tray">${tray}</div>` : ''}${ib('clip-icon', 'Attach files')}${chip}<textarea rows="1" placeholder="${ph}">${text}</textarea><button class="send ${send}" aria-label="Send"><i>${I(send === 'stop' ? 'stop-icon' : 'arrow-icon')}</i></button></div>`
}
const attach = (name, size, file = false, x = true) => `<span class="att"><span class="th${file ? ' file' : ''}">${file ? I('file-icon') : ''}</span><span>${name} <small>${size}</small></span>${x ? `<button class="x" aria-label="Remove">${I('close-icon')}</button>` : ''}</span>`

function sessions(d, { active = '', inDrawer = false } = {}) {
  const head = inDrawer
    ? `<header class="bar"><span class="t"><span class="tt"><b>Sessions</b><small>Bots, chats and terminals</small></span></span>${ib('search-icon', 'Search chats')}${ib('close-icon', 'Close')}</header>`
    : `<header class="bar"><span class="t"><img class="logo" src="assets/logo-stacked.png" alt="Shikidan"></span>${ib('search-icon', 'Search chats')}${ib('plus-icon', 'New chat')}</header>`
  const dest = (icon, label, k = '', key = '') => `<button class="${active === key ? 'on' : ''}">${I(icon)}<span>${label}</span>${k ? `<span class="k">${k}</span>` : ''}</button>`
  const sel = key => active === key ? 'sel' : ''
  return `<div class="ses">${head}<div class="scroll">
    <div class="dest">${dest('roster-bell', 'Waiting on you', '3', 'waiting')}${dest('roster-queue', 'Queue', '2', 'queue')}${dest('roster-flow', 'Flow', '', 'flow')}${dest('roster-agents', 'Agents', '', 'agents')}${dest('roster-studio', 'Studio', '', 'studio')}${dest('history-icon', 'History', '', 'history')}</div>
    <div class="news">${btn('New chat', '', 'plus-icon')}${btn('New terminal', '', 'terminal-icon')}</div>
    ${h('Bots', 3)}
    ${row({ lead: tile('sm', 's40'), t: 'Shiki Maintainer', s: '<span class="badge sakura">Needs your OK</span> Post to #shiki-dev?', e: '2m', cls: sel('sm'), style: tone('sm') })}
    ${row({ lead: tile('shiki', 's40'), t: 'Shiki', s: 'Here’s the page with the notes', e: '13:20', cls: sel('shiki'), style: tone('shiki') })}
    ${row({ lead: tile('mm', 's40'), t: 'Moni Maintainer', s: '<span class="badge">General</span> Answers questions about MoNi', e: 'Mon', cls: sel('mm'), style: tone('mm') })}
    ${h('Groups', 1)}
    ${row({ lead: `<span class="cast" style="width:40px;justify-content:center">${tile('sm')}${tile('mm')}</span>`, t: 'Repo crew', s: 'Moni Maintainer is answering…', e: 'now', cls: sel('group') })}
    ${h('Terminals', 2)}
    ${row({ lead: `<span class="ico eng">${eng('claude')}</span>`, t: '<span class="dot"></span> shiki fixes', s: 'Claude · Opus 4.6 · ~/work/shiki', more: true, cls: sel('term') })}
    ${row({ lead: `<span class="ico eng codex">${eng('codex')}</span>`, t: '<span class="dot idle"></span> api', s: 'Codex · high · idle', more: true })}
    ${h('Plugins', 2)}
    ${row({ lead: `<span class="ico">${eng('clickup')}</span>`, t: 'ClickUp board', s: 'Planning · 19 open', cls: sel('board') })}
    ${row({ lead: `<span class="ico">${I('roster-flow')}</span>`, t: 'fixstack', s: '2 cards running' })}
  </div><footer class="sesfoot"><button class="who"><span class="ini">Y</span><span><b>You</b><small>Admin</small></span></button>${ib('bot-icon', 'Bots')}${ib('link-icon', 'Connectors')}${ib('store-icon', 'Marketplace')}${ib('settings-icon', 'Settings')}</footer></div>`
}

const sheet = ({ title, sub = '', lead = '', body, foot = '', full = false, close = true }) =>
  `<div class="layer"><div class="scrim"></div><section class="sheet${full ? ' full' : ''}">${full ? '' : '<div class="grab"></div>'}<header class="sh">${full && close ? '' : ''}${lead}<h2>${title}${sub ? `<small>${sub}</small>` : ''}</h2>${close ? ib('close-icon', 'Close') : ''}</header><div class="sb">${body}</div>${foot ? `<footer class="foot pinned">${foot}</footer>` : ''}</section></div>`
const drawerLayer = d => `<div class="layer drawer-layer"><div class="scrim"></div><aside class="drawer">${sessions(d, { inDrawer: true, active: 'sm' })}</aside></div>`

const nestedButtons = html => { let depth = 0, worst = 0; for (const m of html.matchAll(/<\/?button\b/g)) { depth += m[0] === '<button' ? 1 : -1; worst = Math.max(worst, depth) } return worst > 1 }
function render(d, page) {
  const s = page.screen(d)
  const app = s.raw ?? `<div class="app" ${s.style ? `style="${s.style}"` : ''}>${s.bar ?? ''}${s.under ?? ''}<div class="main">${s.dock ?? ''}<div class="scroll ${s.scroll ?? ''}">${s.body ?? ''}</div>${s.foot ? (s.foot.startsWith('<footer') ? s.foot : `<div class="foot">${s.foot}</div>`) : ''}</div>${s.toast ?? ''}${s.layer ?? ''}</div>`
  let inner = app
  if (!s.bare && d.kind === 'split') inner = `<div class="split"><div class="pane list">${sessions(d, { active: s.active ?? '' })}</div><div class="pane">${app}</div></div>`
  if (!s.bare && d.kind === 'half') inner = `<div class="split half"><div class="pane list">${sessions(d, { active: s.active ?? '' })}</div><div class="pane">${app}</div><div class="fold"></div></div>`
  if (d.kind === 'split' && !s.bare) inner += '<div class="fold"></div>'
  return `<div class="dev" data-dev="${d.key}" data-page="${page.id}" data-nested="${nestedButtons(inner)}" style="width:${d.w}px;height:${d.h}px">${inner}</div>`
}

/* ---------- shared screen bodies ---------- */
const chatBar = (d, b, sub, live = false, chip = true) => bar(d, { lead: tile(b, 's28'), title: BOTS[b].name, sub, live, chip: chip ? aiChip() : '', cls: 'tint', style: tone(b) })

const runningChat = () => `<div class="conv">
  <div class="attrow">${attach('IMG_2210.png', '412 KB', false, false)}</div>
  <div class="umsg">Why does the composer jump when the iPhone keyboard opens?</div><div class="umeta">13:18</div>
  <div class="amsg" style="${tone('sm')}">${tile('sm', 's28')}<div class="b"><div class="who"><b>Shiki Maintainer</b><span class="st now">Answering · 38s</span></div>
    <p>I’ll check how the composer reacts to the keyboard.</p>
    <div class="tools">
      <div class="trow">${I('file-icon')}<b>Read</b><span class="tg">client/viewport-fit.ts</span><span class="ok">84 lines</span></div>
      <div class="trow">${I('search-icon')}<b>Search</b><span class="tg">visualViewport in client/</span><span class="ok">6 files</span></div>
      <div class="trow">${I('pencil-icon')}<b>Edit</b><span class="tg">client/composer-grow.ts</span><span class="run">editing…</span></div>
    </div>
    <p>The composer listens to <code>visualViewport</code> resize, but the first event fires before Safari finishes moving the page, so it measures the old height<span class="cursor"></span></p>
    <div class="act">Editing composer-grow.ts<button class="btn small danger stopbtn">${I('stop-icon')}Stop</button></div>
  </div></div>
  <div class="queued">${I('q-clock')}<span>Also check the split pane after that</span><button class="more" aria-label="Cancel">${I('close-icon')}</button></div>
</div>`
const outcome = `<div class="oc"><span>This session</span><span class="sq">${'<i></i>'.repeat(9)}<i class="x"></i>${'<i></i>'.repeat(3)}</span><span class="ok">12 passed</span><span class="bad">1 failed</span><span class="ring"></span>42%</div>`

const doneChat = () => `<div class="conv">
  <div class="umsg">Post the release notes to #shiki-dev and show me the page you made.</div><div class="umeta">13:19</div>
  <div class="amsg">${tile('shiki', 's28')}<div class="b"><div class="who"><b>Shiki</b><time>13:20</time></div>
  <p>Here’s the page with the notes. It lists the keyboard fix, the Safari text-size fix and the new <code>?probe=1</code> overlay.</p>
  <div class="pagecard"><span class="thumb"></span><span class="b"><b>Release notes · Dec 21</b><small>HTML page · v2</small></span>${btn('Open', 'small')}</div>
  </div></div></div>`

const cardsChat = () => `<div class="conv">
  ${doneChat().replace('<div class="conv">', '').replace(/<\/div>$/, '')}
  <div class="amsg">${tile('shiki', 's28')}<div class="b"><div class="who"><b>Shiki</b><span class="st now">Waiting for you</span></div>
  <div class="okcard"><div class="hd">${I('mk-chat')}Post to #shiki-dev in Slack<span class="badge sakura">Needs your OK</span></div><div class="pay">Shikidan 21 Dec: the composer no longer jumps when the iPhone keyboard opens, and text stays its normal size when you turn the phone.</div><div class="btns">${btn('Post', 'primary')}${btn('Edit first')}${btn('Don’t post')}</div></div>
  <div class="qcard"><div class="q">${I('session-icon')}Where should future notes go?</div>
    <button class="choice"><i>1</i>#shiki-dev</button><button class="choice"><i>2</i>#releases</button><button class="choice"><i>3</i>Both channels</button>
    <div class="answer"><input class="input" placeholder="Something else…">${btn('Send')}</div></div>
  </div></div></div>`

/* ---------- pages ---------- */
const PAGES = []
const page = p => PAGES.push(p)

page({ id: 'home', title: 'Home / New chat', before: 'home',
  notes: ['Opens on New chat with your last bot already picked, so you can type straight away. The bot list is one tap away under Sessions.', 'The logo shrinks from 440px to 240px so the welcome, recent bots and starters fit above the composer at 382×600.', 'Recent bots and starter prompts are 40–44px tall, easy to tap.'],
  dn: { 382: 'Today this size opens on the full sidebar; the chat only appears after closing it.' },
  screen: d => ({ active: 'shiki', bar: bar(d, { title: 'New chat', sub: 'Shiki · Claude', actions: [ib('history-icon', 'History')] }),
    body: `<div class="welcome"><img src="assets/logo-wide.png" alt="Shikidan"><p>What should your team build today?</p>
      <div class="recent"><button class="on" style="${tone('shiki')}">${tile('shiki')}Shiki</button><button>${tile('sm')}Shiki Maintainer</button><button>${tile('mm')}Moni Maintainer</button></div>
      <div class="starters"><button>Make me a bot that writes the weekly report</button><button>Why did my last flow fail?</button><button>Set up Chat home for my repos</button></div></div>`,
    foot: composer({ bot: 'shiki', ph: 'Message Shiki…' }) }) })

page({ id: 'bot-picker', title: 'New chat: pick a bot', before: 'new-chat-picker',
  notes: ['The bot menu was a small popover above the composer; it becomes a bottom sheet with 48px rows.', 'Its search box is 16px, so iPhone does not zoom in when you tap it.', 'Only Full access is coloured, as on desktop.'],
  screen: d => ({ active: 'shiki', bar: bar(d, { title: 'New chat', sub: 'Shiki · Claude', actions: [ib('history-icon', 'History')] }),
    body: `<div class="welcome"><img src="assets/logo-wide.png" alt=""><p>What should your team build today?</p></div>`, foot: composer({ bot: 'shiki', ph: 'Message Shiki…' }),
    layer: sheet({ title: 'Start a chat with', body: `<label class="search">${I('search-icon')}<input placeholder="Find a bot"><span class="n">4 bots</span></label>
      ${h('Recent')}${opt({ lead: tile('shiki', 's28'), t: 'Shiki', s: 'Claude sonnet · built in', end: POWER.full + `<span class="check">${I('check-icon')}</span>`, cls: 'sel' })}
      ${opt({ lead: tile('sm', 's28'), t: 'Shiki Maintainer', s: 'Claude · Codex · preset', end: POWER.full })}
      ${h('General bots')}${opt({ lead: tile('mm', 's28'), t: 'Moni Maintainer', s: 'Claude sonnet · general', end: POWER.read })}${opt({ lead: tile('biz', 's28'), t: 'Biz grill bot', s: 'Claude sonnet · from Biz preset', end: POWER.talk })}
      <div class="div"></div>${opt({ icon: 'bot-icon', t: 'Manage bots', end: '<span class="k">4 bots</span>' })}${opt({ icon: 'terminal-icon', t: 'New terminal instead', end: '<span class="k">Claude Code, Codex</span>' })}` }) }) })

page({ id: 'chat', title: 'One-bot chat: a reply in progress', before: 'chat', optionB: true,
  notes: ['The top bar is one 48px row: Sessions, the bot, a small AI chip and ⋯. The AI picker no longer drops to a second row.', 'Chat text is 14px (was 15–16px); tool rows, times and status are 11.5–12.5px.', 'The composer is one line at rest with send inside. The session strip above it is a single 30px line.'],
  dn: { 951: 'Option A: a 320px Sessions list stays open; the chat gets 631px across the fold (Nov 4 decision).', '951b': 'Option B: list and chat split 50/50 so the divider sits on the fold (Nov 26 decision). The chat gets 475px.' },
  screen: d => ({ active: 'sm', bar: chatBar(d, 'sm', 'Answering · editing composer-grow.ts', true), scroll: 'end', body: runningChat(), foot: outcome + composer() }) })

page({ id: 'chat-cards', title: 'Chat: page, approval and question cards', before: 'chat',
  notes: ['Needs your OK, the question card and the page card keep their desktop content, stacked in one column.', 'Every answer button is at least 44px tall; the free-text answer box is 16px.', 'The page card opens the Pages viewer full screen (see Pages).'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', 'Waiting for you', true), scroll: 'end', body: cardsChat(), foot: composer() }) })

page({ id: 'chat-menu', title: 'Chat ⋯ menu', before: 'chat-menu',
  notes: ['Everything that used to wrap onto a second header row (history, chats count, context) now lives in this sheet.', 'Delete chat needs a second tap (see Toasts and confirm buttons).'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', 'Answered · 13:20'), scroll: 'end', body: doneChat(), foot: composer(),
    layer: sheet({ lead: tile('shiki', 's28'), title: 'Shiki', sub: 'Started 13:18 · 4 messages', body: `${opt({ icon: 'history-icon', t: 'Chats with Shiki', end: `<span class="k">6</span>${I('chevron-icon', 'chev')}` })}${opt({ icon: 'file-icon', t: 'Pages', end: `<span class="k">3</span>${I('chevron-icon', 'chev')}` })}${opt({ icon: 'pencil-icon', t: 'Rename' })}${opt({ icon: 'export-icon', t: 'Export as Markdown' })}${opt({ lead: '<span class="ring" style="width:18px;height:18px"></span>', t: 'Context used', s: '84k of 200k tokens', end: '<span class="k">42%</span>' })}<div class="div"></div>${opt({ icon: 'trash-icon', t: 'Delete chat', cls: 'danger' })}` }) }) })

page({ id: 'ai-picker', title: 'AI picker', before: 'chat',
  notes: ['The AI select in the chat header becomes a chip; tapping it opens this sheet with the bot’s own list of AIs.', 'An AI that is resting after a usage limit says so and when it comes back.'],
  screen: d => ({ active: 'sm', bar: chatBar(d, 'sm', 'Answered · 13:21'), scroll: 'end', body: doneChat().replaceAll('Shiki<', 'Shiki Maintainer<').replace(tile('shiki', 's28'), tile('sm', 's28')), foot: composer(),
    layer: sheet({ title: 'AI for this chat', sub: 'Shiki Maintainer can use 3', body: `${opt({ lead: `<span class="ico eng">${eng('claude')}</span>`, t: 'Claude', s: 'Sonnet 4.6 · main account · default', end: '<span class="radio on"></span>', cls: 'sel' })}${opt({ lead: `<span class="ico eng">${eng('claude')}</span>`, t: 'Claude · work', s: 'Resting until 15:40 (usage limit)', end: '<span class="radio"></span>' })}${opt({ lead: `<span class="ico eng codex">${eng('codex')}</span>`, t: 'Codex', s: 'gpt-5.2-codex · high', end: '<span class="radio"></span>' })}
      <p class="lede" style="margin:10px 6px 0">Another Claude account carries on the same session. Codex gets the conversation as text.</p>` }) }) })

page({ id: 'group-chat', title: 'Group chat', before: 'group',
  notes: ['The group header shows the cast as three small faces in the same 48px bar.', '@ opens a sheet of the group’s bots; the one answering is named under the title.'],
  screen: d => ({ active: 'group', bar: bar(d, { lead: `<span class="cast">${tile('sm')}${tile('mm')}</span>`, title: 'Repo crew', sub: 'Moni Maintainer is answering…', live: true, cls: 'tint', style: tone('mm') }), scroll: 'end',
    body: `<div class="conv"><div class="umsg"><span class="mention">@Shiki Maintainer</span> what broke in the last build? <span class="mention">@Moni Maintainer</span> does MoNi use the same composer?</div><div class="umeta">13:30</div>
    <div class="amsg" style="${tone('sm')}">${tile('sm', 's28')}<div class="b"><div class="who"><b>Shiki Maintainer</b><time>13:30</time></div><p>Nothing is broken now. The split-pane keyboard test was flaky; <code>35f2e8f7</code> makes it wait for the pane’s page.</p></div></div>
    <div class="amsg" style="${tone('mm')}">${tile('mm', 's28')}<div class="b"><div class="who"><b>Moni Maintainer</b><span class="st now">Answering</span></div><p>MoNi has its own composer, so the iPhone fix doesn’t reach it. It has the same keyboard jump; I’m checking where it measures<span class="cursor"></span></p></div></div></div>`,
    foot: composer({ ph: 'Message the group · @ picks a bot' }) }) })

page({ id: 'sessions', title: 'Sessions drawer', before: 'drawer',
  notes: ['One list for everything: Waiting on you, Queue, Flow, Agents, Studio and History as tiles, then bots, groups, terminals and plugins.', 'Rows are 50px with 13.5px names (were 60px+ and 15px). Bots, Connectors, Marketplace and Settings sit in the footer.', 'On Duo open the list stays on the left and the button is hidden.'],
  screen: d => ({ active: 'sm', bar: chatBar(d, 'sm', 'Answering · editing composer-grow.ts', true), scroll: 'end', body: runningChat(), foot: composer(), layer: d.kind === 'phone' ? drawerLayer(d) : '' }) })

page({ id: 'waiting', title: 'Waiting on you', before: 'waiting',
  notes: ['Each card has its two or three answers as full-width 44px buttons.', 'The alert banner says “Phone alerts”, not “Mac alerts”.', 'From 600px wide the cards go two to a row.'],
  screen: d => ({ active: 'waiting', bar: bar(d, { title: 'Waiting on you', sub: '3 need you' }),
    body: `<div class="banner">${I('bell-icon')}<div><strong>Phone alerts are off</strong>Get an alert with buttons when something needs you.</div>${btn('Turn on', 'small')}</div><div class="grid2">
    <div class="card"><div class="ch"><span class="ico eng">${eng('claude')}</span><div class="b"><h3>Claude wants to run <code>bun test</code> in shiki</h3><div class="meta">shiki fixes · terminal · 2 min ago</div></div></div><div class="why"></div><div class="btns">${btn('Allow once', 'primary')}${btn('Always')}${btn('Deny', 'danger')}</div></div>
    <div class="card"><div class="ch"><span class="ico">${I('flow-icon')}</span><div class="b"><h3>Mobile keyboard fix</h3><div class="meta">Flow · Shiki Maintainer · 6 min ago</div></div></div><p class="why">Implement finished. Approve to start Review and Ship.</p><div class="btns">${btn('Approve', 'primary')}${btn('Reject')}${btn('Open')}</div></div>
    <div class="card"><div class="ch">${tile('sm', 's28')}<div class="b"><h3>Shiki Maintainer wants to post to #shiki-dev</h3><div class="meta">Slack · Needs your OK · 9 min ago</div></div></div><p class="why">Shikidan 21 Dec: the composer no longer jumps when the keyboard opens…</p><div class="btns">${btn('Post', 'primary')}${btn('Edit first')}${btn('Don’t post')}</div></div></div>` }) })

const queueCards = () => `<div class="grid2">
  <div class="card"><div class="ch"><div class="b"><span class="state run">Building</span> <span class="n">#1</span><h3 style="margin-top:6px">[Shikidan] iPhone composer flashes while typing</h3></div><span class="more">${I('more-icon')}</span></div><div class="meta" style="margin-top:6px">${eng('clickup').replace('<img', '<img style="width:12px;height:12px;vertical-align:-2px"')} ClickUp board · Default flow · Implement 2 of 4</div><div style="height:6px;border-radius:3px;box-shadow:var(--inset-sm);margin-top:10px;overflow:hidden"><i style="display:block;height:100%;width:55%;background:var(--accent)"></i></div></div>
  <div class="card"><div class="ch"><div class="b"><span class="state bad">Needs your answer</span> <span class="n">#2</span><h3 style="margin-top:6px">[Army] Moni export filter: pick a design</h3></div><span class="more">${I('more-icon')}</span></div><div class="meta" style="margin:6px 0 10px">ClickUp board · klangtech-army · 3 designs ready</div>${btn('Pick a design', 'primary block', 'spark-icon')}</div>
  <div class="card"><div class="ch"><div class="b"><span class="state bad">Failed</span> <span class="n">#3</span><h3 style="margin-top:6px">[api] Report job times out on big tenants</h3></div><span class="more">${I('more-icon')}</span></div><p class="why" style="color:var(--red-ink)">engine resolver failed</p><div class="btns">${btn('Retry')}${btn('Open run')}</div></div>
  <div class="card"><div class="ch"><div class="b"><span class="state wait">Next up</span> <span class="n">#4</span><h3 style="margin-top:6px">[Super Admin] HerMEZ settings page</h3></div><span class="more">${I('more-icon')}</span></div><div class="meta" style="margin-top:6px">ClickUp board · Default flow</div></div></div>`
const queueScreen = d => ({ active: 'queue', bar: bar(d, { title: 'Queue', sub: '1 building · 1 needs you · 1 failed', actions: [ib('plus-icon', 'Add item')] }),
  body: `<div class="seg" style="margin:4px 0 12px"><button aria-selected="true">List</button><button>Git tree <small style="font-weight:400;color:var(--muted)">· computer</small></button></div>${queueCards()}` })

page({ id: 'queue', title: 'Queue', before: 'queue',
  notes: ['One-column cards with the main action as a full-width button; two columns from 600px.', 'At once, Check replies and Add item move into the ⋯ menu and the + button.', 'Git tree is a tab that opens a “needs a bigger screen” card.'],
  screen: queueScreen })

page({ id: 'queue-menu', title: 'Queue card ⋯ menu', before: 'queue',
  notes: ['Drag to reorder has no touch version, so each card’s ⋯ sheet has Move up and Move down.', 'The moved card flashes in its new place; Remove needs a second tap.'],
  screen: d => ({ ...queueScreen(d), layer: sheet({ title: '[Army] Moni export filter', sub: '#2 in the queue', body: `${opt({ icon: 'up-icon', t: 'Move up', s: 'Becomes #1' })}${opt({ icon: 'down-icon', t: 'Move down', s: 'Becomes #3' })}${opt({ icon: 'open-icon', t: 'Open run' })}${opt({ icon: 'check-circle-icon', t: 'Mark as done' })}<div class="div"></div>${opt({ icon: 'trash-icon', t: 'Remove…', cls: 'danger' })}` }) }) })

page({ id: 'queue-pick', title: 'Queue: pick a design', before: null,
  notes: ['Drawn from client/queue-review*.ts (no queue item on a fresh fake server).', 'One mockup at a time, swipe between them; from 600px two sit side by side.', 'The decide form stays: pick a variant or none, add a note, and the Pick button is pinned at the bottom.'],
  screen: d => ({ active: 'queue', bar: bar(d, { nav: 'back', title: 'Pick a design', sub: '[Army] Moni export filter' }),
    body: `<div class="mockstrip">${['A · Filter chips', 'B · Side panel', 'C · Inline row'].map((l, i) => `<div class="m"><div class="mockframe"><div class="bar1" style="width:60%"></div><div class="blk ${i === 0 ? 'acc1' : ''}" style="height:28px"></div><div style="display:flex;gap:6px;flex:1">${i === 1 ? '<div class="blk" style="width:34%"></div>' : ''}<div class="blk" style="flex:1"></div></div><div class="bar1" style="width:40%"></div></div><div class="mlabel"><b>${l}</b><span>${['Fewest taps', 'Most room for filters', 'Closest to today'][i]}</span></div></div>`).join('')}</div>
    ${h('Your pick')}<div class="list">${opt({ t: 'A · Filter chips', end: '<span class="radio on"></span>', cls: 'sel' })}${opt({ t: 'B · Side panel', end: '<span class="radio"></span>' })}${opt({ t: 'C · Inline row', end: '<span class="radio"></span>' })}${opt({ t: 'None of these', end: '<span class="radio"></span>' })}</div>
    ${h('Anything to change?')}<textarea class="input" rows="2" placeholder="Optional note for the builder"></textarea>`,
    foot: `<footer class="foot pinned">${btn('Pick A', 'primary')}</footer>` }) })

page({ id: 'flow', title: 'Flow', before: 'flow',
  notes: ['The flow graph becomes a top-to-bottom list of steps; tap a step for its output full screen.', 'Approve and run sits in a banner at the top; Stop flow is pinned at the bottom.', 'Save as workflow leads into the Studio editor, so it is desktop-only.'],
  screen: d => ({ active: 'flow', bar: bar(d, { title: 'Session flow', sub: 'Mobile keyboard fix', actions: [ib('pause-icon', 'Pause')] }),
    body: `<button class="row" style="border-radius:var(--r-md);box-shadow:var(--raised-sm);margin:4px 0 10px">${I('roster-flow')}<span class="b"><span class="t">Mobile keyboard fix</span><span class="s">3 flows · 1 running</span></span>${I('chevron-icon', 'chev')}</button>
    <div class="banner"><div><strong>Waiting for your approval</strong>Implement finished. Approve to start Review and Ship.</div></div><div class="btns" style="margin:-4px 0 12px">${btn('Approve and run', 'primary')}${btn('Reject')}</div>
    <ol class="steps">${[['done', 'Plan', 'Claude · 2m 10s'], ['done', 'Plan check', 'Codex · 6 checks passed'], ['run', 'Implement', 'GLM · editing composer-grow.ts'], ['', 'Review', 'Codex · after your approval'], ['', 'Ship', 'Push to main']].map(([s, t, x]) => `<li><div class="step ${s}"><span class="mark">${s === 'done' ? I('check-icon') : ''}</span><span class="b"><span class="t">${t}</span><span class="s">${x}</span></span>${I('chevron-icon', 'chev')}</div></li>`).join('')}</ol>`,
    foot: `<footer class="foot pinned">${btn('Stop flow', 'danger', 'stop-icon')}${btn('Step output', '', 'terminal-icon')}</footer>` }) })

page({ id: 'agents', title: 'Agents', before: 'agents',
  notes: ['The Agents drawer becomes a full page: one row per agent, the open one shows its log and a reply box.', 'The reply box is 16px; the log is 11.5px mono.'],
  screen: d => ({ active: 'agents', bar: bar(d, { title: 'Agents', sub: '1 running · 2 done' }),
    body: `<div class="list">${row({ lead: `<span class="ico eng">${eng('claude')}</span>`, t: 'Plan · Mobile keyboard fix', s: 'Claude · Sonnet 4.6 · 2m 10s', e: '<span class="state ok">Done</span>', chev: true })}${row({ lead: `<span class="ico">${eng('glm')}</span>`, t: 'Implement · composer-grow.ts', s: 'GLM · 4m 02s', e: '<span class="state run">Running</span>', cls: 'sel' })}${row({ lead: `<span class="ico eng codex">${eng('codex')}</span>`, t: 'Plan check', s: 'Codex · 6 checks passed', e: '<span class="state ok">Done</span>', chev: true })}</div>
    ${h('Implement · log')}<div class="agl"><span class="t">13:31</span> <span class="k">read</span> client/composer-grow.ts\n<span class="t">13:32</span> <span class="k">edit</span> keep caret in view after resize\n<span class="t">13:33</span> <span class="k">run</span> bun test test/composer-grow.test.ts\n<span class="t">13:33</span> <span class="ok">✓ 14 pass, 0 fail</span></div>
    <div class="composer"><textarea rows="1" placeholder="Add a direction…"></textarea><button class="send off" aria-label="Send"><i>${I('arrow-icon')}</i></button></div>` }) })

const termLines = `<span class="d">~/work/shiki</span> <span class="a">❯</span> claude
<span class="b">✻ Welcome to Claude Code</span>
<span class="rule"></span><span class="a">●</span> Read(client/composer-grow.ts)
  ⎿ Read 84 lines
<span class="a">●</span> The caret hides because the textarea shrinks after the keyboard opens. I’ll keep <span class="b">scrollTop</span> in step with the caret.
<span class="a">●</span> Update(client/composer-grow.ts)
  ⎿ <span class="g">+6</span> −2
<span class="a">●</span> Bash(bun test test/composer-grow.test.ts)
  ⎿ <span class="g">14 pass</span>, 0 fail
<span class="rule"></span><span class="a">&gt;</span> <span class="d">Ready for your next instruction</span>
<span class="d">Opus 4.6 · auto mode on (shift+tab to cycle)</span>`
page({ id: 'terminal', title: 'Terminal', before: 'terminal',
  notes: ['The terminal bar has its own row: name, AI, folder and a Live tag. The Claude account select moves into ⋯.', 'Attach opens the phone’s file picker and uploads like a drop on desktop.', 'Terminal text is 12px mono; the key row keeps 44px keys.'],
  screen: d => ({ active: 'term', raw: `<div class="app"><header class="tbar">${d.kind === 'phone' ? sessionsBtn() : '<span style="width:6px"></span>'}<span class="eng">${eng('claude')}</span><span class="nm"><b>shiki fixes</b><small>Claude · Opus 4.6 · ~/work/shiki</small></span><span class="live"><i></i>Live</span>${ib('search-icon', 'Find')}${ib('more-icon', 'More')}</header><div class="term">${termLines}</div><div class="keys"><button class="key attach">${I('clip-icon')}Attach</button>${['Esc', 'Tab', 'Ctrl', '^C', '↑', '↓', '←', '→', 'Paste'].map(k => `<button class="key">${k}</button>`).join('')}</div></div>` }) })

page({ id: 'terminal-launch', title: 'Open terminal', before: 'terminal-launch',
  notes: ['The launcher becomes a full-screen sheet with one field per row.', 'Every select and text box is 16px; the start button is pinned at the bottom.'],
  screen: d => ({ active: 'term', body: '', layer: sheet({ full: true, title: 'Open terminal', sub: 'Choose how and where to start', body: `${field('Workflow', select('Default · Let the AI design'))}${field('Engine', select('Claude'))}${field('Model', input('Engine default', { ph: true }))}${field('Working directory', input('~/work/shiki', { mono: true }))}<div class="tabs" style="padding:0 0 8px">${['~/work/shiki', '~/work/klangtech-army', '~/work/api'].map(x => `<button>${x}</button>`).join('')}</div>`, foot: btn('Open Claude Code', 'primary', 'terminal-icon') }) }) })

page({ id: 'split-chips', title: 'Split chats and terminals', before: null,
  notes: ['Drawn from client/chat-split.ts and terminals.ts. Split panes need room, so phones show the open panes as chips under the top bar.', 'Tap a chip to switch; ⋯ on the chip closes it. Duo open uses chips too: its 631px pane is too narrow to split. Real split panes start above 1100px, past the touch-landscape block in quiet.css.'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', '3 open · Answered'), under: `<nav class="chips"><button class="on">${tile('shiki')}Shiki</button><button>${`<span class="cast">${tile('sm')}${tile('mm')}</span>`}Repo crew</button><button><span class="eng">${eng('claude')}</span>shiki fixes</button></nav>`, scroll: 'end', body: doneChat(), foot: composer() }) })

const studioTabs = sel => `<nav class="tabs" style="padding:2px 0 10px">${['Workflows', 'Manage AIs', 'Runs', 'Rules'].map(t => `<button aria-selected="${t === sel}">${t}</button>`).join('')}</nav>`
const wfCard = (t, m, steps) => `<div class="card"><div class="ch"><span class="ico">${I('flow-icon')}</span><div class="b"><h3>${t}</h3><div class="meta">${m}</div></div><span class="more">${I('more-icon')}</span></div><p class="why">${steps}</p><div class="btns">${btn('Run', 'primary', 'play-icon')}${btn('Edit', '', 'pencil-icon')}</div></div>`
page({ id: 'studio', title: 'Studio', before: 'studio',
  notes: ['Saved workflows with Run stay; the four tabs scroll in one row.', 'Edit and New workflow open a “needs a bigger screen” card (next section).', 'The 25px “How should your team work?” heading is gone; the page title is 16px.'],
  screen: d => ({ active: 'studio', bar: bar(d, { title: 'Studio', sub: 'Workflows, AIs, runs and rules' }),
    body: `${studioTabs('Workflows')}<div class="grid2">${wfCard('pstack Arena', '7 steps · built-in version', 'Plan → Arena → Judge → Implement → Review')}${wfCard('pstack Interrogate', '6 steps · built-in version', 'Plan → Interrogate → Revise → Implement')}${wfCard('Default flow', 'From Studio', 'Plan → Implement → Review')}</div>${btn('New workflow', 'block', 'plus-icon')}` }) })

page({ id: 'studio-editor', title: 'Studio editor: needs a bigger screen', before: null,
  notes: ['Drawn from client/studio.tsx. Wiring a graph by finger is a poor fit, so the editor shows this card instead of disappearing.', 'Run stays available, so the workflow can still be started from the phone.'],
  screen: d => ({ active: 'studio', bar: bar(d, { nav: 'back', title: 'pstack Arena', sub: 'Workflow editor' }),
    body: `<div class="desk"><span class="mk">${I('expand-icon')}</span><h2>Needs a bigger screen</h2><div class="what">Workflow editor</div><p>Editing steps on the canvas needs a mouse and room. Open Shikidan on a computer to change this workflow.</p><div class="btns">${btn('Run this workflow', 'primary', 'play-icon')}${btn('Back to workflows')}</div></div>` }) })

page({ id: 'studio-roles', title: 'Studio: Manage AIs and roles', before: 'studio-ais',
  notes: ['Swapping the AI for a role during an outage is a real phone job, so Roles stay.', 'Each role is a row; tapping the AI opens a sheet of connected AIs.'],
  screen: d => ({ active: 'studio', bar: bar(d, { title: 'Studio', sub: 'Workflows, AIs, runs and rules' }),
    body: `${studioTabs('Manage AIs')}${h('Roles')}<div class="list">${[['Plan', 'claude', 'Claude', 'Sonnet 4.6'], ['Execute', 'glm', 'GLM', '<span style="color:var(--red-ink)">Not connected</span>'], ['Review', 'codex', 'Codex', 'gpt-5.2-codex · high'], ['Fallback', 'claude', 'Claude', 'Sonnet 4.6']].map(([r, e, n, m]) => `<div class="acc"><span class="b"><span class="t">${r}</span><span class="s">${m}</span></span><button class="pick off"><span>${eng(e).replace('<img', '<img style="width:12px;height:12px"')}${n}${I('chevron-icon')}</span></button></div>`).join('')}</div>
    ${h('AIs')}<div class="list">${row({ lead: `<span class="ico eng">${eng('claude')}</span>`, t: 'Claude', s: 'Available · main account', chev: true })}${row({ lead: `<span class="ico eng codex">${eng('codex')}</span>`, t: 'Codex', s: 'Available', chev: true })}${row({ lead: `<span class="ico">${eng('glm')}</span>`, t: 'GLM', s: 'Add a z.ai key to use it', e: btn('Connect', 'small') })}${row({ lead: `<span class="ico">${eng('grok')}</span>`, t: 'Grok', s: 'Usage limits unavailable', chev: true })}</div>` }) })

page({ id: 'studio-runs', title: 'Studio: Runs', before: 'studio-runs',
  notes: ['Runs are a plain list with their state; tapping one opens its flow.', 'Long workflow names ellipsize instead of wrapping.'],
  screen: d => ({ active: 'studio', bar: bar(d, { title: 'Studio', sub: 'Workflows, AIs, runs and rules' }),
    body: `${studioTabs('Runs')}<div class="list">${[['Mobile keyboard and layout fix', 'Default flow · started 08:07', 'run', 'Running'], ['Moni export filter', 'pstack Arena · 11:02', 'bad', 'Needs you'], ['Safari text-size fix', 'Default flow · 11:40', 'ok', 'Finished'], ['Connectors round 9', 'pstack Interrogate · yesterday', 'ok', 'Finished'], ['Report job timeout', 'Default flow · yesterday', 'bad', 'Failed']].map(([t, s, st, l]) => row({ lead: `<span class="ico">${I('flow-icon')}</span>`, t, s, e: `<span class="state ${st}">${l}</span>` })).join('')}</div>` }) })

const botsRow = (b, sub, roles) => `<div class="row" style="${tone(b)}">${tile(b, 's40')}<span class="b"><span class="t">${BOTS[b].name}</span><span class="s">${eng(BOTS[b].engine).replace('<img', '<img style="width:12px;height:12px;vertical-align:-2px"')} ${sub}</span><span class="s" style="display:flex;gap:4px;margin-top:4px">${POWER[BOTS[b].power]}${roles.map(r => `<span class="badge r-${r.toLowerCase()}">${r}</span>`).join('')}</span></span><span class="more">${I('more-icon')}</span></div>`
page({ id: 'bots', title: 'Bots', before: 'bots',
  notes: ['The five-column desktop row becomes two lines: name and AI, then power and roles as small tags.', 'Edit, Chat and the rest are in each row’s ⋯ sheet; New bot is the + in the bar.'],
  screen: d => ({ bar: bar(d, { title: 'Bots', sub: '3 bots', actions: [ib('plus-icon', 'New bot')] }),
    body: `<label class="search">${I('search-icon')}<input placeholder="Find a bot"></label><nav class="tabs" style="padding:0 0 6px">${['All roles', 'Admin', 'Biz', 'PO', 'Dev'].map((t, i) => `<button aria-selected="${i === 0}">${t}</button>`).join('')}</nav>
    ${h('My bots', 0)}<div class="card" style="display:flex;gap:10px;align-items:center">${tile('biz', 's40')}<div style="flex:1;min-width:0"><h3>No bots of your own yet</h3><div class="meta">Make one from a preset, or start from blank.</div></div>${btn('Presets', 'small')}</div>
    ${h('Presets', 1)}<div class="list">${botsRow('sm', 'Claude · Codex', ['Admin'])}</div>
    ${h('General bots', 2)}<div class="list">${botsRow('shiki', 'Claude · built in', ['Biz', 'PO', 'Dev'])}${botsRow('mm', 'Claude', ['Admin'])}</div>` }) })

page({ id: 'bot-config', title: 'Bot settings', before: 'bot-config',
  notes: ['Settings and Test chat are two tabs, as on the Nov 26 design; Save and Discard are pinned at the bottom.', 'Section names scroll in one row; switches are 44×26 inside 50px rows.', 'Duo open keeps the tabs because 631px can’t hold settings and the test chat side by side.'],
  screen: d => ({ bar: bar(d, { nav: 'back', lead: tile('sm', 's28'), title: 'Shiki Maintainer', sub: 'Preset · 2 unsaved changes' }),
    under: `<div style="padding:4px 12px 6px"><div class="seg"><button aria-selected="true">Settings</button><button>Test chat</button></div></div><nav class="tabs">${['Identity', 'Instructions', 'AI and model', 'Tools', 'Who can use it', 'Can ask', 'Limits'].map(t => `<button aria-selected="${t === 'Tools'}">${t}</button>`).join('')}</nav>`,
    body: `<div class="card" style="padding:4px 0"><div class="acc"><span class="ico">${I('eye-icon')}</span><span class="b"><span class="t">Read projects</span><span class="s">Read files in the ticked projects</span></span>${sw(true)}</div>
      <div class="acc" style="border-top:0;padding-top:0"><span style="width:30px"></span><span class="b" style="display:flex;gap:6px;flex-wrap:wrap"><span class="badge purple">${I('check-icon')}shiki</span><span class="badge">klangtech-army</span><span class="badge">api</span></span></div>
      <div class="acc"><span class="ico">${I('terminal-icon')}</span><span class="b"><span class="t">Edit projects and run commands</span><span class="s">Shown as Full access</span></span>${sw(true)}</div>
      <div class="acc"><span class="ico">${I('search-icon')}</span><span class="b"><span class="t">Web search and pages</span><span class="s">Search the web and read pages</span></span>${sw(false)}</div>
      <div class="acc" style="opacity:.55"><span class="ico">${I('mk-chat')}</span><span class="b"><span class="t">Slack <span class="badge sakura">Asks first</span></span><span class="s">Off for Biz in Tools and access</span></span>${sw(false)}</div></div>`,
    foot: `<footer class="foot pinned">${btn('Discard')}${btn('Save', 'primary')}</footer>` }) })

page({ id: 'new-bot', title: 'New bot', before: 'new-bot',
  notes: ['A full-screen sheet; character and colour pickers are 44px targets.', 'Name, instructions and model are 16px fields; Create bot is pinned at the bottom.'],
  screen: d => ({ body: '', layer: sheet({ full: true, title: 'New bot', sub: 'from Shiki Maintainer', body: `${h('Start from')}<div class="tabs" style="padding:0 0 4px"><button aria-selected="true">Shiki Maintainer</button><button>Blank</button></div>
    ${h('Character')}<div style="display:flex;gap:6px;flex-wrap:wrap">${['mochi', 'kitsune', 'kumo', 'hoshi', 'tama', 'ofuda'].map((k, i) => `<button class="ib${i === 1 ? ' on' : ''}" style="--tone:var(--tone-peach)"><span class="tile s28" style="--tone:var(--tone-peach)">${spirit(k, 'peach')}</span></button>`).join('')}</div>
    ${h('Colour')}<div style="display:flex;gap:2px">${['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper'].map(t => `<button class="ib${t === 'peach' ? ' on' : ''}"><span style="width:24px;height:24px;border-radius:50%;background:var(--tone-${t})"></span></button>`).join('')}</div>
    <div style="height:10px"></div>${field('Name', input('Release notes bot'))}${field('Instructions', '<textarea class="input" rows="3">Write short release notes from the merged commits. Plain words, no jargon.</textarea>')}${field('Model', select('Claude Sonnet 4.6'))}`, foot: btn('Cancel') + btn('Create bot', 'primary') }) }) })

page({ id: 'groups', title: 'New group', before: null,
  notes: ['Drawn from client/group-chat.ts and `shiki groups add`. Reached from New chat (“bot or group”).', 'Tick 2 to 8 bots; the first ticked leads. Rows are 48px with a check on the right.'],
  screen: d => ({ body: '', layer: sheet({ full: true, title: 'New group', sub: 'Bots for your role', body: `${field('Name', input('Repo crew'))}${h('Bots · 2 to 8, the first leads')}<div class="list">${opt({ lead: tile('sm', 's28'), t: 'Shiki Maintainer', s: 'Leads the group', end: `<span class="check">${I('check-icon')}</span>` })}${opt({ lead: tile('mm', 's28'), t: 'Moni Maintainer', s: 'General', end: `<span class="check">${I('check-icon')}</span>` })}${opt({ lead: tile('shiki', 's28'), t: 'Shiki', s: 'Built in', end: '<span class="check"></span>' })}${opt({ lead: tile('biz', 's28'), t: 'Biz grill bot', s: 'From Biz preset', end: '<span class="check"></span>' })}</div><p class="lede" style="margin-top:10px">With team mode on you can also add people of your role.</p>`, foot: btn('Cancel') + btn('Make group', 'primary') }) }) })

const taTabs = sel => `<nav class="tabs" style="padding:2px 0 10px">${[['By role', ''], ['Connectors', '4'], ['MCP servers', '2']].map(([t, n]) => `<button aria-selected="${t === sel}">${t}${n ? `<small>${n}</small>` : ''}</button>`).join('')}</nav>`
const connCard = (logo, name, state, ok, roles, bots, action) => `<div class="card"><div class="ch"><span class="ico">${logo}</span><div class="b"><h3>${name}</h3><div class="meta"><span class="state ${ok ? 'ok' : 'wait'}">${state}</span></div></div><span class="more">${I('more-icon')}</span></div><p class="why">Allowed for ${roles} · ${bots}</p>${btn(action, ok ? 'block' : 'soft block')}</div>`
page({ id: 'connectors', title: 'Connectors', before: 'connectors',
  notes: ['Tools and access keeps its three tabs; Connectors is a column of cards, two across from 600px.', 'Each card has one full-width action instead of two small buttons.'],
  screen: d => ({ bar: bar(d, { title: 'Tools and access', sub: 'Shared server connections' }),
    body: `${taTabs('Connectors')}<div class="grid2">${connCard(I('mk-chat'), 'Slack', 'Not connected', false, 'Admin, Biz', 'no bots yet', 'Connect')}${connCard(I('folder-icon'), 'Google Drive', 'Not connected', false, 'Admin', 'no bots yet', 'Connect')}${connCard(eng('clickup'), 'ClickUp', 'Connected', true, 'Admin, PO', '2 bots', 'Manage')}${connCard(I('branch-icon'), 'GitHub', 'Not connected', false, 'Admin, Dev', 'no bots yet', 'Connect')}</div>${btn('Browse marketplace', 'block', 'store-icon')}` }) })

page({ id: 'my-connections', title: 'My connections', before: 'my-connections',
  notes: ['The dialog’s rows squeezed “Not connected” into three lines; each row now has one 44px button on the right.', 'ClickUp’s second choice (“Use the plugin’s token”) moves under the row.'],
  screen: d => ({ body: '', layer: sheet({ full: true, title: 'My connections', body: `<p class="lede">Bots you chat with use your own logins. Nobody else’s chats use them.</p><div class="list">${row({ lead: `<span class="ico">${I('mk-chat')}</span>`, t: 'Slack', s: 'Not connected', e: btn('Connect', 'small') })}${row({ lead: `<span class="ico">${I('folder-icon')}</span>`, t: 'Google Drive', s: 'Not connected', e: btn('Connect', 'small') })}${row({ lead: `<span class="ico">${eng('clickup')}</span>`, t: 'ClickUp', s: 'Using the shared login', e: btn('Connect', 'small') })}<button class="tl" style="padding-left:52px;display:block">Use the plugin’s token</button>${row({ lead: `<span class="ico">${I('branch-icon')}</span>`, t: 'GitHub', s: '<span style="color:var(--green-ink)">Connected</span> · lynchz', e: btn('Disconnect', 'small') })}</div><p class="lede" style="margin-top:12px">Sign-in for Slack and Google Drive works only on the computer running Shikidan, or at an address an admin sets.</p>`, foot: btn('Done', 'primary') }) }) })

page({ id: 'mcp', title: 'MCP servers', before: null,
  notes: ['Drawn from client/mcp-dialog.ts and tools-access.ts. The table becomes rows with a status tag.', 'Add an MCP server is a bottom sheet; the command field is 16px mono so iPhone does not zoom.'],
  screen: d => ({ bar: bar(d, { title: 'Tools and access', sub: 'MCP servers' }),
    body: `${taTabs('MCP servers')}<div class="list">${row({ lead: `<span class="ico">${I('code-icon')}</span>`, t: 'github', s: '<span class="mono">npx -y @modelcontextprotocol/server-github</span>', e: '<span class="state ok">Working</span>', more: true })}${row({ lead: `<span class="ico">${I('code-icon')}</span>`, t: 'linear', s: '<span class="mono">https://mcp.linear.app/sse</span>', e: '<span class="state bad">Hasn’t worked yet</span>', more: true })}</div><div style="height:10px"></div>${btn('Add server', 'block', 'plus-icon')}`,
    layer: sheet({ title: 'Add an MCP server', body: `${field('Name', input('sentry'))}${field('Command or URL', input('npx -y @sentry/mcp-server', { mono: true }))}${btn('Test connection', 'block', 'mk-refresh')}<p class="lede" style="margin-top:8px">Bots use it only when it is switched on for the bot and allowed for the role.</p>`, foot: btn('Cancel') + btn('Add server', 'primary') }) }) })

const accRow = (t, s, k, l) => `<div class="acc"><span class="b"><span class="t">${t}</span>${s ? `<span class="s">${s}</span>` : ''}</span><button class="pick ${k}"><span>${l}${I('chevron-icon')}</span></button></div>`
page({ id: 'tools-access', title: 'Tools and access', before: 'tools-access',
  notes: ['The role × tool matrix becomes one role at a time: pick the role, then each tool is a row with its state.', 'Tapping a state opens a sheet (Allowed, Asks first, Off) that names the bots it affects.'],
  screen: d => ({ bar: bar(d, { title: 'Tools and access', sub: 'What each role’s bots may do' }),
    body: `${taTabs('By role')}<div class="seg" style="margin-bottom:12px">${['Admin', 'Biz', 'PO', 'Dev'].map(r => `<button aria-selected="${r === 'Biz'}">${r}</button>`).join('')}</div><div class="list">${accRow('Read projects', 'shiki, klangtech-army', 'allowed', 'Allowed')}${accRow('Edit projects and run commands', '', 'off', 'Off')}${accRow('Terminal', '', 'off', 'Off')}${accRow('Web search and pages', '', 'allowed', 'Allowed')}${accRow('Slack · read', '', 'ask', 'Asks first')}${accRow('Slack · post', '', 'ask', 'Asks first')}${accRow('Google Drive', '', 'off', 'Off')}${accRow('ClickUp', '', 'allowed', 'Allowed')}${accRow('GitHub', '', 'off', 'Off')}</div><p class="matrix-note">Admin always has every tool.</p>` }) })

const settingsBody = (armed = false) => `${h('Look')}<div class="list"><div class="acc"><span class="b"><span class="t">Dark theme</span></span>${sw(false)}</div><div class="acc"><span class="b"><span class="t">Background motion</span><span class="s">Off on phones to save battery</span></span>${sw(false)}</div></div>
  ${h('Team')}<div class="list">${row({ t: 'Team mode · Off', s: 'Manage in Users', chev: true })}</div>
  ${h('This computer')}<div class="list"><div class="acc"><span class="b"><span class="t">Address</span><span class="s mono">127.0.0.1:7777</span></span>${btn('Copy', 'small', 'copy-icon')}</div><div class="acc"><span class="b"><span class="t">API token</span><span class="s mono">skd_••••••••3f9a</span></span>${btn('Reveal', 'small')}${armed ? btn('Rotate? Tap again', 'small armed') : btn('Rotate', 'small danger')}</div></div>
  ${h('Chat home')}<div style="display:flex;gap:6px">${input('~/work', { mono: true })}${btn('Save')}</div>
  ${h('Command prompts')}<div class="list">${opt({ t: 'Use my Claude settings', end: '<span class="radio on"></span>' })}${opt({ t: 'Never ask', end: '<span class="radio"></span>' })}</div>
  ${h('Flows')}<div class="list"><div class="acc"><span class="b"><span class="t">Ask me before a flow runs</span><span class="s">When off, flows start as soon as an AI picks them</span></span>${sw(true)}</div></div>`
page({ id: 'settings', title: 'Settings', before: 'settings',
  notes: ['The settings dialog becomes a full page with grouped rows; nothing floats over the chat.', 'Chat home and the token are 16px fields; Copy, Reveal and Rotate are 36px buttons with 44px tap areas.'],
  screen: d => ({ bar: bar(d, { title: 'Settings' }), body: settingsBody() }) })

page({ id: 'users', title: 'Users', before: 'users',
  notes: ['Drawn with team mode on (the fake server has it off, see the before shot). The people table becomes rows: avatar, name, email, role tag, ⋯.', 'Role change, Reset password and Remove are in the row’s ⋯ sheet; Add user is the + in the bar.'],
  screen: d => ({ bar: bar(d, { title: 'Users', sub: 'Team mode on · 4 people', actions: [ib('plus-icon', 'Add user')] }),
    body: `<div class="card" style="display:flex;align-items:center;gap:10px"><div style="flex:1;min-width:0"><h3>Team mode is on</h3><div class="meta">Everyone signs in with email and password</div></div>${sw(true)}</div><label class="search">${I('search-icon')}<input placeholder="Find a person"></label>
    <div class="list">${[['YO', 'You', 'owner · you@kumo.co', 'admin', 'Admin'], ['MT', 'Mai Tanaka', 'mai@kumo.co · 14 chats', 'biz', 'Biz'], ['PS', 'Pim Suwan', 'pim@kumo.co · 3 chats', 'po', 'PO'], ['KN', 'Krit Na', 'krit@kumo.co · active now', 'dev', 'Dev']].map(([i, n, s, r, l]) => row({ lead: `<span class="av" style="width:34px;height:34px;font-size:11px;color:var(--text-strong);background:var(--role-${r})">${i}</span>`, t: n, s, e: `<span class="badge r-${r}">${l}</span>`, more: true })).join('')}</div>` }) })

page({ id: 'pages', title: 'Pages', before: null,
  notes: ['Drawn from client/pages-panel.ts. The Pages panel becomes a full page: this chat or all chats, newest first.', 'Each page row shows its version count; tap opens the viewer.'],
  screen: d => ({ active: 'shiki', bar: bar(d, { nav: 'back', title: 'Pages', sub: 'Shiki' }),
    body: `<label class="search">${I('search-icon')}<input placeholder="Find a page"></label><div class="seg" style="margin-bottom:12px"><button aria-selected="true">This chat</button><button>All chats</button></div><div class="list">${[['Release notes · Dec 21', 'v2 · 13:20'], ['Composer keyboard timeline', 'v1 · 12:58'], ['Safari text-size probe', 'v3 · 11:42']].map(([t, s]) => row({ lead: '<span class="thumb" style="width:44px;height:34px;flex:none;border-radius:6px;background:linear-gradient(var(--purple-bg) 0 35%, var(--field) 35%)"></span>', t, s, more: true })).join('')}</div>` }) })

page({ id: 'page-viewer', title: 'Page viewer', before: null,
  notes: ['Drawn from client/page-viewer.ts. A page opens full screen with Preview and Code tabs.', 'Download and Copy are in the bar and ⋯; versions are a chip under the title.'],
  screen: d => ({ active: 'shiki', bar: bar(d, { nav: 'back', title: 'Release notes · Dec 21', sub: 'v2 of 2 · Shiki', actions: [ib('export-icon', 'Download')] }),
    under: `<div style="padding:4px 12px 8px"><div class="seg"><button aria-selected="true">Preview</button><button>Code</button></div></div>`,
    body: `<div class="pv"><div class="hero"></div>${['92%', '80%', '86%', '60%', '90%', '74%', '84%', '50%'].map(w => `<div class="ln" style="width:${w}"></div>`).join('')}<div style="display:flex;gap:8px;margin-top:10px"><div class="hero" style="flex:1;height:60px"></div><div class="hero" style="flex:1;height:60px"></div></div></div>` }) })

page({ id: 'history', title: 'History / search', before: 'history',
  notes: ['Search box is 16px; results are compact rows with the bot’s face, two lines of the match and the time.', 'History is also a tile in the Sessions list.'],
  screen: d => ({ active: 'history', bar: bar(d, { title: 'History', sub: '42 chats' }),
    body: `<label class="search">${I('search-icon')}<input value="composer"><span class="n">4 found</span></label><div class="list">${[['sm', 'Composer jumps on iPhone', 'Why does the <mark>composer</mark> jump when the iPhone keyboard opens?', 'Today'], ['shiki', 'Release notes', 'It lists the keyboard fix, the <mark>composer</mark> caret fix and the new probe overlay.', 'Today'], ['mm', 'MoNi keyboard', 'MoNi has its own <mark>composer</mark>, so the iPhone fix doesn’t reach it.', 'Mon'], ['sm', 'Split pane flake', 'The split-pane test typed into the <mark>composer</mark> before the pane loaded.', 'Sun']].map(([b, t, p, time]) => `<div class="hist" style="display:flex;gap:10px">${tile(b, 's28')}<div style="flex:1;min-width:0"><div class="t1"><b>${t}</b><time>${time}</time></div><p>${p}</p></div></div>`).join('')}</div>` }) })

page({ id: 'sign-in', title: 'Sign in', before: 'sign-in',
  notes: ['Same page as the Nov 26 design, sized down: 18px title, 16px fields, 48px button.', 'On Duo open it stays one centred card; there is no Sessions list before sign-in.'],
  screen: d => ({ bare: true, raw: `<div class="app"><div class="scroll flush"><div class="signin"><img src="assets/logo-wide.png" alt="Shikidan"><div class="card"><span class="spirit">${tile('biz', 's52').replace('class="tile s52"', 'class="tile s52" style="--tone:var(--tone-sakura);background:transparent"')}</span><h1>Sign in to <em>your team.</em></h1><p class="sub">Ask your admin if you don’t have an account yet.</p>${field('Email', input('you@kumo.co', { ph: true }))}${field('Password', input('password12345', { type: 'password' }))}${btn('Sign in', 'soft block')}<p class="fine">You’ll stay signed in on this device for 7 days.</p><p class="fine" style="margin-top:4px"><button class="tl" style="min-height:44px">Forgot your password?</button></p></div></div></div></div>` }) })

page({ id: 'change-password', title: 'Change password', before: null,
  notes: ['Drawn from client/change-password.ts (team mode only). A bottom sheet with three 16px password fields.', 'Errors show under the field they belong to.'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', 'Answered · 13:20'), scroll: 'end', body: doneChat(), foot: composer(),
    layer: sheet({ title: 'Change password', body: `${field('Current password', input('oldpassword1', { type: 'password' }))}${field('New password', input('newpassword12', { type: 'password' }))}${field('Confirm new password', input('newpassword1', { type: 'password' }))}<p class="lede" style="color:var(--danger);margin-top:-6px">The passwords don’t match.</p>`, foot: btn('Cancel') + btn('Change password', 'primary') }) }) })

page({ id: 'account', title: 'Account menu', before: 'account',
  notes: ['The account popover becomes a bottom sheet opened from the footer of the Sessions list.', 'Dark theme is a switch row; Sign out sits last, below a divider.'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', 'Answered · 13:20'), scroll: 'end', body: doneChat(), foot: composer(),
    layer: sheet({ lead: '<span class="sesfoot" style="border:0;padding:0"><span class="ini">Y</span></span>', title: 'You', sub: 'Signed in as Admin', body: `${opt({ icon: 'users-icon', t: 'Users' })}${opt({ icon: 'key-icon', t: 'Tools and access' })}${opt({ icon: 'link-icon', t: 'My connections' })}${opt({ icon: 'settings-icon', t: 'Settings' })}${opt({ icon: 'down-icon', t: 'Update Shikidan', end: '<span class="badge purple">New</span>' })}<div class="div"></div>${opt({ icon: 'moon-icon', t: 'Dark theme', end: sw(false) })}${opt({ icon: 'lock-icon', t: 'Change password' })}${opt({ icon: 'signout-icon', t: 'Sign out' })}` }) }) })

const desktopShot = `<div class="screen" style="height:100%"><div class="win" style="left:6%;top:10%;width:58%;height:62%"></div><div class="win" style="left:38%;top:30%;width:52%;height:56%"></div><span class="cursorx" style="left:60%;top:52%"></span></div>`
page({ id: 'plugin-window', title: 'Plugin window / computer window (docked)', before: null,
  notes: ['Drawn from client/plugins/plugin-window*.ts. On a phone the window docks under the top bar at 40% height; the chat and composer stay visible below it.', 'Its own bar has collapse, full screen and close; collapsed it is a 44px strip. Only one window docks at a time.'],
  screen: d => ({ active: 'sm', bar: chatBar(d, 'sm', 'Using the computer', true), dock: `<div class="dock" style="height:40%;border-top:0;border-bottom:1px solid var(--line)"><div class="dh">${I('agents-icon')}<span>Computer · Shiki Maintainer</span>${ib('down-icon', 'Collapse')}${ib('expand-icon', 'Full screen')}${ib('close-icon', 'Close')}</div><div style="flex:1;min-height:0;display:flex;flex-direction:column">${desktopShot}</div><div style="height:10px"></div></div>`, scroll: 'end', body: runningChat(), foot: composer() }) })

page({ id: 'plugin-screen', title: 'Plugin screen (ClickUp board)', before: null,
  notes: ['Drawn from the triage notes and client/plugins/plugin-screen.ts. The plugin screen fills the pane and is told it is on a phone, so ClickUp shows one status column at a time with tabs.', 'From 600px two columns fit side by side.'],
  screen: d => ({ active: 'board', bar: bar(d, { lead: `<span class="ico">${eng('clickup')}</span>`, title: 'ClickUp board', sub: 'Planning · klangtech', actions: [ib('sliders-icon', 'Filters')] }),
    under: `<nav class="tabs">${[['Open', 19], ['In progress', 4], ['Review', 2], ['Done', 31]].map(([t, n], i) => `<button aria-selected="${i === 0}">${t}<small>${n}</small></button>`).join('')}</nav>`,
    body: `<div class="grid2"><div>${[['[Army] Migrate Script ตรวจสอบยอด', 'ML', '#8062bd'], ['[api] รายงานตรวจข้อมูลหลังข้าย (ข้อ 11)', 'PS', '#3f7352'], ['[Super Admin] HerMEZ settings page', 'KN', '#a13f58'], ['[Army] Moni export filter', 'MT', '#6b4fb0']].map(([t, a, c]) => `<div class="task"><b>${t}</b><small><span class="av" style="background:${c}">${a}</span>klangtech-army · 2d</small></div>`).join('')}</div><div>${[['[Shikidan] iPhone composer flashes', 'YO', '#8062bd'], ['[api] Report job times out', 'KN', '#a13f58']].map(([t, a, c]) => `<div class="task"><b>${t}</b><small><span class="av" style="background:${c}">${a}</span>In progress · today</small></div>`).join('')}</div></div>` }) })

page({ id: 'marketplace', title: 'Marketplace', before: 'marketplace',
  notes: ['List first: installed plugins, then each marketplace’s plugins, as 48px rows.', 'Tapping a row opens its detail page (next section) instead of tall, narrow cards.'],
  screen: d => ({ bar: bar(d, { title: 'Marketplace', sub: 'Boards and tools added to your cockpit' }),
    body: `${h('Installed', 2)}<div class="list">${row({ lead: `<span class="ico">${eng('clickup')}</span>`, t: 'ClickUp board', s: 'Isolated · v1.7.0', chev: true })}${row({ lead: `<span class="ico">${I('roster-flow')}</span>`, t: 'fixstack', s: 'Isolated · v0.1.8', chev: true })}</div>
    ${h('Available · lynchzdev marketplace', 2)}<div class="list">${row({ lead: `<span class="ico">${I('q-clock')}</span>`, t: 'Hello board', s: 'Template: a small trusted plugin to copy', chev: true })}${row({ lead: `<span class="ico">${I('q-queue')}</span>`, t: 'Card pipeline', s: 'Ready to use for KlangTech: the biz-gate agent', chev: true })}</div><div style="height:10px"></div>${btn('Add from a link', 'block', 'plus-icon')}` }) })

page({ id: 'marketplace-detail', title: 'Marketplace: plugin detail', before: null,
  notes: ['Drawn from client/plugins/marketplace.ts. One plugin per page: what it is, what it asks for, how it runs.', 'Enabled and “Let team members use its screen” are switches; Uninstall needs a second tap.'],
  screen: d => ({ bar: bar(d, { nav: 'back', title: 'ClickUp board', sub: 'Installed · v1.7.0' }),
    body: `<div style="display:flex;gap:12px;align-items:center;margin:6px 2px 12px"><span class="ico" style="width:52px;height:52px;flex-basis:52px;border-radius:14px">${eng('clickup').replace('<img', '<img style="width:26px;height:26px"')}</span><div style="min-width:0"><div class="ptitle" style="margin:0">ClickUp board</div><div style="display:flex;gap:4px;margin-top:4px"><span class="badge">${I('mk-shield')}Isolated</span><span class="badge green">Enabled</span></div></div></div>
    <p class="lede" style="font-size:13.5px;color:var(--text)">See a ClickUp board and start a chat or terminal on any task.</p>
    ${h('It asks for')}<div class="list">${row({ lead: `<span class="ico">${I('mk-key')}</span>`, t: 'Keep its own settings', s: 'Your ClickUp token, stored for this plugin only' })}${row({ lead: `<span class="ico">${I('mk-link')}</span>`, t: 'api.clickup.com', s: 'Nothing else on the internet.' })}</div>
    ${h('How it runs')}<div class="list"><div class="acc"><span class="b"><span class="t">Enabled</span></span>${sw(true)}</div><div class="acc"><span class="b"><span class="t">Let team members use its screen</span></span>${sw(false)}</div></div><div style="height:12px"></div><div class="btns">${btn('Check for update', '', 'mk-refresh')}${btn('Uninstall', 'danger')}</div>` }) })

page({ id: 'toasts', title: 'Toasts and Undo', before: 'tools-access',
  notes: ['A toast floats above the composer or the pinned buttons, never over them; when the change can be undone it carries one 44px Undo.', 'Shown on Tools and access, where changing a state already offers Undo today.'],
  screen: d => ({ bar: bar(d, { title: 'Tools and access', sub: 'What each role’s bots may do' }),
    body: `${taTabs('By role')}<div class="seg" style="margin-bottom:12px">${['Admin', 'Biz', 'PO', 'Dev'].map(r => `<button aria-selected="${r === 'Biz'}">${r}</button>`).join('')}</div><div class="list">${accRow('Read projects', 'shiki, klangtech-army', 'allowed', 'Allowed')}${accRow('Web search and pages', '', 'allowed', 'Allowed')}${accRow('Slack · read', '', 'ask', 'Asks first')}${accRow('Slack · post', '', 'off', 'Off')}${accRow('ClickUp', '', 'allowed', 'Allowed')}</div>`,
    toast: `<div class="toast">Slack · post is Off for Biz<button class="tl">Undo</button></div>` }) })

page({ id: 'confirm', title: 'Confirm buttons', before: 'settings',
  notes: ['Risky buttons (Rotate, Delete chat, Remove, Uninstall) turn red and say what a second tap does; they reset after 4 seconds.', 'The armed button keeps its 44px tap area and does not move the layout.'],
  screen: d => ({ bar: bar(d, { title: 'Settings' }), body: settingsBody(true) }) })

page({ id: 'composer-draft', title: 'Composer: long draft and attachments', before: 'chat',
  notes: ['The composer grows with the text up to 140px, then scrolls inside; the caret stays in view.', 'Attachments sit in a tray row inside the composer, each with a 44px remove area.'],
  screen: d => ({ active: 'sm', bar: chatBar(d, 'sm', 'Answered · 13:40'), scroll: 'end', body: doneChat().replaceAll('Shiki<', 'Shiki Maintainer<').replace(tile('shiki', 's28'), tile('sm', 's28')),
    foot: composer({ send: '', text: 'Two more things: the caret hides when a long draft is open before the keyboard, and the split pane test is flaky again. Logs attached.', tray: attach('IMG_2214.png', '388 KB') + attach('split-pane.log', '12 KB', true) }).replace('<textarea rows="1"', '<textarea class="grown" rows="3"') }) })

page({ id: 'usage-limit', title: 'Usage limit: carry on with another AI', before: null,
  notes: ['Drawn from client/chat-continue.ts. When Claude stops at its limit, the reply ends with two 44px buttons.', 'Continue on the next AI is the main button; Pick another AI opens the AI sheet.'],
  screen: d => ({ active: 'sm', bar: chatBar(d, 'sm', 'Stopped · usage limit'), scroll: 'end',
    body: `<div class="conv"><div class="umsg">Run the full test suite and tell me what fails.</div><div class="umeta">14:02</div><div class="amsg" style="${tone('sm')}">${tile('sm', 's28')}<div class="b"><div class="who"><b>Shiki Maintainer</b><time>14:02</time></div><div class="tools"><div class="trow">${I('terminal-icon')}<b>Run</b><span class="tg">bun test</span><span class="ok">1,204 pass</span></div></div><p>Most files pass. I was reading the two failures in</p>
      <div class="banner bad" style="margin-top:4px"><div><strong>Claude hit its usage limit.</strong>It resets at 15:40. Codex can carry on with this conversation now.</div></div><div class="btns">${btn('Continue on Codex', 'primary')}${btn('Pick another AI')}</div></div></div></div>`, foot: composer() }) })

page({ id: 'bot-ask', title: 'A bot asks another bot', before: null,
  notes: ['Drawn from client/bot-asks.ts. The general bot’s answer is a nested card in its own colour, with the exact question and a Stop button.', 'The card is full width; its text is 13px so the nesting stays readable at 382.'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', 'Asking Moni Maintainer…', true), scroll: 'end',
    body: `<div class="conv"><div class="umsg">Does MoNi have the same keyboard bug?</div><div class="umeta">13:44</div><div class="amsg">${tile('shiki', 's28')}<div class="b"><div class="who"><b>Shiki</b><span class="st now">Asking</span></div><p>I’ll ask the MoNi bot, it knows that repo.</p>
      <div class="tools" style="${tone('mm')};padding:10px 12px"><div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">${tile('mm', 's28')}<b style="font-size:13px;color:var(--text-strong);flex:1;min-width:0">Moni Maintainer</b><span class="badge">General bot</span></div><p style="font-size:12.5px;color:var(--muted);margin:0 0 6px">Asked: Does MoNi’s composer move when the iPhone keyboard opens?</p><p style="font-size:13px;margin:0 0 8px">Yes. MoNi measures the window height once, so the composer sits under the keyboard until you scroll<span class="cursor"></span></p><div style="display:flex;align-items:center;gap:8px"><span class="act" style="margin:0;flex:1">Answering…</span>${btn('Stop', 'small danger', 'stop-icon')}</div></div></div></div></div>`, foot: composer() }) })

page({ id: 'test-chat', title: 'Bot settings: Test chat', before: 'test-chat',
  notes: ['The second tab of bot settings. Test turns show tool cards and Needs your OK cards; a test chat never posts.', 'The note under the box says the test isn’t saved and uses real AI time.'],
  screen: d => ({ bar: bar(d, { nav: 'back', lead: tile('sm', 's28'), title: 'Shiki Maintainer', sub: 'Preset · 2 unsaved changes', actions: [ib('mk-refresh', 'Restart the test chat')] }),
    under: `<div style="padding:4px 12px 6px"><div class="seg"><button>Settings</button><button aria-selected="true">Test chat</button></div></div>`, scroll: 'end',
    body: `<div class="conv"><div class="umsg">Post today’s fixes to #shiki-dev</div><div class="umeta">Testing as Admin</div><div class="amsg" style="${tone('sm')}">${tile('sm', 's28')}<div class="b"><div class="tools"><div class="trow">${I('file-icon')}<b>Read</b><span class="tg">git log --since=today</span><span class="ok">6 commits</span></div></div><div class="okcard"><div class="hd">${I('mk-chat')}Post to #shiki-dev in Slack<span class="badge sakura">Asks first</span></div><div class="pay">Today: composer caret fix, Safari text size, probe overlay.</div><div class="btns">${btn('Post', 'primary')}${btn('Edit')}${btn('Skip')}</div><p class="lede" style="margin:8px 0 0">Test chats never post</p></div></div></div></div>`,
    foot: composer({ ph: 'Try it before you save' }) + '<p class="lede" style="margin:6px 4px 0;text-align:center">Not saved to history. Uses real AI time; connectors run read-only.</p>' }) })

page({ id: 'studio-rules', title: 'Studio: Rules', before: 'studio-rules',
  notes: ['Rules are read-only on phones: the text every workflow step gets, in a 12px mono box that scrolls.', 'Changing them is editor work, so Edit rules opens the bigger-screen card.'],
  screen: d => ({ active: 'studio', bar: bar(d, { title: 'Studio', sub: 'Workflows, AIs, runs and rules' }),
    body: `${studioTabs('Rules')}<p class="ptitle">Rules every workflow follows</p><p class="lede">Required rules apply to every step. Editing a workflow cannot remove them.</p><div class="codebox" style="margin-bottom:12px">You are a Shikidan worker. Work only on the current node in the assigned workspace.\nNever dispatch jobs, post plans to Shikidan, call cockpit APIs, or start other workflow nodes.\nFollow repository instructions and the user’s scope. Use only configured tools and credentials.\nDo not expose secrets in output or evidence.\nDo not commit, push, deploy, or perform destructive actions unless the node asks for it.</div>${btn('Edit rules', 'block', 'pencil-icon')}` }) })

page({ id: 'terminal-find', title: 'Terminal: find', before: 'terminal',
  notes: ['Find replaces the terminal bar while it is open: a 16px search box, the match count, up and down, close.', 'Matches are highlighted in the output.'],
  screen: d => ({ active: 'term', raw: `<div class="app"><header class="tbar">${ib('back-icon', 'Close find')}<label class="search" style="flex:1;min-width:0;margin:0;min-height:38px">${I('search-icon')}<input value="composer"></label><span class="n" style="white-space:nowrap;padding:0 4px">2 of 5</span>${ib('up-icon', 'Previous')}${ib('down-icon', 'Next')}</header><div class="term">${termLines.replaceAll('composer', '<mark style="background:#f2d98a;color:#344155;border-radius:2px">composer</mark>')}</div><div class="keys"><button class="key attach">${I('clip-icon')}Attach</button>${['Esc', 'Tab', 'Ctrl', '^C', '↑', '↓', '←', '→', 'Paste'].map(k => `<button class="key">${k}</button>`).join('')}</div></div>` }) })

page({ id: 'queue-add', title: 'Queue: add an item', before: null,
  notes: ['Drawn from client/queue-dialog.ts. Add to queue is a full-screen sheet: source, task link, folder, flow and position.', 'The task link box is 16px; Next up and End of queue are a two-way switch.'],
  screen: d => ({ ...queueScreen(d), layer: sheet({ full: true, title: 'Add to queue', body: `${field('Source', select('ClickUp board'))}${field('Task link or id', input('Paste a task link or id', { ph: true }))}${field('Build in', select('~/work/shiki'))}<p class="lede" style="margin-top:-6px">Shikidan builds it in its own worktree.</p>${field('Flow', select('Default flow'))}<div class="field"><span>Position</span><div class="seg"><button aria-selected="true">Next up</button><button>End of queue</button></div></div>`, foot: btn('Cancel') + btn('Add to queue', 'primary') }) }) })

page({ id: 'queue-land', title: 'Queue: ship a finished item', before: null,
  notes: ['Drawn from client/queue-land.ts. Shipping from a phone is a key job: the preflight log scrolls in a box, and Confirm is pinned at the bottom.', 'Report sends the log back without shipping.'],
  screen: d => ({ ...queueScreen(d), layer: sheet({ full: true, title: 'Ship this item', sub: '[Shikidan] iPhone composer flashes while typing', body: `<div class="banner ok"><div><strong>Preflight passed</strong>Tests, type checks and the rebase onto main are clean.</div></div>${h('Preflight log')}<div class="codebox">$ bun test\n<span class="s">1,204 pass</span>, 0 fail\n$ bun run typecheck:studio\n<span class="s">ok</span>\n$ git rebase origin/main\n<span class="s">Successfully rebased</span>\n<span class="k">4 commits</span> ready to push to main</div>`, foot: btn('Report') + btn('Confirm', 'primary') }) }) })

page({ id: 'plugin-launch', title: 'Start a chat from a plugin', before: null,
  notes: ['Drawn from server/views/shell.ts (#plugin-launch). A full-screen sheet; the task it came from shows as a chip at the top.', 'AI, model, folder and first message are 16px fields; Start chat is pinned.'],
  screen: d => ({ active: 'board', body: '', layer: sheet({ full: true, title: 'Start chat', sub: 'From ClickUp board', body: `<div class="att" style="margin-bottom:12px"><span class="th file">${I('file-icon')}</span><span>[Army] Moni export filter <small>task</small></span></div>${field('AI', select('Claude'))}${field('Model', input('Engine default', { ph: true }))}${field('Working directory', input('~/work/klangtech-army', { mono: true }))}${field('First message (optional)', input('Read the task, then propose a plan', { ph: true }))}`, foot: btn('Start chat', 'primary') }) }) })

page({ id: 'projects', title: 'Projects', before: null,
  notes: ['Drawn from client/projects-dialog.ts. Projects is a full-screen sheet: the list, then one project per page.', 'Repos found in Chat home are ticked as 48px rows.'],
  screen: d => ({ body: '', layer: sheet({ full: true, title: 'Edit project', sub: 'Projects', body: `${field('Name', input('Shikidan'))}${field('Description', '<textarea class="input" rows="2">The cockpit app, its plugins and the auth plugin.</textarea>')}${h('Repos in Chat home')}<div class="list">${opt({ icon: 'folder-icon', t: 'shiki', s: '~/work/shiki', end: `<span class="check">${I('check-icon')}</span>` })}${opt({ icon: 'folder-icon', t: 'skd-plugin-auth', s: '~/work/skd-plugin-auth', end: `<span class="check">${I('check-icon')}</span>` })}${opt({ icon: 'folder-icon', t: 'klangtech-army', s: '~/work/klangtech-army', end: '<span class="check"></span>' })}</div><p class="lede" style="margin-top:10px">Every bot that ticks a project can read its repos.</p>`, foot: btn('Remove project', 'danger') + btn('Save project', 'primary') }) }) })

page({ id: 'update', title: 'Update Shikidan', before: null,
  notes: ['Drawn from client/update-dialog.ts. A bottom sheet that shows each step in plain words while Shikidan updates and restarts.', 'Stop waiting closes the sheet; the update carries on.'],
  screen: d => ({ active: 'shiki', bar: chatBar(d, 'shiki', 'Answered · 13:20'), scroll: 'end', body: doneChat(), foot: composer(),
    layer: sheet({ title: 'Update Shikidan', body: `<ol class="steps">${[['done', 'Checking for a new version…', '4 new changes on main'], ['done', 'Moving to the new version…', 'b0830d11 → 78445d0e'], ['run', 'Restarting on the new version…', 'Replies that are running finish first']].map(([st, t, x]) => `<li><div class="step ${st}"><span class="mark">${st === 'done' ? I('check-icon') : ''}</span><span class="b"><span class="t">${t}</span><span class="s">${x}</span></span></div></li>`).join('')}</ol><div style="height:8px"></div>${btn('Stop waiting', 'block')}` }) }) })

page({ id: 'reset-password', title: 'Choose a password (reset link)', before: null,
  notes: ['Drawn from server/views/reset-password.ts. The page a reset or invite link opens: one 16px password field and one button.', 'Same card and dot background as Sign in.'],
  screen: d => ({ bare: true, raw: `<div class="app"><div class="scroll flush"><div class="signin"><img src="assets/logo-wide.png" alt="Shikidan"><div class="card" style="padding-top:20px"><h1>Choose a password</h1><p class="sub">At least 10 characters. You’ll sign in with it next.</p>${field('New password', input('newpassword12', { type: 'password' }))}${btn('Save password', 'soft block')}</div></div></div></div>` }) })
