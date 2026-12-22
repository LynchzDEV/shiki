import { settingsCard, withSettingsCards, type SettingsCardView } from './settings-card'
import { renderMarkdown, type MarkdownOptions } from './markdown'
import { lastAsk } from './ask-block'
import type { QuestionCardHandle, QuestionCardOptions } from './ask-card'
import { blendColor, morph, reveal, rollText } from './morph'
import { PHONE_QUERY, copyButton, isMobileLayout, onMobileLayoutChange, isPhoneVersion, enterIntent, errorText, getJson, openChatHome, postJson, readArray, providerIcon, shellQuote, showInBackground, stored } from './shared'
import { type LaunchProvider } from './shell-launch'
import { POWER, botCardParts, readFeed, type BotAsk, type BotLook, type BotsFeed, type PickerBot } from './bot-picker'
import { createOutcomeStrip } from './outcome-strip'
import { BOT_GONE, EARLIER_STEP, SHIKIDAN_BOT_ID, chatBot, drawnStart, foldLine, toolFold, turnStatus, type ChatBot, chatModeChoice, chatSignal, costText, filterSlashCommands, groupMentions, headStatus, historyAction, historyDay, historyLabel, historyOpen, PRIVATE_TERMINAL, botMentions, liveStep, mentionMarks, mentionToken, parseAgentReport, runningLabel, WAITING_FOR_OK, slashQuery, teamRows, titleFrom, turnTime, turnsFrom, replyParts, type AgentJob, type ChatCommand, type HistoryItem, type PermissionView, type TeamRow, type ThreadMessage, type Turn, type TurnJob } from './chat-view'
import { taskCard, taskDivider } from './chat-tasks'
import { ansiHtml, capOutput, type ToolCard, type ToolCardKind } from './tool-cards'
import { collectRowStates, followList, listStateOf, rowScrollOf, setListState, setRowScroll, trackListScroll, trackRowScroll, type ListState, type RowState } from './tool-row-scroll'
import { createLiveFeed, steadyLiveText, type LiveFeed } from './live-text'
import { isBadApple, playBadApple } from './badapple'
import { askCardBot, askGroups, runningAsk, type AskTurnView } from './ask-groups'
import { askCard, askerRow, type AskCardActions } from './bot-asks'
import { isAdmin, isPane } from './viewer'
import { type ChatPaneHead } from './chat-split'
import { approvalCard, expireApprovals, mayAnswer, type ApprovalDeps } from './approval-card'
import { me, type Me } from './people'
import { shownDropName } from '../server/drop-name'
import { answeringLine, castElement, castFaces, castSubline, type CastBot } from './group-cast'
import { NEW_CHAT_DRAFT, chatDrafts, groupDraftKey, type Draft } from './chat-drafts'
import { haveParam, heldChats, takeThread, type HeldThread } from './thread-held'
import { aisFor, paintAiPick, pickAi, pickedAi } from './chat-ai-pick'
import { continueControls, limitText } from './chat-continue'
import { markComposer, markedText } from './composer-marks'
import { headOfChoice, newestAnswer, readGroupChoices, readGroupHead, senderOf, skippedRow, speakerState, writesInGroup, type GroupChoice, type GroupHead } from './group-chat'

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement
const RUNNING_POLL_MS = 700
const STEP_FADE_MS = 300
const IDLE_POLL_MS = 5000
const JOINING_MS = 2000
const LOADER_DELAY_MS = 150
const TICK_MS = 1000
const ENGINE_COLORS: Record<string, string> = { claude: '#d4a091', glm: '#91b0dc', codex: '#bfd38b' }
const composer = $('composer') as HTMLFormElement
const message = $('message') as HTMLTextAreaElement
const send = composer.querySelector('.send') as HTMLButtonElement
const messages = $('messages')
function readComposer(): Draft {
  const draft: Draft = { text: message.value, attachments: [] }
  dispatchEvent(new CustomEvent('quiet:collect-attachments', { detail: draft }))
  return draft
}

const drafts = chatDrafts({
  read: readComposer,
  clear: () => { message.value = ''; message.style.height = ''; dispatchEvent(new Event('quiet:message-clear')) },
  restore: (draft) => dispatchEvent(new CustomEvent('quiet:message-restore', { detail: draft })),
})
let navigation = 0
addEventListener('quiet:draft-key', (event) => { (event as CustomEvent<{ key: string }>).detail.key = drafts.owner() })
addEventListener('quiet:draft-append', (event) => {
  const { key, draft } = (event as CustomEvent<{ key: string; draft: Draft }>).detail
  drafts.append(key, draft)
})
const easterEgg = Object.assign(document.createElement('div'), { className: 'chat' })
messages.after(easterEgg)
const stage = document.querySelector('.stage') as HTMLElement
const outcomes = createOutcomeStrip()
composer.before(outcomes.element)
const toast = (detail: string): void => { dispatchEvent(new CustomEvent('quiet:toast', { detail })) }
const NO_CHAT_HOME = 'Set your projects folder in Chat home first.'

let root: string | null = null
let scopeSignature = ''
let rootBot: string | null | undefined
let historyBot: string | undefined
let rootOwner: string | null | undefined
let viewer: Me = { teamMode: false, role: 'admin', userId: null }
let sendWhenBotsLoad = false
let easterEggRun: AbortController | null = null
let rootCwd: string | null = null
let running = false
let pollTimer = 0
let tickTimer = 0
let generation = 0
let providers: LaunchProvider[] = []
let wasRunning = false
let agents: AgentJob[] = []
let shownTurns: Turn[] = []
let held: HeldThread | null = null
let refreshing: number | null = null
const recentThreads = heldChats(4)
let drawnFrom: number | null = null
let paintedFrom: number | null = null
let asks: AskTurnView[] = []
let askedBy: { id: string; name: string } | null = null
let askedIn: { id: string; title: string } | null = null
let shownProject: string | null = null
let feed: BotsFeed | null = null
let feedSignature = ''
let botChats: Array<{ id: string; bot: string; owner?: string }> = []
let chatGroups = new Map<string, string>()
let groupChoices: GroupChoice[] = []
let threadGroup: GroupHead | null = null
let openGroup: string | null = null
let chipSignature = ''
let refusedChat: string | null = null
let refusedDraft: Draft | null = null
let refusedFrom = NEW_CHAT_DRAFT
let headSignature = ''
let detail: { card: HTMLElement; link: HTMLButtonElement } | null = null
let stick = true
let revealTurn: string | null = null
let chatTitle = ''
let lastTop = 0
let readerUntil = 0
let readerHolds = false
let readerDragged = false
let gliding = false
let pinned = true
let loaderTimer = 0
let loadingChat = false
const questionCards = new Map<string, QuestionCardHandle>()
const answeredCards = new Map<string, string>()
const ANSWER_SENDING = 'sending'
const head = $('chat-head')
const notice = $('chat-notice')
const noticeText = notice.querySelector('.chat-notice-text > span')
const NOTICE_DEFAULT = noticeText?.textContent ?? ''
const noticeTitle = notice.querySelector('.chat-notice-text > strong')
const NOTICE_TITLE = noticeTitle?.textContent ?? ''
const noticeButton = $('chat-notice-new')
const NOTICE_BUTTON = noticeButton.innerHTML
const phone = { get matches(): boolean { return isPhoneVersion() } }

const choiceHead = (id: string | undefined): GroupHead | null => {
  const choice = groupChoices.find(entry => entry.id === id)
  return choice === undefined ? null : headOfChoice(choice)
}
const shownGroup = (): GroupHead | null => root !== null ? threadGroup ?? choiceHead(chatGroups.get(root)) : choiceHead(openGroup ?? undefined)
const shownBot = (): ChatBot | null => {
  const bot = rootBot === undefined ? historyBot : rootBot
  return root === null || bot === undefined ? null : chatBot(feed, bot, refusedChat === root)
}
const askThread = (): { by: { id: string; name: string }; in: { id: string; title: string } } | null => (askedBy === null || askedIn === null ? null : { by: askedBy, in: askedIn })
const chatOwner = (): string | null => rootOwner ?? botChats.find(chat => chat.id === root)?.owner ?? null
const APP_TOOL_PREFIX = 'mcp__shiki_apps__'
const approvalViewer = (): Pick<ApprovalDeps, 'viewerId' | 'readOnlyBy'> => ({ viewerId: viewer.userId, readOnlyBy: null })
function okLabel(turn: Turn): string | null {
  const pending = turn.running ? turn.approvals.filter(approval => approval.state === 'pending') : []
  if (pending.some(approval => mayAnswer(approval, approvalViewer()))) return WAITING_FOR_OK
  const other = pending[0]
  return other === undefined ? null : `Waiting for ${other.approverName ?? approvalViewer().readOnlyBy ?? 'the person who asked'}`
}
const liveLabel = (turn: Turn, now: number): string => okLabel(turn) ?? runningLabel(turn, now, askingName(turn))
const readOnly = (): boolean => {
  const group = shownGroup()
  if (group !== null) return !writesInGroup(group, viewer)
  return (shownBot()?.unavailable ?? null) !== null || askThread() !== null
}

function setSpirit(host: HTMLElement, look: BotLook, size: number, state: string, track = false): void {
  const spirit = host.querySelector('shiki-spirit') ?? host.appendChild(document.createElement('shiki-spirit'))
  for (const [name, value] of Object.entries({ kind: look.kind, palette: look.palette, size: String(size), state, 'aria-hidden': 'true' })) if (spirit.getAttribute(name) !== value) spirit.setAttribute(name, value)
  spirit.toggleAttribute('track', track)
}

function headChip(icon: string, label: string, tone: string): HTMLElement {
  const chip = Object.assign(document.createElement('span'), { className: 'chat-head-chip' })
  chip.style.setProperty('--chip', `var(--tone-${tone})`)
  chip.innerHTML = `<svg aria-hidden="true"><use href="#${icon}"/></svg>`
  chip.append(label)
  return chip
}

const headChips = (bot: ChatBot): HTMLElement[] => bot.power === null ? [] : [headChip(POWER[bot.power].icon, POWER[bot.power].label, 'paper'), ...(bot.web ? [headChip('search-icon', 'Web', 'sky')] : [])]

const aboutParts = (bot: ChatBot): HTMLElement[] => bot.description === '' ? [] : [Object.assign(document.createElement('span'), { className: 'chat-head-desc', textContent: bot.description })]

function paintChatsButton(count: number): void {
  const button = $('chat-chats')
  const label = `${count} chat${count === 1 ? '' : 's'}`
  button.hidden = count === 0
  button.setAttribute('aria-label', label)
  button.title = label
  button.innerHTML = `<svg aria-hidden="true"><use href="#history-icon"/></svg><span class="chat-chats-count" aria-hidden="true">${count}</span>`
}

function paintGroupNotice(group: GroupHead): void {
  const writes = writesInGroup(group, viewer)
  composer.hidden = !writes
  $('chat-ended').hidden = !group.removed
  notice.hidden = writes || group.removed
  if (writes || group.removed) return
  if (noticeTitle !== null) noticeTitle.textContent = group.name
  if (noticeText !== null) noticeText.textContent = 'Only people in this group can write here.'
  noticeButton.hidden = true
  $('chat-notice-spirit').replaceChildren(Object.assign(document.createElement('span'), { className: 'chat-notice-tile', innerHTML: '<svg aria-hidden="true"><use href="#eye-icon"/></svg>' }))
}

function groupChip(group: GroupHead): { name: string; look: BotLook; power: string | null; asleep: boolean } {
  const answering = shownTurns.find(turn => turn.running)?.speaker
  const id = answering ?? newestAnswer(shownTurns)?.speaker ?? group.bots[0]?.id
  const bot = group.bots.find(entry => entry.id === id) ?? group.bots[0]
  return { name: group.name, look: bot?.look ?? { kind: 'mochi', palette: 'lilac' }, power: chatBot(feed, bot?.id)?.power ?? null, asleep: group.removed }
}

function announceChip(): void {
  const group = shownGroup()
  const detail = group === null ? null : groupChip(group)
  const signature = JSON.stringify(detail)
  if (signature === chipSignature) return
  chipSignature = signature
  dispatchEvent(new CustomEvent('quiet:chat-group', { detail }))
}

function clearGroupHead(): void {
  if (!head.hasAttribute('data-group')) return
  head.removeAttribute('data-group')
  document.body.removeAttribute('data-chat-no-rename')
  document.body.removeAttribute('data-chat-no-delete')
  $('chat-cast').hidden = true
  $('chat-cast').replaceChildren()
  $('chat-ended').hidden = true
  delete document.body.dataset.chatGroup
  headSignature = ''
}

function paintGroupHead(group: GroupHead): void {
  const answering = shownTurns.flatMap(turn => turn.running && turn.speaker !== undefined && turn.speaker !== null ? [turn.speaker] : [])
  const newest = newestAnswer(shownTurns)
  const choice = groupChoices.find(entry => entry.id === group.id)
  const canAdd = !group.removed && choice?.canEdit === true && choice.addable.length > 0
  document.body.toggleAttribute('data-chat-no-rename', !writesInGroup(group, viewer))
  document.body.toggleAttribute('data-chat-no-delete', group.removed || choice?.canEdit !== true)
  const now = Date.now()
  const signature = JSON.stringify(['group', group, answering, newest?.speaker, newest?.ended, Math.floor(now / 60_000), canAdd, phone.matches, isMobileLayout(), viewer])
  if (signature === headSignature) return
  headSignature = signature
  head.hidden = false
  head.setAttribute('data-group', '')
  document.body.dataset.chatGroup = group.id
  head.style.setProperty('--tone', 'var(--tone-lilac)')
  $('chat-head-tile').replaceChildren(...(isMobileLayout() ? [castFaces(group.bots, answering)] : []))
  $('chat-head-name').textContent = group.name
  const line = $('chat-head-status')
  line.textContent = (isMobileLayout() ? answeringLine(group.bots, answering) : null) ?? castSubline(group.bots.length, group.people.map(person => person.id), viewer.userId, Object.fromEntries(group.people.map(person => [person.id, person.name])), !viewer.teamMode)
  line.dataset.tone = 'group'
  $('chat-head-about').replaceChildren()
  $('chat-head-tags').replaceChildren()
  const cast = castElement({ bots: group.bots, answering, lastSpeaker: newest?.speaker ?? null, lastAnsweredAt: newest?.ended ?? null, now, phone: phone.matches, canAdd })
  cast.querySelector('.cast-add')?.addEventListener('click', () => dispatchEvent(new CustomEvent('quiet:group-add-bot', { detail: group.id })))
  $('chat-cast').replaceChildren(cast)
  $('chat-cast').hidden = false
  paintChatsButton(group.chats)
  paintGroupNotice(group)
}

function paintNotice(bot: ChatBot | null): void {
  const asked = bot === null ? null : askThread()
  const gone = (bot?.unavailable ?? null) !== null || asked !== null
  composer.hidden = gone
  notice.hidden = !gone
  noticeButton.hidden = false
  $('chat-notice-spirit').querySelector('.chat-notice-tile')?.remove()
  if (noticeTitle !== null) noticeTitle.textContent = asked === null ? NOTICE_TITLE : `Only ${asked.by.name} writes here`
  if (noticeText !== null) noticeText.textContent = asked === null ? bot?.notice ?? NOTICE_DEFAULT : `${asked.by.name} asked ${bot?.name ?? ''} these questions in “${asked.in.title}”.`
  noticeButton.innerHTML = asked === null ? NOTICE_BUTTON : '<svg class="chat-notice-back" aria-hidden="true"><use href="#chevron-icon"/></svg>Back to chat'
  if (asked !== null) setSpirit($('chat-notice-spirit'), askCardBot(feed, asked.by.id).look, 34, 'idle')
  else if (bot !== null && gone) setSpirit($('chat-notice-spirit'), bot.look, 34, 'sleep')
}

function paintHead(): void {
  const group = shownGroup()
  if (group !== null) paintGroupHead(group)
  else paintBotHead()
  paintAiPick(root, group === null && shownTurns.length > 0 && !readOnly() ? shownBot()?.id ?? null : null, shownTurns.findLast(turn => turn.ranOn !== undefined)?.ranOn)
  announceChip()
  announceScope(group)
  announcePaneHead(group)
  syncQuestionCards()
}

let paneHeadSignature = ''
let chatTitleLoaded = false
let historyTitles = new Map<string, string>()
let readyChat: string | null = null
if (isPane()) addEventListener('message', (event) => {
  if (event.origin === location.origin && event.source === window.parent && event.data?.type === 'skd:pane-focus' && event.data.chat === readyChat) {
    document.getElementById('message')?.focus()
  }
})
function resetChatTitle(): void {
  chatTitle = ''
  chatTitleLoaded = false
}
function announcePaneHead(group: GroupHead | null): void {
  const bot = group === null ? shownBot() : null
  const title = chatTitleLoaded ? chatTitle || 'Chat' : (root === null ? undefined : historyTitles.get(root)) || 'Chat'
  const head: ChatPaneHead | null = root === null ? null
    : group !== null ? { chat: root, title, caption: group.name, ...(group.bots[0] ? { face: group.bots[0].look } : {}) }
    : bot === null ? null : { chat: root, title, caption: bot.name, face: bot.look }
  const signature = JSON.stringify([head, chatTitleLoaded])
  if (signature === paneHeadSignature) return
  paneHeadSignature = signature
  dispatchEvent(new CustomEvent('quiet:chat-head', { detail: head }))
  if (!chatTitleLoaded || !isPane() || head === null || window.parent === window) return
  window.parent.postMessage({ type: 'skd:pane-head', head }, location.origin)
  if (readyChat === head.chat) return
  readyChat = head.chat
  window.parent.postMessage({ type: 'skd:pane-ready', chat: readyChat }, location.origin)
}

function announceScope(group: GroupHead | null): void {
  const bot = group === null ? shownBot() : null
  const detail = group === null && bot === null ? null : { chat: root, bot: bot?.id ?? null, group: group?.id ?? null, live: shownTurns.some(turn => turn.running) }
  const signature = JSON.stringify(detail)
  if (signature === scopeSignature) return
  scopeSignature = signature
  dispatchEvent(new CustomEvent('quiet:chat-scope', { detail }))
}

function paintBotHead(): void {
  clearGroupHead()
  const bot = shownBot()
  const live = shownTurns.some(turn => turn.running)
  const answering = approvalViewer()
  const heading = headStatus(shownTurns.map(turn => ({ ...turn, approvals: turn.approvals.filter(approval => mayAnswer(approval, answering)) })), Date.now(), askingName([...shownTurns].reverse().find(turn => turn.running)), asks.some(ask => ask.status === 'running' && ask.permissions.some(permission => permission.state === 'pending') && shownTurns.some(turn => turn.running && turn.id === ask.askedIn)))
  const asked = askThread()
  const status = bot?.unavailable ? 'No longer available' : asked !== null ? `Asked by ${asked.by.name} in “${asked.in.title}”` : heading.text
  const owner = chatOwner()
  if (owner === null) delete document.body.dataset.chatOwner
  else document.body.dataset.chatOwner = owner
  const chats = bot === null || asked !== null ? 0 : botChats.filter(chat => chat.bot === bot.id && (owner === null || chat.owner === undefined || chat.owner === owner)).length
  const signature = JSON.stringify([bot, status, chats, phone.matches, asked])
  if (signature === headSignature) return
  headSignature = signature
  head.hidden = bot === null
  paintNotice(bot)
  if (bot === null) return
  head.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
  $('chat-head-tile').querySelector('.cast-faces')?.remove()
  setSpirit($('chat-head-tile'), bot.look, isMobileLayout() ? 28 : phone.matches ? 38 : 50, bot.unavailable ? 'sleep' : live ? 'thinking' : 'idle', true)
  $('chat-head-name').textContent = bot.name
  const line = $('chat-head-status')
  line.textContent = status
  line.dataset.tone = bot.unavailable ? 'gone' : asked !== null ? 'settled' : heading.tone
  $('chat-head-about').replaceChildren(...aboutParts(bot))
  $('chat-head-tags').replaceChildren(...headChips(bot))
  paintChatsButton(chats)
}

function repaint(): void {
  if (root !== null) paint(shownTurns, shownProject)
  paintHead()
}

function takeFeed(payload: unknown): void {
  const next = readFeed(payload)
  const signature = JSON.stringify(next)
  if (next === null || signature === feedSignature) return
  feed = next
  feedSignature = signature
  repaint()
}

function takeHistory(items: unknown): void {
  const chats = readArray(items).filter(item => item.kind === 'chat' && typeof item.id === 'string')
  const groupOf = (item: Record<string, unknown>): string | undefined => typeof (item.group as Record<string, unknown> | undefined)?.id === 'string' ? (item.group as { id: string }).id : undefined
  historyTitles = new Map(chats.flatMap(item => typeof item.title === 'string' ? [[item.id as string, item.title] as const] : []))
  chatGroups = new Map(chats.flatMap(item => groupOf(item) === undefined ? [] : [[item.id as string, groupOf(item)!] as const]))
  botChats = chats.flatMap(item => typeof item.bot === 'string' && groupOf(item) === undefined ? [{ id: item.id as string, bot: item.bot, ...(typeof item.owner === 'string' ? { owner: item.owner } : {}) }] : [])
  paintHead()
}

function closeDetail(refocus: boolean): void {
  if (detail === null) return
  const { card, link } = detail
  detail = null
  card.remove()
  link.setAttribute('aria-expanded', 'false')
  if (refocus && link.isConnected) link.focus()
}

function openDetail(link: HTMLButtonElement): void {
  const id = shownBot()?.id
  const bot = feed?.bots.find(entry => entry.id === id)
  if (feed === null || bot === undefined) return
  closeDetail(false)
  const card = Object.assign(document.createElement('div'), { className: 'bot-detail' })
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', `What ${bot.name} can do`)
  card.append(...botCardParts(bot, feed, engineName))
  document.body.append(card)
  const box = link.getBoundingClientRect()
  card.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - card.offsetWidth - 8))}px`
  card.style.top = `${box.bottom + 6 + card.offsetHeight > window.innerHeight - 8 ? Math.max(8, box.top - 6 - card.offsetHeight) : box.bottom + 6}px`
  link.setAttribute('aria-expanded', 'true')
  detail = { card, link }
}

function show(screen: 'welcome' | 'conversation' | 'history'): void {
  dispatchEvent(new CustomEvent('quiet:show', { detail: screen }))
}

function setUrl(chat: string | null, group: string | null = null): void {
  const url = new URL(location.href)
  if (chat) url.searchParams.set('chat', chat); else url.searchParams.delete('chat')
  if (group) url.searchParams.set('group', group); else url.searchParams.delete('group')
  url.hash = ''
  history.replaceState(null, '', url)
}

function setRunning(on: boolean): void {
  running = on
  send.classList.toggle('stop', on)
  send.setAttribute('aria-label', on ? 'Stop reply' : 'Send message')
  send.title = on ? 'Stop reply' : 'Send message'
  if (on) send.dataset.mode = 'stop'
  else delete send.dataset.mode
  send.querySelector('use')?.setAttribute('href', on ? '#stop-icon' : '#arrow-icon')
  syncQuestionCards()
}

async function stopReply(): Promise<void> {
  const runningTurns = shownTurns.filter(turn => turn.running)
  const runningTurn = runningTurns.at(-1)
  if (runningTurn === undefined) return
  const restores = runningTurns.map(turn => expireApprovals(turn.id))
  const result = await postJson(`/api/jobs/${encodeURIComponent(runningTurn.id)}/kill`, {})
  if (!result.ok) { for (const restore of restores) restore(); chatError(`Could not stop the reply: ${errorText(result)}`); return }
  await refresh()
}

function askingName(turn: Turn | undefined): string | undefined {
  const ask = turn?.running === true ? runningAsk(asks, turn.id) : undefined
  return ask === undefined ? undefined : askCardBot(feed, ask.bot).name
}

async function stopAsk(turn: string): Promise<void> {
  const result = await postJson(`/api/jobs/${encodeURIComponent(turn)}/kill`, {})
  if (!result.ok) { chatError(`Could not stop the answer: ${errorText(result)}`); return }
  await refresh()
}

const askActions: AskCardActions = {
  open: (thread) => { dispatchEvent(new CustomEvent('quiet:open-chat', { detail: thread })) },
  stop: (turn) => { void stopAsk(turn) },
  permission: (turn, permission) => {
    const ask = asks.find(entry => entry.turn === turn)
    return permissionCard(turn, permission, ask?.cwd ?? null, senderOf(shownTurns.find(shown => shown.id === ask?.askedIn)?.by, shownGroup(), viewer.userId))
  },
  spirit: (host, look, size, state) => { setSpirit(host, look, size, state) },
}

type QueuedItem = { id: string; text: string; queuedAt: number; by?: string | null; live?: boolean }
const queued = $('queued')
let queuedItems: QueuedItem[] = []
function paintQueue(items: QueuedItem[]): void {
  queuedItems = items
  const waiting = unanswered(items)
  for (const row of messages.querySelectorAll<HTMLElement>(':scope > .pending')) if (!waiting.includes(row)) row.remove()
  syncQuestionCards()
  const group = shownGroup()
  const signature = JSON.stringify([group?.id ?? null, items.map(item => [item.id, item.by, item.live === true])])
  if (queued.dataset.sig === signature) return
  queued.dataset.sig = signature
  queued.replaceChildren(...items.map(item => {
    const row = document.createElement('div'); row.className = 'msg user queued-row'
    const bubble = document.createElement('div'); bubble.className = 'user-message'; bubble.append(...sentText(item.text))
    const meta = document.createElement('div'); meta.className = 'queued-meta'
    meta.append(Object.assign(document.createElement('small'), { textContent: item.live === true ? 'Sent · the bot stops and reads it now' : 'Queued · sends when the reply finishes' }))
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'round queued-x'; cancel.setAttribute('aria-label', 'Remove this queued message'); cancel.insertAdjacentHTML('afterbegin', '<svg><use href="#close-icon"/></svg>')
    cancel.onclick = () => void cancelQueued(item.id)
    const column = document.createElement('div'); column.className = 'queued-column'; column.append(bubble, meta)
    const sender = senderOf(item.by, group, viewer.userId)
    if (sender !== null) column.prepend(Object.assign(document.createElement('span'), { className: 'chat-sender', textContent: sender }))
    if (item.live !== true && (group === null || item.by === viewer.userId)) meta.append(cancel)
    row.append(column)
    return row
  }))
}

async function cancelQueued(itemId: string): Promise<void> {
  const chat = root
  if (!chat) return
  const response = await fetch(`/api/jobs/${encodeURIComponent(chat)}/queue/${encodeURIComponent(itemId)}`, { method: 'DELETE' }).catch(() => null)
  if (response?.ok === true) releaseAnswer(itemId)
  void refresh()
}

const cancelledItems = new Set<string>()
function releaseAnswer(itemId: string): void {
  cancelledItems.add(itemId)
  for (const [turnId, held] of answeredCards) if (held === itemId) answeredCards.delete(turnId)
  syncQuestionCards()
}

function chatError(text: string): void {
  const last = messages.lastElementChild
  if (last instanceof HTMLElement && last.className === 'chat-error') { last.textContent = text; return }
  const line = document.createElement('p')
  line.className = 'chat-error'
  line.textContent = text
  messages.append(line)
}
function clearChatError(): void { messages.querySelectorAll('.chat-error').forEach(node => node.remove()) }

function engineName(engine: string): string {
  return providers.find(item => item.id === engine)?.name ?? engine
}

function elapsed(row: TeamRow, now: number): string {
  const seconds = Math.max(0, Math.round(((row.ended ?? now) - row.started) / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`
}

function stateText(row: TeamRow, now: number): string {
  if (row.state === 'running') return `Running · ${elapsed(row, now)}`
  if (row.state === 'reviewing') return 'In review'
  if (row.state === 'landed') return 'Landed'
  if (row.state === 'needs-you') return 'Needs you'
  if (row.state === 'retried') return 'Retried'
  if (row.state === 'stopped') return 'Stopped'
  return 'Done'
}

function teamCard(rows: TeamRow[], project: string | null): HTMLElement {
  const card = ($('team-card') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement
  const now = Date.now()
  card.querySelector('header .muted')!.textContent = `${rows.length} agent${rows.length === 1 ? '' : 's'}${project ? ` · ${project.split('/').pop()}` : ''}`
  const list = card.querySelector('ol')!
  for (const row of rows) {
    const item = document.createElement('li')
    item.dataset.engine = row.engine
    item.dataset.state = row.state
    item.style.setProperty('--engine', ENGINE_COLORS[row.engine] ?? '#b5a5d8')
    const disc = document.createElement('span'); disc.className = 'engine-disc'
    const logo = document.createElement('img'); logo.src = providerIcon(row.engine); logo.alt = engineName(row.engine)
    disc.append(logo)
    const body = document.createElement('div')
    const title = document.createElement('strong'); title.textContent = row.label
    const meta = document.createElement('small'); meta.textContent = `${engineName(row.engine)} · ${row.model ?? 'default'}${row.reason ? ` — ${row.reason}` : ''}`
    body.append(title, meta)
    if (row.activity) { const latest = document.createElement('p'); latest.className = 'latest'; latest.insertAdjacentHTML('afterbegin', '<span class="pulse"></span>'); latest.append(row.activity); body.append(latest) }
    const state = document.createElement('span'); state.className = 'state'; state.textContent = stateText(row, now)
    item.append(disc, body, state)
    list.append(item)
  }
  const progress = card.querySelector('.team-progress') as HTMLElement
  if (rows.some(row => row.state === 'running' || row.state === 'reviewing')) {
    reveal(progress, true, 'left center')
    const settled = rows.filter(row => row.state === 'done' || row.state === 'landed').length
    ;(progress.firstElementChild as HTMLElement).style.width = `${Math.round((settled / rows.length) * 100)}%`
  }
  ;(card.querySelector('[data-open-agents]') as HTMLButtonElement).onclick = () => {
    dispatchEvent(new CustomEvent('quiet:chat-agents', { detail: root }))
    $('open-agents').click()
  }
  return card
}

type VersionEntry = { index: number; count: number; ids: string[]; leaf: string }
type BranchPoint = { turnId: string; label: string; mainLeaf: string }
let threadVersions: Record<string, VersionEntry> = {}
let branchPoints: BranchPoint[] = []
let pendingFrom: { turnId: string; mode: 'replace' | 'after' } | null = null

const leafKey = (): string | null => (root === null ? null : `skd.chat.leaf.${root}`)

function storeLeaf(leaf: string): void {
  const key = leafKey()
  if (key === null) return
  try { localStorage.setItem(key, leaf) } catch {}
}

function setLeaf(leaf: string): void {
  storeLeaf(leaf)
  void refresh()
}

function userActionButton(iconId: string, title: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'u-act'
  button.title = title
  button.setAttribute('aria-label', title)
  button.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 20 20"><use href="#${iconId}"/></svg>`)
  button.onclick = action
  return button
}

function startEdit(turn: Turn, text = turn.prompt): void {
  message.value = text
  message.dispatchEvent(new Event('input', { bubbles: true }))
  pendingFrom = { turnId: turn.id, mode: 'replace' }
  paintComposerBanner()
  message.focus()
}

function startBranch(turn: Turn): void {
  pendingFrom = { turnId: turn.id, mode: 'after' }
  paintComposerBanner()
  message.focus()
}

function paintComposerBanner(): void {
  syncQuestionCards()
  const banner = $('composer-banner')
  if (pendingFrom === null) {
    banner.hidden = true
    return
  }
  banner.hidden = false
  $('composer-banner-text').textContent = pendingFrom.mode === 'replace' ? 'Editing a message — sends as a new version' : 'New branch after this reply'
}

function userActions(turn: Turn, said = turn.prompt, editText = turn.prompt): HTMLElement {
  const actions = document.createElement('div')
  actions.className = 'u-actions'
  const time = document.createElement('span')
  time.className = 'u-time'
  time.textContent = turnTime(turn.started, Date.now())
  const copy = userActionButton('copy-icon', 'Copy', () => {
    void navigator.clipboard.writeText(said).then(() => {
      copy.classList.add('copied')
      setTimeout(() => copy.classList.remove('copied'), 1200)
    })
  })
  copy.dataset.flash = 'Copied'
  const branch = userActionButton('branch-icon', 'Branch from this message', () => startBranch(turn))
  if (pendingFrom?.turnId === turn.id && pendingFrom.mode === 'after') branch.classList.add('hot')
  const edit = userActionButton('pencil-icon', 'Edit message', () => startEdit(turn, editText))
  if (pendingFrom?.turnId === turn.id && pendingFrom.mode === 'replace') edit.classList.add('hot')
  actions.append(time, ...(readOnly() || shownGroup() !== null ? [copy] : [edit, copy, branch]))
  return actions
}

function versionSwitch(turn: Turn, group: VersionEntry): HTMLElement {
  const wrap = document.createElement('span')
  wrap.className = 'u-versions'
  const edited = document.createElement('span')
  edited.className = 'u-edited'
  edited.textContent = 'edited'
  const switcher = document.createElement('span')
  switcher.className = 'ver-switch'
  const step = (direction: -1 | 1, label: string, title: string): HTMLButtonElement => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.setAttribute('aria-label', title)
    const target = group.ids[group.index - 1 + direction]
    button.disabled = target === undefined
    button.onclick = () => {
      const entry = threadVersions[target]
      if (entry !== undefined) setLeaf(entry.leaf)
    }
    return button
  }
  const position = document.createElement('span')
  position.textContent = `${group.index} / ${group.count}`
  switcher.append(step(-1, '‹', 'Previous version'), position, step(1, '›', 'Next version'))
  wrap.append(edited, switcher)
  return wrap
}

function branchDivider(turn: Turn): HTMLElement {
  const point = branchPoints.find(entry => entry.turnId === turn.id)
  const divider = document.createElement('div')
  divider.className = 'branch-divider'
  divider.dataset.turn = turn.id
  divider.dataset.part = 'branch'
  const left = document.createElement('i')
  left.className = 'branch-rule'
  const pill = document.createElement('span')
  pill.className = 'branch-pill'
  pill.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 20 20"><use href="#branch-icon"/></svg>')
  const label = document.createElement('span')
  label.append('Branch · ')
  const bold = document.createElement('b')
  bold.textContent = point?.label ?? ''
  label.append(bold)
  const back = document.createElement('button')
  back.type = 'button'
  back.className = 'text-button'
  back.textContent = 'Back to main'
  back.onclick = () => setLeaf(point?.mainLeaf ?? '')
  pill.append(label, back)
  const right = document.createElement('i')
  right.className = 'branch-rule'
  divider.append(left, pill, right)
  return divider
}

function slippedRow(turn: Turn, text: string): HTMLElement {
  const row = document.createElement('div')
  row.className = 'msg user'
  const stack = document.createElement('div')
  stack.className = 'u-stack'
  stack.tabIndex = -1
  stack.append(Object.assign(document.createElement('div'), { className: 'user-message' }))
  stack.lastElementChild!.append(...sentText(text))
  if (document.body.dataset.chatEngine !== 'codex') stack.append(userActions(turn, text, `${turn.prompt}\n\n${text}`))
  row.append(stack)
  return row
}

function userRow(turn: Turn): HTMLElement {
  const row = document.createElement('div')
  row.className = 'msg user'
  const stack = document.createElement('div')
  stack.className = 'u-stack'
  stack.tabIndex = -1
  const bubble = document.createElement('div')
  bubble.className = 'user-message'
  if (turn.images.length > 0) {
    bubble.classList.add('chat-user-with-image')
    const text = document.createElement('span')
    text.append(...sentText(turn.prompt))
    bubble.append(text)
    turn.images.forEach((image, index) => {
      const name = shownDropName(image)
      const figure = document.createElement('figure')
      figure.className = 'chat-attach'
      const icon = document.createElement('span')
      icon.className = 'attach-icon'
      icon.insertAdjacentHTML('afterbegin', '<svg><use href="#file-icon"/></svg>')
      const label = document.createTextNode(`${name} · sent as image`)
      let shown: HTMLElement = icon
      if (turn.id !== 'pending') {
        const shot = document.createElement('img')
        shot.className = 'chat-shot'
        shot.alt = name
        const src = `/api/jobs/${encodeURIComponent(turn.id)}/images/${index}`
        shot.src = src
        shot.onerror = () => {
          shot.replaceWith(icon)
          void fetch(src).then(response => { if (response.status === 404) label.textContent = `${name} · No longer stored` }, () => {})
        }
        shown = shot
      }
      const caption = document.createElement('figcaption')
      caption.insertAdjacentHTML('afterbegin', '<svg><use href="#file-icon"/></svg>')
      caption.append(label)
      figure.append(shown, caption)
      bubble.append(figure)
    })
  } else {
    bubble.append(...sentText(turn.prompt))
  }
  stack.append(bubble)
  const group = threadVersions[turn.id]
  if (group !== undefined) stack.append(versionSwitch(turn, group))
  if (turn.source === 'user' && document.body.dataset.chatEngine !== 'codex') stack.append(userActions(turn))
  const sender = senderOf(turn.by, shownGroup(), viewer.userId)
  if (sender !== null) row.append(Object.assign(document.createElement('span'), { className: 'chat-sender', textContent: sender }))
  row.append(stack)
  return row
}

function outcomeTone(outcome: string): string {
  if (outcome === 'done') return 'done'
  return outcome.startsWith('failed') || outcome === 'blocked' ? 'failed' : 'other'
}

function agentRow(turn: Turn): HTMLElement {
  const report = parseAgentReport(turn.prompt)
  if (!report) return rawAgentRow(turn)
  const row = document.createElement('div')
  row.className = 'agent-report compact'
  row.style.setProperty('--engine', ENGINE_COLORS[report.engine] ?? '#b5a5d8')
  const head = document.createElement('div'); head.className = 'agent-report-head'
  const disc = document.createElement('span'); disc.className = 'engine-tile'
  if (report.engine === 'workflow') disc.insertAdjacentHTML('afterbegin', '<svg aria-hidden="true" style="width:14px;height:14px"><use href="#flow-icon"/></svg>')
  else {
    const logo = document.createElement('img'); logo.src = providerIcon(report.engine); logo.alt = engineName(report.engine)
    disc.append(logo)
  }
  const label = document.createElement('span'); label.className = 'agent-report-label'; label.textContent = report.label
  const pill = document.createElement('span'); pill.className = 'outcome-pill'; pill.dataset.tone = outcomeTone(report.outcome)
  pill.textContent = report.outcome.charAt(0).toUpperCase() + report.outcome.slice(1)
  head.append(disc, label, pill)
  row.append(head)
  if (report.body === '') return row
  const body = document.createElement('div'); body.className = 'md agent-report-body'; body.hidden = true
  body.append(renderMarkdown(report.body))
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'text-button'; toggle.textContent = 'Show report'
  toggle.onclick = () => morph(row, () => {
    body.hidden = !body.hidden
    toggle.textContent = body.hidden ? 'Show report' : 'Hide report'
  })
  head.append(toggle)
  row.append(body)
  return row
}

function rawAgentRow(turn: Turn): HTMLElement {
  const row = document.createElement('details')
  row.className = 'agent-report'
  const [first, ...rest] = turn.prompt.split('\n')
  const summary = document.createElement('summary'); summary.textContent = first ?? ''
  const body = document.createElement('pre'); body.textContent = rest.join('\n').trim()
  row.append(summary, body)
  return row
}

const KIND_ICONS: Record<ToolCardKind, string> = { read: 'file-icon', search: 'search-icon', edit: 'pencil-icon', bash: 'terminal-icon', agent: 'agents-icon', other: 'code-icon' }
const baseName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path

function termOut(text: string): HTMLElement {
  const out = document.createElement('pre')
  out.className = 'term-out'
  out.innerHTML = ansiHtml(capOutput(text))
  return out
}

function toolSummary(card: ToolCard): HTMLElement {
  const summary = document.createElement('summary')
  summary.insertAdjacentHTML('afterbegin', `<span class="tool-tile"><svg><use href="#${KIND_ICONS[card.kind]}"/></svg></span>`)
  const verb = document.createElement('span'); verb.className = 'tool-verb'; verb.textContent = card.verb
  const target = document.createElement('span'); target.className = 'tool-target'; target.textContent = card.target
  const status = document.createElement('span'); status.className = 'tool-status'
  if (card.status === 'done') {
    status.append(card.summary)
    status.insertAdjacentHTML('beforeend', '<svg><use href="#check-icon"/></svg>')
  } else {
    status.insertAdjacentHTML('afterbegin', '<i class="tool-dot"></i>')
    status.append(card.summary)
  }
  summary.append(verb, target, status)
  summary.insertAdjacentHTML('beforeend', '<svg class="tool-caret"><use href="#chevron-icon"/></svg>')
  if (card.errorLine !== null) {
    const error = document.createElement('span'); error.className = 'tool-err'; error.textContent = card.errorLine
    summary.append(error)
  }
  return summary
}

function bashHead(card: ToolCard): HTMLElement {
  const head = document.createElement('div')
  head.className = 'cmd-head'
  const line = document.createElement('span'); line.className = 'cmd-line'
  const dollar = document.createElement('b'); dollar.textContent = '$'
  line.append(dollar, ` ${card.command ?? ''}`)
  head.append(line)
  if (rootCwd !== null) {
    const tag = document.createElement('span'); tag.className = 'cmd-tag'
    tag.insertAdjacentHTML('afterbegin', '<svg><use href="#folder-icon"/></svg>')
    tag.append(baseName(rootCwd))
    head.append(tag)
  }
  if (card.exitCode !== null) {
    const badge = document.createElement('span'); badge.className = 'exit-badge'
    badge.dataset.tone = card.exitCode === 0 ? 'ok' : 'fail'
    badge.textContent = `exit ${card.exitCode}`
    head.append(badge)
  }
  head.append(copyButton(card.command ?? ''))
  return head
}

function relativeDiffPath(path: string): string {
  if (rootCwd === null || !path.startsWith('/')) return path
  const root = `${rootCwd}/`
  if (!path.startsWith(root)) return path
  return path.slice(root.length)
}

async function undoEdit(turnId: string, toolUseId: string): Promise<void> {
  const result = await postJson(`/api/jobs/${encodeURIComponent(turnId)}/undo`, { toolUseId })
  if (!result.ok) { chatError(errorText(result)); return }
  await refresh()
}

function diffCard(card: ToolCard, turn: Turn): HTMLElement {
  const diff = card.diff!
  const article = document.createElement('article')
  article.className = 'diff-card'
  const head = document.createElement('header')
  head.className = 'diff-head'
  head.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 20 20"><use href="#file-icon"/></svg>')
  const path = document.createElement('code')
  path.className = 'diff-path'
  path.textContent = relativeDiffPath(diff.path)
  const tool = document.createElement('span')
  tool.className = 'diff-tool'
  tool.textContent = diff.tool
  const stat = document.createElement('span')
  stat.className = 'diff-stat'
  const additions = document.createElement('span')
  additions.className = 'add'
  additions.textContent = `+${diff.additions}`
  const deletions = document.createElement('span')
  deletions.className = 'del'
  deletions.textContent = `−${diff.deletions}`
  stat.append(additions, deletions)
  head.append(path, tool, stat)
  const spacer = document.createElement('span')
  spacer.className = 'sp'
  head.append(spacer)
  if (diff.tool !== 'Write') {
    const undo = document.createElement('button')
    undo.type = 'button'
    undo.className = 'text-button diff-undo'
    undo.textContent = card.undone ? 'Undone' : 'Undo this edit'
    undo.disabled = card.undone || turn.running
    undo.onclick = () => { void undoEdit(turn.id, card.toolUseId) }
    head.append(undo)
  }
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'text-button diff-open'
  open.textContent = 'Open full diff'
  open.onclick = () => {
    article.classList.toggle('open')
    open.textContent = article.classList.contains('open') ? 'Close full diff' : 'Open full diff'
  }
  head.append(open)
  const body = document.createElement('div')
  body.className = 'diff-body'
  for (const line of diff.lines) {
    const row = document.createElement('div')
    row.className = line.sign === '+' ? 'diff-line add' : line.sign === '-' ? 'diff-line del' : 'diff-line'
    const oldNumber = document.createElement('span')
    oldNumber.className = 'n'
    oldNumber.textContent = line.old === null ? '' : String(line.old)
    const newNumber = document.createElement('span')
    newNumber.className = 'n'
    newNumber.textContent = line.new === null ? '' : String(line.new)
    const sign = document.createElement('span')
    sign.className = 's'
    sign.textContent = line.sign === ' ' ? ' ' : line.sign
    const code = document.createElement('code')
    code.textContent = line.text
    row.append(oldNumber, newNumber, sign, code)
    body.append(row)
  }
  article.append(head, body)
  return article
}

function toolDetail(card: ToolCard, turn: Turn): HTMLElement | null {
  const detail = document.createElement('div')
  detail.className = 'tool-detail'
  if (card.kind === 'edit' && card.diff !== null) detail.append(diffCard(card, turn))
  if (card.kind === 'bash') detail.append(bashHead(card), termOut(card.output))
  else if (card.output !== '') detail.append(termOut(card.output))
  return detail.childElementCount === 0 ? null : detail
}

const rowSignature = (card: ToolCard): string => JSON.stringify([card.status, card.summary, card.errorLine, card.exitCode, card.command, card.output.length, card.undone, card.blocked])

const rowCards = new WeakMap<HTMLDetailsElement, { card: ToolCard; turn: Turn }>()

function ensureToolDetail(row: HTMLDetailsElement): void {
  const stored = rowCards.get(row)
  if (row.querySelector(':scope > .tool-detail') !== null || stored === undefined) return
  const detail = toolDetail(stored.card, stored.turn)
  if (detail !== null) row.append(detail)
  trackRowScroll(row)
}

function blockedCard(card: ToolCard): HTMLElement {
  const blocked = card.blocked!
  const box = Object.assign(document.createElement('article'), { className: 'blocked-card' })
  box.dataset.key = card.key
  box.dataset.sig = rowSignature(card)
  const top = Object.assign(document.createElement('div'), { className: 'blocked-head' })
  top.innerHTML = '<span class="blocked-pill"><svg aria-hidden="true"><use href="#lock-icon"/></svg>Blocked</span>'
  top.append(Object.assign(document.createElement('code'), { textContent: blocked.target, title: blocked.target }))
  const foot = Object.assign(document.createElement('div'), { className: 'blocked-foot' })
  if (shownBot()?.listed === true) {
    const link = Object.assign(document.createElement('button'), { type: 'button', className: 'blocked-what', textContent: 'What this bot can do' })
    link.setAttribute('aria-haspopup', 'dialog')
    link.setAttribute('aria-expanded', 'false')
    link.onclick = (event) => { event.stopPropagation(); if (detail?.link === link) closeDetail(true); else openDetail(link) }
    foot.append(link)
  }
  foot.append(Object.assign(document.createElement('span'), { className: 'blocked-none', textContent: 'Nothing ran.' }))
  box.append(top, Object.assign(document.createElement('p'), { className: 'blocked-why', textContent: blocked.reason }), foot)
  return box
}

const PERMISSION_ICONS: Record<string, string> = { Bash: 'terminal-icon', Edit: 'pencil-icon', Write: 'pencil-icon', MultiEdit: 'pencil-icon', NotebookEdit: 'pencil-icon' }
const permissionIcon = (toolName: string): string => PERMISSION_ICONS[toolName] ?? 'code-icon'
const PERMISSION_STATE_TEXT: Record<string, string> = { deny: 'denied', cancelled: 'cancelled' }
const answering = new Set<string>()

function setPermissionButtons(requestId: string, disabled: boolean): void {
  for (const button of messages.querySelectorAll<HTMLButtonElement>(`button[data-request="${CSS.escape(requestId)}"]`)) button.disabled = disabled
}

function settleAnswered(turns: Turn[]): void {
  for (const permission of turns.flatMap(turn => turn.permissions)) {
    if (permission.state !== 'pending') answering.delete(permission.requestId)
  }
}

async function answerPermission(turnId: string, requestId: string, decision: string): Promise<void> {
  if (answering.has(requestId)) return
  answering.add(requestId)
  setPermissionButtons(requestId, true)
  const result = await postJson(`/api/jobs/${encodeURIComponent(turnId)}/permission`, { requestId, decision })
  if (!result.ok) {
    answering.delete(requestId)
    setPermissionButtons(requestId, false)
    chatError(`Could not answer the request: ${errorText(result)}`)
    return
  }
  await refresh()
}

function permissionButton(turnId: string, permission: PermissionView, label: string, className: string, decision: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.textContent = label
  button.dataset.request = permission.requestId
  button.disabled = answering.has(permission.requestId)
  button.onclick = () => { void answerPermission(turnId, permission.requestId, decision) }
  return button
}

function permissionCard(turnId: string, permission: PermissionView, cwd: string | null, waitingFor: string | null = null): HTMLElement {
  const card = document.createElement('article')
  card.className = 'chat-perm'
  card.setAttribute('aria-label', 'Permission request')
  const head = document.createElement('header')
  head.className = 'chat-perm-head'
  const icon = document.createElement('span')
  icon.className = 'chat-perm-icon'
  icon.insertAdjacentHTML('afterbegin', `<svg><use href="#${permissionIcon(permission.toolName)}"/></svg>`)
  const title = document.createElement('strong')
  title.textContent = permission.title
  const note = document.createElement('span')
  note.className = 'chat-perm-note'
  note.insertAdjacentHTML('afterbegin', '<svg><use href="#lock-icon"/></svg>')
  note.append(waitingFor !== null ? `Waiting for ${waitingFor}` : 'Nothing runs until you choose')
  head.append(icon, title, note)
  card.append(head)
  if (permission.plan !== null) {
    const plan = document.createElement('pre')
    plan.className = 'term-out'
    plan.textContent = permission.plan
    card.append(plan)
  } else {
    const line = document.createElement('div')
    line.className = 'chat-cmd'
    const code = document.createElement('code')
    if (permission.command !== null) {
      const prompt = document.createElement('span')
      prompt.className = 'chat-prompt'
      prompt.textContent = '$'
      code.append(prompt, permission.command)
    } else {
      code.append(permission.target ?? permission.toolName)
    }
    line.append(code)
    if (cwd !== null) {
      const chip = document.createElement('span')
      chip.className = 'chat-cwd'
      chip.insertAdjacentHTML('afterbegin', '<svg><use href="#folder-icon"/></svg>')
      chip.append(baseName(cwd))
      line.append(chip)
    }
    card.append(line)
  }
  const footer = document.createElement('footer')
  footer.className = 'chat-perm-actions'
  const reason = document.createElement('p')
  reason.className = 'chat-reason'
  reason.textContent = permission.description
  footer.append(reason)
  const answers = waitingFor === null
  if (answers) footer.append(permissionButton(turnId, permission, 'Deny', 'text-button', 'deny'), permissionButton(turnId, permission, 'Allow once', 'pill', 'allow_once'))
  if (answers && !permission.suppressAlways && !permission.toolName.startsWith(APP_TOOL_PREFIX)) footer.append(permissionButton(turnId, permission, 'Always allow in this chat', 'pill chat-primary', 'allow_always'))
  card.append(footer)
  return card
}

function permissionChip(permission: PermissionView): HTMLElement {
  const chip = document.createElement('div')
  chip.className = 'chat-step chat-resolved'
  chip.insertAdjacentHTML('afterbegin', `<svg><use href="#${permissionIcon(permission.toolName)}"/></svg>`)
  const span = document.createElement('span')
  const code = document.createElement('code')
  code.textContent = permission.command ?? permission.target ?? permission.toolName
  span.append(`${permission.toolName === '' ? 'Tool' : permission.toolName} `, code)
  const state = document.createElement('small')
  state.textContent = PERMISSION_STATE_TEXT[permission.state] ?? 'cancelled'
  chip.append(span, state)
  return chip
}

function resolvedPermissionSteps(turn: Turn): HTMLElement | null {
  const resolved = turn.permissions.filter(permission => permission.state === 'deny' || permission.state === 'cancelled')
  if (resolved.length === 0) return null
  const steps = document.createElement('div')
  steps.className = 'chat-steps'
  steps.append(...resolved.map(permissionChip))
  return steps
}

function toolRow(card: ToolCard, turn: Turn): HTMLElement {
  if (card.blocked !== null) return blockedCard(card)
  const row = document.createElement('details')
  row.className = 'tool-row'
  row.dataset.kind = card.kind
  row.dataset.key = card.key
  row.dataset.status = card.status
  row.dataset.sig = rowSignature(card)
  row.append(toolSummary(card))
  rowCards.set(row, { card, turn })
  row.addEventListener('toggle', () => { if (row.open) ensureToolDetail(row) })
  trackRowScroll(row)
  return row
}

function paintToolList(list: HTMLElement, cards: ToolCard[], turn: Turn): void {
  const rows = new Map([...list.children].map(row => [(row as HTMLElement).dataset.key ?? '', row as HTMLElement]))
  for (const card of cards) {
    const row = rows.get(card.key)
    if (row === undefined) {
      list.append(toolRow(card, turn))
      continue
    }
    rows.delete(card.key)
    const sig = rowSignature(card)
    if (row.dataset.sig === sig) continue
    if (card.blocked !== null || !(row instanceof HTMLDetailsElement)) { row.replaceWith(toolRow(card, turn)); continue }
    const saved = rowScrollOf(row)
    row.dataset.status = card.status
    row.dataset.sig = sig
    row.replaceChildren(toolSummary(card))
    rowCards.set(row, { card, turn })
    if (!row.open) continue
    ensureToolDetail(row)
    setRowScroll(row, saved)
  }
  for (const row of rows.values()) row.remove()
}

function foldCard(): HTMLDetailsElement {
  const fold = document.createElement('details')
  fold.className = 'tool-fold'
  const summary = document.createElement('summary')
  summary.innerHTML = '<span class="tool-tile"><svg><use href="#history-icon"/></svg></span><span class="tool-fold-text"></span><svg class="tool-caret"><use href="#chevron-icon"/></svg>'
  const list = document.createElement('div')
  list.className = 'tool-fold-list'
  fold.append(summary, list)
  return fold
}

function paintTools(body: Element, turn: Turn): void {
  const list = body.querySelector<HTMLElement>('.tool-card')
  if (list === null) return
  const { folded, inline, blocked } = toolFold(turn)
  let fold = body.querySelector<HTMLDetailsElement>('.tool-fold')
  if (folded.length === 0) fold?.remove()
  else {
    fold ??= list.insertAdjacentElement('beforebegin', foldCard()) as HTMLDetailsElement
    fold.querySelector('.tool-fold-text')!.textContent = foldLine(turn, folded.length, Date.now())
    paintToolList(fold.querySelector<HTMLElement>('.tool-fold-list')!, folded, turn)
  }
  paintToolList(list, inline, turn)
  const apart = body.querySelector<HTMLElement>('.tool-blocked')
  if (apart !== null) paintToolList(apart, blocked, turn)
  if (turn.running) followList(list)
}

function turnErrorNode(turn: Turn, newest: boolean): HTMLElement {
  const card = document.createElement('div')
  card.className = 'turn-error'
  card.setAttribute('role', 'alert')
  card.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 22 22"><circle cx="11" cy="11" r="9"/><path d="M11 6.5v5.5"/><circle cx="11" cy="15.3" r=".6" fill="currentColor"/></svg>')
  const body = document.createElement('div')
  const title = document.createElement('strong'); title.textContent = 'This reply stopped with an error'
  const reason = document.createElement('p'); reason.textContent = turn.limit === undefined ? turn.error : limitText(turn.limit)
  if (turn.limit !== undefined) reason.className = 'limit-line'
  const actions = document.createElement('div'); actions.className = 'error-actions'
  const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'retry-button'
  retry.insertAdjacentHTML('afterbegin', '<svg><use href="#history-icon"/></svg>'); retry.append('Retry')
  const resend = (): Draft => ({ text: turn.prompt, attachments: (turn.imagePaths ?? []).map(path => ({ path, kind: 'image' as const })) })
  retry.onclick = () => {
    retry.disabled = true
    void sendMessage(resend()).finally(() => { retry.disabled = false })
  }
  const writable = !readOnly() && shownGroup() === null
  if (writable) actions.append(retry)
  const bot = shownBot()?.id
  if (writable && newest && turn.limit !== undefined && bot !== undefined) {
    void aisFor(bot).then(ais => retry.after(...continueControls(ais, turn.ranOn ?? '', ai => sendMessage(resend(), { continued: { turnId: turn.id, ai } }))))
  }
  if (turn.errorDetail !== '') {
    const detail = document.createElement('pre'); detail.className = 'term-out'; detail.textContent = turn.errorDetail; detail.hidden = true
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'text-button'; toggle.textContent = 'Show details'
    toggle.onclick = () => { detail.hidden = !detail.hidden; toggle.textContent = detail.hidden ? 'Show details' : 'Hide details' }
    actions.append(toggle)
    body.append(title, reason, actions, detail)
  } else {
    body.append(title, reason, actions)
  }
  card.append(body)
  return card
}

function activityNode(turn: Turn): HTMLElement {
  const line = document.createElement('p')
  line.className = 'activity-line'
  const waiting = okLabel(turn)
  line.dataset.running = String(turn.running && waiting === null)
  line.toggleAttribute('data-waiting', waiting !== null)
  const label = document.createElement('span'); label.className = 'activity-label'
  label.textContent = waiting ?? turnStatus(turn, Date.now(), askingName(turn))
  line.append(label)
  if (turn.running && waiting === null) {
    const step = document.createElement('span'); step.className = 'activity-step'
    step.dataset.step = liveStep(turn, askingName(turn))
    step.textContent = stepPart(step.dataset.step)
    line.append(step)
  }
  if (turn.failed) {
    const pill = document.createElement('span'); pill.className = 'outcome-pill'; pill.dataset.tone = 'failed'; pill.textContent = 'Failed'
    line.append(pill)
  }
  return line
}

function spiritState(turn: Turn, bot: ChatBot): string {
  if (bot.unavailable !== null) return 'sleep'
  if (turn.running) return 'thinking'
  return turn.cards.some(card => card.blocked !== null) ? 'blocked' : 'idle'
}

function paintAvatar(row: HTMLElement, turn: Turn): void {
  const speaker = shownGroup()?.bots.find(entry => entry.id === turn.speaker)
  if (speaker !== undefined) {
    const avatar = row.querySelector<HTMLElement>('.avatar')!
    row.querySelector('.msg-meta strong')!.textContent = speaker.name
    avatar.replaceChildren()
    avatar.style.setProperty('--tone', `var(--tone-${speaker.look.palette})`)
    setSpirit(avatar, speaker.look, phone.matches ? 27 : 32, speakerState(turn, speaker, newestAnswer(shownTurns)))
    return
  }
  const bot = shownBot()
  if (bot === null) return
  const avatar = row.querySelector<HTMLElement>('.avatar')!
  row.querySelector('.msg-meta strong')!.textContent = bot.name
  avatar.replaceChildren()
  avatar.style.setProperty('--tone', `var(--tone-${bot.look.palette})`)
  setSpirit(avatar, bot.look, phone.matches ? 27 : 32, spiritState(turn, bot))
}

const stepPart = (step: string): string => step === '' ? '' : ` · ${step}`

function fadeStep(tick: HTMLElement, step: string): void {
  if (tick.dataset.step === step) return
  tick.dataset.step = step
  if (!tick.textContent) { tick.textContent = stepPart(step); return }
  tick.classList.add('out')
  setTimeout(() => { tick.textContent = stepPart(tick.dataset.step ?? ''); tick.classList.remove('out') }, STEP_FADE_MS)
}

function growText(md: Element, text: string, options: MarkdownOptions = {}): void {
  const before = md.children.length
  md.replaceChildren(renderMarkdown(text, options))
  for (const block of [...md.children].slice(before)) block.classList.add('md-in')
}

function patchReply(reply: HTMLElement, turn: Turn): boolean {
  const label = reply.querySelector('.activity-label')
  if (turn.running && label !== null) label.textContent = liveLabel(turn, Date.now())
  const tick = reply.querySelector<HTMLElement>('.activity-step')
  const step = liveStep(turn, askingName(turn))
  if (tick && step) fadeStep(tick, step)
  paintTools(reply, turn)
  if (reply.dataset.live === '1') return false
  if (replyTexts.get(reply) === turn.text) return false
  replyTexts.set(reply, turn.text)
  growText(reply.querySelector('.md')!, turn.text, turnMarkdownOptions(turn))
  return true
}

const replyTexts = new WeakMap<HTMLElement, string>()

function turnMarkdownOptions(turn: Turn): MarkdownOptions {
  questionCards.delete(turn.id)
  if (turn.running) return {}
  return { htmlPreview: turn.web ? 'auto' : 'click', strict: turn.strict === true, chatTitle: () => chatTitle, ask: questionOptions(turn) }
}

function questionOptions(turn: Turn): QuestionCardOptions {
  const picked = pickedAnswer(turn)
  return {
    ...(picked === undefined ? {} : { picked }),
    send: (text) => answerQuestion(turn.id, text),
    canSend: () => askOpen(turn.id),
    onSettled: syncQuestionCards,
    register: (handle) => { questionCards.set(turn.id, handle) },
  }
}

function pickedAnswer(turn: Turn): string | undefined {
  const at = shownTurns.findIndex(shown => shown.id === turn.id)
  const next = at === -1 ? undefined : shownTurns[at + 1]
  if (next === undefined || next.source !== 'user' || next.promptless === true || askedBy !== null || next.prompt === '') return undefined
  return next.prompt
}

const questionMemo = new Map<string, { text: string; ask: string }>()
function questionSignature(turn: Turn): string {
  const memo = questionMemo.get(turn.id)
  if (memo?.text === turn.text) return memo.ask
  const ask = JSON.stringify(lastAsk(turn.text))
  questionMemo.set(turn.id, { text: turn.text, ask })
  return ask
}

function questionKey(turn: Turn): unknown {
  if (turn.running) return null
  const ask = questionSignature(turn)
  return ask === 'null' ? null : [ask, pickedAnswer(turn) ?? '']
}

function askOpen(turnId: string): boolean {
  const last = shownTurns.at(-1)
  if (root === null || last?.id !== turnId || last.running || running || answeredCards.has(turnId)) return false
  if (queuedItems.length > 0 || pendingFrom !== null || messages.querySelector(':scope > .pending') !== null) return false
  return !readOnly() && refusedChat !== root
}

function syncQuestionCards(): void {
  for (const [turnId, handle] of questionCards) handle.setOpen(askOpen(turnId))
}

function forgetQuestionCards(): void {
  for (const handle of questionCards.values()) handle.setOpen(false)
  questionCards.clear()
}

async function answerQuestion(turnId: string, text: string): Promise<boolean> {
  if (!askOpen(turnId)) return false
  answeredCards.set(turnId, ANSWER_SENDING)
  syncQuestionCards()
  return await sendMessage({ text, attachments: [] }, { card: { turnId } })
}

function releaseAnswered(turns: Turn[]): void {
  for (const turnId of answeredCards.keys()) {
    const at = turns.findIndex(turn => turn.id === turnId)
    if (at !== -1 && at < turns.length - 1) answeredCards.delete(turnId)
  }
}

function tickRunning(): void {
  const now = Date.now()
  for (const turn of shownTurns) {
    if (!turn.running) continue
    const line = messages.querySelector(`[data-turn="${CSS.escape(turn.id)}"][data-part="reply"] .activity-label`)
    if (line) line.textContent = liveLabel(turn, now)
  }
}

const fromBottom = (): number => stage.scrollHeight - stage.scrollTop - stage.clientHeight
const UP_KEYS = new Set(['PageUp', 'ArrowUp', 'Home'])
const READER_INPUT_MS = 400
const READER_FLING_MS = 1200

function toBottom(behavior: ScrollBehavior = 'smooth'): void {
  if (fromBottom() < 1) return
  stage.scrollTo({ top: stage.scrollHeight, behavior })
  lastTop = stage.scrollTop
  gliding = behavior === 'smooth' && 'onscrollend' in stage
  pinned = !gliding
}

const jumpButton = $('chat-jump') as HTMLButtonElement
const JUMP_FROM_BOTTOM_PX = 80
const onMac = /mac/i.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform)
if (onMac) {
  $('chat-jump-key').textContent = '(⌘↓)'
  jumpButton.setAttribute('aria-keyshortcuts', 'Meta+ArrowDown')
}
const JUMP_TIMEOUT_MS = 1000
let jumping = false
let jumpTimer = 0

function endJump(): void {
  jumping = false
  clearTimeout(jumpTimer)
  updateJump()
}

function updateJump(): void {
  if (jumping && fromBottom() < 1) { endJump(); return }
  const turnsShown = !loadingChat && messages.querySelector(':scope > [data-turn]') !== null
  jumpButton.hidden = jumping || following() && (pinned || gliding) || !turnsShown || $('conversation').hidden || fromBottom() <= JUMP_FROM_BOTTOM_PX
}

function jumpToBottom(): void {
  stick = true
  pinned = true
  readerUntil = 0
  readerHolds = false
  endJump()
  if (fromBottom() >= 1) {
    jumping = true
    jumpTimer = window.setTimeout(endJump, JUMP_TIMEOUT_MS)
  }
  toBottom('smooth')
  jumpButton.hidden = true
}

const readerActive = (): boolean => readerHolds || performance.now() < readerUntil
const following = (): boolean => stick && !readerActive() && !$('conversation').hidden
const readerInput = (ms = READER_INPUT_MS): void => { readerUntil = performance.now() + ms; endJump() }

function assistantRow(turn: Turn, rows: TeamRow[], project: string | null, newest: boolean, last = true): HTMLElement {
  const row = ($('assistant-row') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement
  row.querySelector('time')!.textContent = turnTime(turn.started, Date.now())
  paintAvatar(row, turn)
  const body = row.querySelector('.msg-body')!
  if (!turn.running) body.append(activityNode(turn))
  if (turn.failed) body.append(turnErrorNode(turn, newest))
  const resolvedSteps = resolvedPermissionSteps(turn)
  if (resolvedSteps !== null) body.append(resolvedSteps)
  const card = document.createElement('div'); card.className = 'tool-card'
  trackListScroll(card)
  const apart = document.createElement('div'); apart.className = 'tool-blocked'
  body.append(card, apart)
  paintTools(body, turn)
  const md = document.createElement('div'); md.className = 'md'; md.append(renderMarkdown(turn.text, last ? turnMarkdownOptions(turn) : { htmlPreview: turn.web ? 'auto' : 'click', strict: turn.strict === true, chatTitle: () => chatTitle })); body.append(md)
  if (turn.running) body.append(activityNode(turn))
  if (last) for (const group of turnAsks(turn)) body.append(askCard(group, askCardBot(feed, group.bot), askActions))
  const waiting = turn.permissions.filter(permission => permission.state === 'pending').map(permission => permissionCard(turn.id, permission, rootCwd, senderOf(turn.by, shownGroup(), viewer.userId)))
  if (waiting.length > 1) {
    const stack = document.createElement('div'); stack.className = 'chat-perm-stack'
    stack.append(...waiting)
    body.append(stack)
  } else body.append(...waiting)
  for (const approval of turn.approvals) body.append(approvalCard(approval, { ...approvalViewer(), onAnswered: () => void refresh() }))
  for (const change of turn.settings ?? []) body.append(settingsCard(change, { readOnlyBy: approvalViewer().readOnlyBy, onAnswered: () => void refresh() }))
  if (rows.length) body.append(teamCard(rows, project))
  return row
}

const turnAsks = (turn: Turn): ReturnType<typeof askGroups> => askGroups(asks, turn.id, turn.id === shownTurns.at(-1)?.id)

function askSignature(turn: Turn): unknown[] {
  return turnAsks(turn).map(group => [askCardBot(feed, group.bot), group.thread, group.messages, group.running, group.failed, group.stopped, group.turns.map(ask => [ask.turn, ask.status, ask.cwd, ask.permissions.map(permission => [permission.requestId, permission.state])])])
}

function signature(turn: Turn, rows: TeamRow[], botKey: string, newest: boolean): string {
  return JSON.stringify([botKey, turn.limit ?? null, newest && turn.limit !== undefined, askSignature(turn), questionKey(turn), askingName(turn), turn.running ? 0 : turn.tools, turn.running, turn.edits.length, turn.failed, turn.stopped, turn.error, turn.permissions.map(permission => [permission.requestId, permission.state]), turn.approvals.map(approval => [approval.approvalId, approval.state, approval.text]), (turn.settings ?? []).map(change => [change.approvalId, change.state]), rows.map(row => [row.id, row.state, row.activity])])
}

const earlier = Object.assign(document.createElement('div'), { className: 'chat-earlier' })
earlier.setAttribute('aria-hidden', 'true')
const earlierWatch = 'IntersectionObserver' in window ? new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) drawEarlier() }, { root: stage, rootMargin: '800px 0px 0px 0px' }) : null
earlierWatch?.observe(earlier)

function drawEarlier(): void {
  if (!earlier.isConnected || drawnFrom === null || drawnFrom <= 0) return
  drawnFrom = Math.max(0, drawnFrom - EARLIER_STEP)
  paint(shownTurns, shownProject)
  earlierWatch?.unobserve(earlier)
  earlierWatch?.observe(earlier)
}

function paint(turns: Turn[], project: string | null): void {
  const existing = new Map([...messages.querySelectorAll<HTMLElement>('[data-turn]')].map(node => [`${node.dataset.turn}:${node.dataset.part}`, node]))
  const firstPaint = messages.childElementCount === 0
  const ordered: HTMLElement[] = []
  const rebuilt: { reply: HTMLElement; rowStates: Map<string, RowState>; listState: ListState | null }[] = []
  let grew = false
  const reveal = revealTurn === null ? -1 : turns.findIndex(turn => turn.id === revealTurn)
  drawnFrom = turns.length === 0 ? null : drawnStart(turns.length, drawnFrom, reveal)
  const start = drawnFrom ?? 0
  const addedAbove = !firstPaint && paintedFrom !== null && start < paintedFrom
  paintedFrom = start
  shownTurns = turns
  shownProject = project
  settleAnswered(turns)
  releaseAnswered(turns)
  const group = shownGroup()
  const botKey = JSON.stringify([shownBot(), phone.matches, group?.bots ?? null, newestAnswer(turns)?.id ?? null])
  if (start > 0) ordered.push(earlier)
  for (let turn of turns.slice(start)) {
    const rows = teamRows(agents, turn.id)
    if (turn.branchFrom !== null) ordered.push(existing.get(`${turn.id}:branch`) ?? branchDivider(turn))
    const vsig = JSON.stringify([threadVersions[turn.id] ?? null, readOnly(), askedBy, askedBy === null ? null : askCardBot(feed, askedBy.id), phone.matches, group === null ? null : [group.id, senderOf(turn.by, group, viewer.userId)]])
    const kept = existing.get(`${turn.id}:prompt`)
    const prompt = kept !== undefined && kept.dataset.vsig === vsig ? kept : (turn.source === 'agent' ? agentRow(turn) : askedBy !== null ? askerRow(turn, askCardBot(feed, askedBy.id), askActions.spirit) : turn.task !== undefined ? taskDivider(turn) : userRow(turn))
    prompt.dataset.turn = turn.id
    prompt.dataset.part = 'prompt'
    prompt.dataset.vsig = vsig
    if (turn.promptless !== true) ordered.push(prompt)
    if ((turn.skipped?.length ?? 0) > 0) {
      const skips = existing.get(`${turn.id}:skipped`) ?? skippedRow(turn, group?.bots ?? [])
      Object.assign(skips.dataset, { turn: turn.id, part: 'skipped' })
      ordered.push(skips)
    }
    const parts = replyParts(turn)
    turn.slipped?.forEach(({ text }, index) => {
      const earlier = parts[index]!
      const earlierSig = signature(earlier, [], botKey, false)
      let before = existing.get(`${turn.id}:reply-${index}`)
      if (before?.dataset.sig !== earlierSig) before = assistantRow(earlier, [], project, false, false)
      Object.assign(before.dataset, { turn: turn.id, part: `reply-${index}`, sig: earlierSig })
      if (earlier.text !== '' || earlier.cards.length > 0 || earlier.permissions.length > 0 || earlier.approvals.length > 0) ordered.push(before)
      const kept = existing.get(`${turn.id}:slipped-${index}`)
      const row = kept !== undefined && kept.dataset.vsig === vsig && kept.querySelector('.user-message')?.textContent === text ? kept : slippedRow(turn, text)
      row.dataset.vsig = vsig
      Object.assign(row.dataset, { turn: turn.id, part: `slipped-${index}` })
      ordered.push(row)
    })
    const whole = turn
    turn = parts.at(-1)!
    const newest = whole === turns.at(-1)
    const sig = signature(turn, rows, botKey, newest)
    let reply = existing.get(`${turn.id}:reply`)
    if (!reply || reply.dataset.sig !== sig) {
      const foldOpen = reply?.querySelector<HTMLDetailsElement>('.tool-fold')?.open === true
      const rowStates = reply ? collectRowStates(reply) : new Map<string, RowState>()
      const listState = reply ? listStateOf(reply) : null
      reply = assistantRow(turn, rows, project, newest)
      Object.assign(reply.dataset, { turn: turn.id, part: 'reply', sig })
      replyTexts.set(reply, turn.text)
      const shown = liveShown.get(turn.id)
      if (turn.running && liveFeeds.has(turn.id)) {
        reply.dataset.live = '1'
        if (shown !== undefined) reply.querySelector('.md')!.replaceChildren(renderMarkdown(steadyLiveText(shown, turn.text)))
      }
      const fold = reply.querySelector<HTMLDetailsElement>('.tool-fold')
      if (fold) fold.open = foldOpen
      for (const row of reply.querySelectorAll<HTMLDetailsElement>('.tool-row')) {
        const state = rowStates.get(row.dataset.key ?? '')
        if (state?.open === true) ensureToolDetail(row)
        if (state) row.open = state.open
      }
      rebuilt.push({ reply, rowStates, listState })
    } else if (patchReply(reply, turn)) grew = true
    ordered.push(reply)
    turn.tasks?.forEach((id) => {
      const card = existing.get(`${turn.id}:task-${id}`) ?? taskCard(id)
      Object.assign(card.dataset, { turn: turn.id, part: `task-${id}` })
      ordered.push(card)
    })
  }
  ordered.push(...messages.querySelectorAll<HTMLElement>(':scope > .chat-loading'))
  ordered.push(...unanswered(turns.map(turn => ({ id: turn.id, text: turn.prompt }))))
  ordered.push(...unsentRows())
  const reordered = ordered.some((node, index) => messages.children[index] !== node) || messages.children.length !== ordered.length
  if (reordered && addedAbove) {
    const fromEnd = stage.scrollHeight - stage.scrollTop
    placeRows(ordered)
    stage.scrollTop = stage.scrollHeight - fromEnd
    lastTop = stage.scrollTop
  } else if (reordered) placeRows(ordered)
  if (detail !== null && !detail.link.isConnected) closeDetail(false)
  if (rebuilt.length > 0) {
    requestAnimationFrame(() => {
      for (const { reply, rowStates, listState } of rebuilt) {
        setListState(reply, listState)
        for (const row of reply.querySelectorAll<HTMLDetailsElement>('.tool-row')) {
          const state = rowStates.get(row.dataset.key ?? '')
          if (state) setRowScroll(row, state.scrollTop)
        }
      }
    })
  }
  if (firstPaint) readerUntil = 0
  if (following() && !addedAbove && (reordered || grew)) toBottom(firstPaint ? 'auto' : 'smooth')
  syncQuestionCards()
}

function placeRows(ordered: HTMLElement[]): void {
  const keep = new Set<Node>(ordered)
  for (const node of [...messages.childNodes]) if (!keep.has(node)) node.remove()
  let next = messages.firstChild
  for (const row of ordered) {
    if (row === next) next = row.nextSibling
    else messages.insertBefore(row, next)
  }
}

function showLoader(): void {
  clearTimeout(loaderTimer)
  loadingChat = true
  loaderTimer = window.setTimeout(() => messages.append(Object.assign(document.createElement('p'), { className: 'chat-loading', textContent: 'Loading chat…' })), LOADER_DELAY_MS)
}

function stopLoader(): void {
  clearTimeout(loaderTimer)
  loadingChat = false
  messages.querySelector('.chat-loading')?.remove()
  updateJump()
}

function revealOpenedTurn(): void {
  if (revealTurn === null) return
  const node = messages.querySelector<HTMLElement>(`[data-turn="${CSS.escape(revealTurn)}"][data-part="reply"]`)
  revealTurn = null
  if (node === null) { stick = true; return }
  requestAnimationFrame(() => node.scrollIntoView({ block: 'start' }))
}

async function refresh(): Promise<void> {
  if (!root) return
  const mine = ++generation
  refreshing = mine
  const storedLeaf = stored(`skd.chat.leaf.${root}`)
  const params = new URLSearchParams()
  if (storedLeaf) params.set('leaf', storedLeaf)
  const have = haveParam(held, root)
  if (have !== null) params.set('have', have)
  const query = params.toString()
  const [thread, jobs, queue] = await Promise.all([getJson(`/api/jobs/${encodeURIComponent(root)}/thread${query ? `?${query}` : ''}`), getJson(`/api/jobs?chat=${encodeURIComponent(root)}`), getJson(`/api/jobs/${encodeURIComponent(root)}/queue`)]).finally(() => { if (refreshing === mine) refreshing = null })
  if (mine !== generation || !root) return
  stopLoader()
  if (!thread.ok) {
    if (thread.status === 404) { if (revealTurn !== null) dispatchEvent(new CustomEvent('quiet:toast', { detail: 'This chat was deleted.' })); revealTurn = null; dispatchEvent(new Event('quiet:new-chat')); showInBackground('welcome'); return }
    chatError(`Could not reach the chat: ${errorText(thread)}. Retrying…`); schedule(); return
  }
  const taken = takeThread(held, root, { messages: thread.data.messages, turns: thread.data.turns, from: thread.data.from })
  if (taken === null) { held = null; recentThreads.drop(root); return void refresh() }
  held = taken.held
  if (held !== null) recentThreads.keep(held)
  clearChatError()
  const all = readArray(jobs.ok ? jobs.data.jobs : []) as unknown as Array<AgentJob & TurnJob & { threadRoot?: string; purpose?: string; label?: string; project?: string | null; cwd?: string | null; bot?: string; owner?: string }>
  const turnsJobs = all.filter(job => job.threadRoot === root)
  agents = all.filter(job => job.purpose !== 'chat')
  const rootJob = all.find(job => job.id === root)
  if (typeof rootJob?.engine === 'string' && rootJob.engine !== '') document.body.dataset.chatEngine = rootJob.engine
  if (rootJob !== undefined) showChatBot(typeof rootJob.bot === 'string' ? rootJob.bot : null)
  if (rootJob !== undefined) rootOwner = typeof rootJob.owner === 'string' ? rootJob.owner : null
  rootCwd = rootJob?.cwd ?? null
  chatTitle = typeof rootJob?.label === 'string' ? rootJob.label : ''
  chatTitleLoaded = true
  const project = rootJob?.project ?? null
  threadVersions = (thread.data.versions ?? {}) as Record<string, VersionEntry>
  branchPoints = readArray(thread.data.branchPoints) as unknown as BranchPoint[]
  asks = readArray(thread.data.asks) as unknown as AskTurnView[]
  askedBy = (thread.data.askedBy ?? null) as typeof askedBy
  askedIn = (thread.data.askedIn ?? null) as typeof askedIn
  threadGroup = readGroupHead(thread.data.group)
  const nowRunning = thread.data.running === true
  setRunning(nowRunning)
  paintQueue(queue.ok ? readArray(queue.data.items) as unknown as QueuedItem[] : [])
  paint(withSettingsCards(turnsFrom(taken.messages, turnsJobs, threadGroup?.speakers ?? {}), readArray(thread.data.settingsApprovals) as unknown as SettingsCardView[]), project)
  paintHead()
  revealOpenedTurn()
  if (wasRunning && !nowRunning) void loadCommands()
  wasRunning = nowRunning
  paintContextMeter(thread.data.usage as { contextPercent: number | null; costUsd: number | null } | undefined)
  const lives = readLives(thread.data)
  if (lives.length > 0) openLiveText(lives, Array.isArray(thread.data.lives))
  else if (liveFeeds.size > 0) closeLiveText()
  runningSince = new Map(shownTurns.flatMap(turn => turn.running ? [[turn.id, runningSince.get(turn.id) ?? Date.now()] as const] : []))
  schedule()
}

function paintContextMeter(usage: { contextPercent: number | null; costUsd: number | null } | undefined | null): void {
  const meter = $('ctx-meter')
  const percent = usage === undefined || usage === null ? null : usage.contextPercent
  const cost = usage === undefined || usage === null ? null : usage.costUsd
  if (!isAdmin() || (percent === null && cost === null)) {
    meter.hidden = true
    return
  }
  meter.hidden = false
  const circumference = 2 * Math.PI * 7.5
  const fill = meter.querySelector('circle.fill') as SVGCircleElement
  const ratio = percent === null ? 0 : Math.min(100, Math.max(0, percent)) / 100
  fill.setAttribute('stroke-dasharray', `${(ratio * circumference).toFixed(1)} ${circumference.toFixed(1)}`)
  fill.style.stroke = percent !== null && percent >= 80 ? 'var(--danger)' : ''
  fill.style.visibility = ratio === 0 ? 'hidden' : ''
  const value = percent === null ? '$' : `${Math.round(percent)}%`
  $('ctx-text').textContent = value
  const context = percent === null ? '' : `${value} of context used`
  const warning = percent !== null && percent >= 80 ? ' · compacts soon' : ''
  const details = `${context}${costText(percent, cost)}${warning} · Excludes stopped replies`
  meter.setAttribute('aria-label', details)
  $('ctx-tooltip').textContent = details
}

function schedule(): void {
  clearTimeout(pollTimer)
  if (!root || $('conversation').hidden || document.visibilityState !== 'visible') { stopPolling(); return }
  const asking = asks.some(ask => ask.status === 'running')
  const unstreamed = shownTurns.some(turn => turn.running && !liveFeeds.has(turn.id))
  const joining = [...runningSince.values()].some(since => Date.now() - since < JOINING_MS)
  const stopping = shownTurns.some(turn => turn.running && turn.stopped)
  pollTimer = window.setTimeout(() => { if (refreshing === null) void refresh() }, asking || joining || stopping || (running && unstreamed) ? RUNNING_POLL_MS : IDLE_POLL_MS)
  tickTimer ||= window.setInterval(tickRunning, TICK_MS)
}

let runningSince = new Map<string, number>()
type LiveTurn = { jobId: string; offset: number; partial: boolean }
let liveSource: EventSource | null = null
const liveFeeds = new Map<string, LiveFeed>()
let liveFrame = 0
let liveRefreshTimer = 0
const liveShown = new Map<string, string>()
let liveRendered = new WeakMap<Element, string>()

function scheduleLiveRefresh(): void {
  clearTimeout(liveRefreshTimer)
  liveRefreshTimer = window.setTimeout(() => void refresh(), 150)
}

function readLives(data: Record<string, unknown>): LiveTurn[] {
  const valid = (entry: unknown): entry is LiveTurn => typeof (entry as LiveTurn | null)?.jobId === 'string' && typeof (entry as LiveTurn).offset === 'number'
  if (Array.isArray(data.lives)) return data.lives.filter(valid)
  return valid(data.live) ? [data.live] : []
}

const liveReply = (jobId: string): HTMLElement | null => messages.querySelector<HTMLElement>(`[data-turn="${CSS.escape(jobId)}"][data-part="reply"]`)

function closeLiveText(): void {
  liveSource?.close()
  liveSource = null
  liveFeeds.clear()
  cancelAnimationFrame(liveFrame)
  for (const node of messages.querySelectorAll<HTMLElement>('[data-live]')) delete node.dataset.live
}

function paintLiveFrame(): void {
  if (liveFeeds.size === 0) return
  liveFrame = requestAnimationFrame(paintLiveFrame)
  for (const [jobId, feed] of liveFeeds) {
    const turn = shownTurns.find(item => item.id === jobId && item.running)
    const reply = turn === undefined ? null : liveReply(jobId)
    const md = reply?.querySelector('.md')
    if (turn === undefined || md === undefined || md === null) continue
    reply!.dataset.live = '1'
    const text = steadyLiveText(liveShown.get(jobId), feed.text(replyParts(turn).at(-1)!.text))
    liveShown.set(jobId, text)
    if (liveRendered.get(md) === text) continue
    growText(md, text)
    liveRendered.set(md, text)
    if (following()) toBottom('auto')
  }
}

function liveUrl(lives: readonly LiveTurn[], together: boolean): string {
  const first = lives[0]!
  if (!together) return `/api/jobs/${encodeURIComponent(first.jobId)}/stream?offset=${first.offset}`
  return `/api/jobs/${encodeURIComponent(root ?? first.jobId)}/live?turns=${lives.map(live => `${encodeURIComponent(live.jobId)}:${live.offset}`).join(',')}`
}

function openLiveText(lives: readonly LiveTurn[], together: boolean): void {
  closeLiveText()
  for (const live of lives) {
    const feed = createLiveFeed(scheduleLiveRefresh)
    feed.setPartial(live.partial)
    liveFeeds.set(live.jobId, feed)
    const reply = liveReply(live.jobId)
    if (reply !== null) reply.dataset.live = '1'
  }
  const source = new EventSource(liveUrl(lives, together))
  if (together) for (const [jobId, feed] of liveFeeds) source.addEventListener(jobId, event => feed.push(`${(event as MessageEvent<string>).data}\n`))
  else source.onmessage = event => liveFeeds.get(lives[0]!.jobId)?.push(`${event.data}\n`)
  source.onerror = () => { closeLiveText(); schedule() }
  liveSource = source
  liveFrame = requestAnimationFrame(paintLiveFrame)
}

function stopPolling(): void {
  clearTimeout(pollTimer)
  clearInterval(tickTimer)
  tickTimer = 0
}

function chatHomeLine(): HTMLElement {
  const line = document.createElement('p')
  line.className = 'chat-error'
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'text-button'
  open.textContent = 'Open Chat home'
  open.onclick = openChatHome
  line.append(NO_CHAT_HOME, ' ', open)
  return line
}

type ChatStart = { engine: string; cwd: string; prompt: string; images: string[]; bot?: string; model?: string; project?: string; edit?: boolean; permissionMode?: string }

function showChatBot(bot: string | null): void {
  rootBot = bot
  const shown = bot ?? SHIKIDAN_BOT_ID
  if (document.body.dataset.chatBot === shown) return
  document.body.dataset.chatBot = shown
  dispatchEvent(new CustomEvent('quiet:chat-bot', { detail: shown }))
}

function askBot(): BotAsk {
  const ask: BotAsk = { bot: null, pending: false }
  dispatchEvent(new CustomEvent('quiet:collect-bot', { detail: ask }))
  return ask
}

async function createChat(start: ChatStart, trip = navigation, carryDraft = false): Promise<string | null> {
  const label = titleFrom(start.prompt)
  const result = await postJson('/api/jobs', { purpose: 'chat', ...(start.bot ? { bot: start.bot } : {}), engine: start.engine, ...(start.model ? { model: start.model } : {}), ...(start.project ? { project: start.project } : {}), ...(start.edit === undefined ? {} : { edit: start.edit }), ...(start.permissionMode ? { permissionMode: start.permissionMode } : {}), cwd: start.cwd, prompt: start.prompt, label, ...(start.images.length > 0 ? { images: start.images.map(path => ({ path })) } : {}) })
  if (!result.ok) { if (trip === navigation) chatError(errorText(result)); return null }
  if (trip !== navigation) return String(result.data.id)
  navigation += 1
  forgetQuestionCards()
  const from = drafts.owner()
  root = String(result.data.id)
  threadGroup = null
  resetChatTitle()
  historyTitles.set(root, label)
  if (carryDraft) drafts.adopt(from, root)
  else { keepRefusedDraft(); drafts.switchTo(root) }
  document.body.dataset.chat = root
  document.body.dataset.chatEngine = start.engine
  showChatBot(start.bot ?? SHIKIDAN_BOT_ID)
  paintHead()
  setUrl(root)
  dispatchEvent(new CustomEvent('quiet:chat-agents', { detail: root }))
  announceOpen(root)
  const made = root
  await refresh()
  return made
}

async function startChat(prompt: string, images: string[]): Promise<string | null> {
  const trip = navigation
  const { bot } = askBot()
  if (bot === null) { chatError('Pick a bot to start'); return null }
  const start = { bot: bot.id, engine: bot.engine, prompt, images }
  if (bot.ownProject || !isAdmin()) return await createChat({ ...start, cwd: '' }, trip, true)
  const home = await getJson('/api/chat/home')
  if (trip !== navigation) return null
  if (!home.ok) { chatError(errorText(home)); return null }
  if (home.data.ok !== true) { messages.append(chatHomeLine()); return null }
  return await createChat({ ...start, cwd: String(home.data.path) }, trip, true)
}

addEventListener('quiet:start-chat', (event) => {
  const detail = (event as CustomEvent<{ engine: string; model?: string; cwd: string; prompt: string; project?: string; edit?: boolean; permissionMode?: string }>).detail
  show('conversation')
  void createChat({ engine: detail.engine, model: detail.model, cwd: detail.cwd, prompt: detail.prompt, images: [], project: detail.project, edit: detail.edit, permissionMode: detail.permissionMode })
})

function draftTurn(prompt: string, images: string[]): Turn {
  return { id: 'pending', source: 'user', prompt, text: '', tools: 0, edits: [], steps: [], cards: [], permissions: [], approvals: [], images, thinking: false, started: Date.now(), ended: null, running: true, failed: false, stopped: false, error: '', errorDetail: '', versionOf: null, branchFrom: null, web: false }
}

function pendingRow(prompt: string, images: string[]): HTMLElement {
  const row = userRow(draftTurn(prompt, images))
  row.classList.add('pending')
  row.dataset.prompt = prompt
  row.dataset.known = JSON.stringify([...shownTurns.map(turn => turn.id), ...(queued.dataset.sig ?? '').split(',')])
  return row
}

function unanswered(arrived: { id: string; text: string }[]): HTMLElement[] {
  const rows = [...messages.querySelectorAll<HTMLElement>(':scope > .pending')]
  const left = new Map(arrived.map(item => [item.id, `\n\n${item.text}\n\n`]))
  const take = (id: string, row: HTMLElement): boolean => {
    const text = left.get(id)
    const part = `\n\n${row.dataset.prompt}\n\n`
    if (text === undefined || !text.includes(part)) return false
    left.set(id, text.replace(part, '\n\n'))
    return true
  }
  const byId = new Set(rows.filter(row => row.dataset.awaits !== undefined && left.has(row.dataset.awaits)))
  for (const row of byId) if (!take(row.dataset.awaits!, row)) left.delete(row.dataset.awaits!)
  return rows.filter(row => {
    if (byId.has(row)) return false
    const known = JSON.parse(row.dataset.known ?? '[]') as string[]
    return !arrived.some(item => !known.includes(item.id) && take(item.id, row))
  })
}

function clearEasterEgg(): void {
  easterEggRun?.abort()
  easterEggRun = null
  easterEgg.replaceChildren()
}

function startEasterEgg(prompt: string): void {
  clearEasterEgg()
  show('conversation')
  const reply = ($('assistant-row') as HTMLTemplateElement).content.firstElementChild!.cloneNode(true) as HTMLElement
  reply.querySelector('time')!.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  easterEgg.append(userRow(draftTurn(prompt, [])), reply)
  toBottom()
  easterEggRun = new AbortController()
  void playBadApple(reply.querySelector('.msg-body') as HTMLElement, easterEggRun.signal, () => toBottom())
}

type CardSend = { turnId: string }
type ContinueSend = { turnId: string; ai: string }
type ReplyResult = Awaited<ReturnType<typeof postJson>>

function replyBody(chat: string, prompt: string, images: string[], card: CardSend | undefined, continued?: ContinueSend): Record<string, unknown> {
  const leaf = stored(`skd.chat.leaf.${chat}`)
  const ai = continued?.ai ?? pickedAi(chat)
  return {
    message: prompt,
    ...(images.length > 0 ? { images: images.map(path => ({ path })) } : {}),
    ...replyChoices(),
    ...(ai === undefined ? {} : { ai }),
    ...(continued !== undefined ? { continueFrom: continued.turnId } : card !== undefined ? { parentTurnId: card.turnId } : leaf ? { parentTurnId: leaf } : {}),
    ...(card !== undefined || continued !== undefined || pendingFrom === null ? {} : { from: pendingFrom }),
  }
}

function settleCardSend(card: CardSend | undefined, result: ReplyResult): void {
  if (card === undefined) return
  if (!result.ok) { answeredCards.delete(card.turnId); return }
  const item = result.status === 202 ? (result.data.item as { id?: unknown } | undefined)?.id : ''
  if (typeof item === 'string' && cancelledItems.has(item)) answeredCards.delete(card.turnId)
  else answeredCards.set(card.turnId, typeof item === 'string' ? item : '')
}

async function sendMessage(outgoing: Draft, options: { card?: CardSend; continued?: ContinueSend } = {}): Promise<boolean> {
  const files = outgoing.attachments.filter(entry => entry.kind === 'file').map(entry => shellQuote(entry.path))
  const prompt = [outgoing.text, ...files].filter(Boolean).join(' ')
  const images = outgoing.attachments.filter(entry => entry.kind === 'image').map(entry => entry.path)
  const { card, continued } = options
  clearEasterEgg()
  show('conversation')
  stick = true
  const key = drafts.owner()
  const trip = navigation
  if (!root) return await startFromComposer(outgoing, prompt, images, key, trip)
  const pending = pendingRow(prompt, images)
  messages.append(pending)
  syncQuestionCards()
  toBottom()
  const chat = root
  const result = await postJson(`/api/jobs/${encodeURIComponent(chat)}/reply`, replyBody(chat, prompt, images, card, continued))
  settleCardSend(card, result)
  const here = trip === navigation
  if (!result.ok) { pending.remove(); syncQuestionCards() }
  if (!result.ok && result.status === 409 && result.data.error === BOT_GONE && here) {
    refusedChat = chat
    if (card === undefined) { refusedDraft = outgoing; refusedFrom = key }
    repaint()
    return false
  }
  if (!result.ok) { if (card === undefined) { if (here) chatError(errorText(result)); recoverDraft(key, outgoing) } return false }
  if (result.status !== 202) pickAi(chat, null)
  if (!here) return true
  if (card === undefined) { pendingFrom = null; paintComposerBanner() }
  if (result.status !== 202 && typeof result.data.id === 'string') storeLeaf(result.data.id)
  if (result.status !== 202) setRunning(true)
  const awaited = result.status === 202 ? (result.data.item as { id?: unknown } | undefined)?.id : result.data.id
  if (typeof awaited === 'string') pending.dataset.awaits = awaited
  await refresh()
  if (typeof awaited !== 'string') { pending.remove(); syncQuestionCards() }
  toBottom()
  return true
}

async function startFromComposer(outgoing: Draft, prompt: string, images: string[], key: string, trip: number): Promise<boolean> {
  const draft = pendingRow(prompt, images)
  messages.replaceChildren(draft, ...unsentRows()); setRunning(true); toBottom()
  const made = await (openGroup === null ? startChat(prompt, images) : startGroupChat(prompt))
  if (made !== null) { if (root === made) awaitTurn(draft, made); return true }
  if (trip === navigation) {
    setRunning(false)
    messages.replaceChildren(...messages.querySelectorAll('.chat-error'), ...unsentRows())
  }
  recoverDraft(key, outgoing)
  return false
}

function keepRefusedDraft(): void {
  if (refusedDraft === null) return
  recoverDraft(refusedFrom, refusedDraft)
  refusedDraft = null
}

function recoverDraft(key: string, failed: Draft): void {
  if (drafts.recover(key, failed) === 'unsent' && key === drafts.owner()) messages.append(...unsentRows())
}

const unsentCards = new WeakMap<Draft, HTMLElement>()
function unsentRows(): HTMLElement[] {
  const key = drafts.owner()
  return drafts.unsent(key).map(draft => {
    const card = unsentCards.get(draft) ?? notSentCard(draft)
    unsentCards.set(draft, card)
    return card
  })
}

function notSentCard(draft: Draft): HTMLElement {
  const card = document.createElement('div')
  card.className = 'turn-error not-sent'
  card.setAttribute('role', 'alert')
  card.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 22 22"><circle cx="11" cy="11" r="9"/><path d="M11 6.5v5.5"/><circle cx="11" cy="15.3" r=".6" fill="currentColor"/></svg>')
  const body = document.createElement('div')
  const title = document.createElement('strong'); title.textContent = 'Not sent'
  body.append(title)
  if (draft.text !== '') {
    const text = document.createElement('p'); text.className = 'not-sent-text'; text.textContent = draft.text
    body.append(text)
  }
  for (const kind of ['image', 'file'] as const) {
    const names = draft.attachments.filter(entry => entry.kind === kind).map(entry => shownDropName(entry.path))
    if (names.length === 0) continue
    const summary = document.createElement('p')
    summary.textContent = `${names.length} ${kind}${names.length === 1 ? '' : 's'}: ${names.join(', ')}`
    body.append(summary)
  }
  const actions = document.createElement('div'); actions.className = 'error-actions'
  const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'retry-button'
  retry.insertAdjacentHTML('afterbegin', '<svg><use href="#history-icon"/></svg>'); retry.append('Retry')
  retry.onclick = () => { drafts.forget(draft); card.remove(); void sendMessage(draft) }
  actions.append(retry)
  const copyText = [draft.text, ...draft.attachments.map(entry => shellQuote(entry.path))].filter(Boolean).join(' ')
  if (copyText !== '') actions.append(copyButton(copyText))
  body.append(actions)
  card.append(body)
  return card
}

function awaitTurn(row: HTMLElement, id: string): void {
  row.dataset.awaits = id
  if ([...messages.querySelectorAll<HTMLElement>(':scope > [data-turn]')].some(node => node.dataset.turn === id)) row.remove()
}

function replyChoices(): { model?: string; permissionMode?: string } {
  if (rootBot !== null || root === null) return {}
  const model = stored(`skd.chat.model.${root}`)
  const engine = document.body.dataset.chatEngine
  return {
    ...(model ? { model } : {}),
    ...(engine === 'codex' ? {} : { permissionMode: chatModeChoice(root, stored) }),
  }
}

type ListedJob = AgentJob & TurnJob & { threadRoot: string; purpose?: string; project?: string | null; chatId?: string; label: string }

function paintHistory(items: HistoryItem[]): void {
  rollText($('history-count'), items.length ? `(${items.length})` : '')
  const list = $('history-list')
  if (!items.length) { list.replaceChildren(Object.assign(document.createElement('p'), { className: 'history-empty', textContent: 'Nothing yet. Write a message or open a terminal to start.' })); historySignature = ''; return }
  const signature = JSON.stringify(items.map(item => [item.kind, item.id, item.title, item.updatedAt, item.kind === 'chat' ? [item.running, item.agents.map(job => [job.status, job.landedAt, job.stoppedAt])] : null]))
  if (signature === historySignature) return
  historySignature = signature
  const openIds = new Set([...list.querySelectorAll<HTMLElement>('details[open]')].map(item => item.dataset.item))
  const dotColors = new Map([...list.querySelectorAll<HTMLElement>('.live-dot')].map(dot => [(dot.closest('details') as HTMLElement).dataset.item, getComputedStyle(dot).backgroundColor]))
  list.replaceChildren(...items.map((item, index) => {
    const key = `${item.kind}:${item.id}`
    const signal = item.kind === 'chat' ? chatSignal(item.running, item.agents) : item.kind === 'terminal' && item.live ? { state: 'running' as const, count: 0 } : { state: null, count: 0 }
    const card = document.createElement('details'); card.className = 'history-item'; card.dataset.item = key; card.dataset.kind = item.kind; card.open = item.kind !== 'chat' && (openIds.size ? openIds.has(key) : index === 0)
    const summary = document.createElement('summary')
    if (item.kind === 'chat') summary.onclick = (event) => { event.preventDefault(); openChat(item.id) }
    const title = document.createElement('span')
    if (signal.state) { const dot = document.createElement('span'); dot.className = 'live-dot'; dot.dataset.state = signal.state; dot.title = signal.count ? `${signal.count} ${signal.state === 'running' ? 'running' : signal.state === 'needs-you' ? 'need you' : 'landed'}` : signal.state; title.append(dot); if (signal.count > 1) { const count = document.createElement('small'); count.className = 'dot-count'; count.textContent = String(signal.count); title.append(count) } }
    title.append(item.title ?? PRIVATE_TERMINAL)
    const dot = title.querySelector<HTMLElement>('.live-dot')
    if (dot) queueMicrotask(() => blendColor(dot, dotColors.get(key)))
    const time = document.createElement('time'); time.textContent = historyDay(item.updatedAt, Date.now())
    summary.append(title, time)
    const line = document.createElement('p'); line.textContent = historyLabel(item)
    const footer = document.createElement('footer')
    const kind = document.createElement('span'); kind.textContent = item.kind === 'chat' ? 'Chat' : item.kind === 'terminal' ? 'Terminal' : 'Claude Code'
    footer.append(kind)
    const actionText = historyAction(item)
    if (actionText) {
      const action = document.createElement('button'); action.type = 'button'; action.className = 'text-button'; action.textContent = actionText
      action.onclick = () => {
        const target = historyOpen(item)
        if (target === null) return
        if ('chat' in target) { openChat(target.chat); return }
        show('welcome')
        dispatchEvent(new CustomEvent('quiet:open-terminal', { detail: target.terminal }))
      }
      footer.append(action)
    }
    card.append(summary, line, footer)
    return card
  }))
  dispatchEvent(new Event('quiet:history-painted'))
}

function paintAgentsCount(jobs: ListedJob[]): void {
  const running = jobs.filter(job => job.chatId && job.status === 'running').length
  const badge = $('agents-count')
  rollText(badge, String(running))
  reveal(badge, running > 0)
}

let jobsTimer = 0
let historySignature = ''
async function pollJobs(): Promise<void> {
  clearTimeout(jobsTimer)
  if (document.visibilityState === 'visible') {
    const result = await getJson('/api/jobs')
    if (result.ok) paintAgentsCount(readArray(result.data.jobs) as unknown as ListedJob[])
    if (!$('history').hidden) { const feed = await getJson('/api/history'); if (feed.ok) paintHistory(readArray(feed.data.items) as unknown as HistoryItem[]) }
  }
  jobsTimer = window.setTimeout(() => void pollJobs(), IDLE_POLL_MS)
}

export function openChat(id: string, turn: string | null = null): void {
  clearEasterEgg()
  navigation += 1
  keepRefusedDraft()
  drafts.switchTo(id)
  root = id
  resetChatTitle()
  openGroup = null
  threadGroup = null
  rootBot = undefined
  rootOwner = undefined
  historyBot = botChats.find(chat => chat.id === id)?.bot
  refusedChat = null
  refusedDraft = null
  stick = turn === null
  revealTurn = turn
  if (turn !== null) storeLeaf(turn)
  if (historyBot === undefined) delete document.body.dataset.chatBot
  else document.body.dataset.chatBot = historyBot
  agents = []
  shownTurns = []
  drawnFrom = null
  paintedFrom = null
  held = recentThreads.get(id)
  asks = []
  askedBy = null
  askedIn = null
  forgetQuestionCards()
  closeLiveText()
  closeDetail(false)
  messages.replaceChildren(...unsentRows())
  readerHolds = false
  gliding = false
  pinned = true
  lastTop = stage.scrollTop
  showLoader()
  paintHead()
  setUrl(id)
  document.body.dataset.chat = id
  show('conversation')
  dispatchEvent(new CustomEvent('quiet:chat-agents', { detail: id }))
  announceOpen(id)
  void loadCommands()
  void refresh()
}

function announceOpen(id: string): void {
  dispatchEvent(new CustomEvent('quiet:chat-open', { detail: id }))
  chipSignature = ''
  announceChip()
}

function openGroupChat(id: string): void {
  dispatchEvent(new Event('quiet:new-chat'))
  openGroup = id
  drafts.switchTo(groupDraftKey(id))
  messages.replaceChildren(...unsentRows())
  setUrl(null, id)
  show('conversation')
  dispatchEvent(new CustomEvent('quiet:group-open', { detail: id }))
  chipSignature = ''
  paintHead()
  message.focus()
  if (choiceHead(id) === null) void getJson('/api/groups').then(result => {
    if (!result.ok || openGroup !== id) return
    groupChoices = readGroupChoices(result.data)
    if (choiceHead(id) !== null) { paintHead(); return }
    toast('That group isn’t available.')
    dispatchEvent(new Event('quiet:new-chat'))
  })
}

async function startGroupChat(prompt: string): Promise<string | null> {
  const group = openGroup!
  const trip = navigation
  const result = await postJson(`/api/groups/${encodeURIComponent(group)}/chats`, { message: prompt })
  if (!result.ok) { if (trip === navigation) chatError(errorText(result)); return null }
  chatGroups.set(String(result.data.chat), group)
  if (trip !== navigation) return String(result.data.chat)
  navigation += 1
  forgetQuestionCards()
  openGroup = null
  root = String(result.data.chat)
  resetChatTitle()
  drafts.adopt(groupDraftKey(group), root)
  paintHead()
  document.body.dataset.chat = root
  setUrl(root)
  dispatchEvent(new CustomEvent('quiet:chat-agents', { detail: root }))
  announceOpen(root)
  const made = root
  await refresh()
  return made
}

$('composer-banner-cancel').onclick = () => {
  pendingFrom = null
  paintComposerBanner()
  message.focus()
}

composer.onsubmit = (event) => {
  event.preventDefault()
  if ((running && !root) || readOnly()) return
  const draft = readComposer()
  draft.text = draft.text.trim()
  const hasAttachments = draft.attachments.length > 0
  if (!draft.text && !hasAttachments) return
  if (!root && openGroup === null) {
    const ask = askBot()
    if (ask.bot === null) {
      if (ask.pending) sendWhenBotsLoad = true
      else toast('Pick a bot to start')
      return
    }
  }
  closeSlashMenu()
  closeMentionMenu()
  if (!hasAttachments && isBadApple(draft.text)) {
    morph(composer, () => { message.value = ''; message.style.height = '' })
    startEasterEgg(draft.text)
    message.focus()
    return
  }
  morph(composer, () => { message.value = ''; message.style.height = '' })
  dispatchEvent(new Event('quiet:message-sent'))
  void sendMessage(draft)
  message.focus()
}

const slashMenu = document.createElement('div')
slashMenu.className = 'popover chat-slash-menu'
slashMenu.setAttribute('role', 'listbox')
slashMenu.setAttribute('aria-label', 'Slash commands')
slashMenu.hidden = true
composer.append(slashMenu)
let chatCommands: ChatCommand[] = []
let commandsForChat: string | null = null
let slashIndex = 0

async function loadCommands(): Promise<void> {
  if (root === null) return
  const current = root
  const result = await getJson(`/api/jobs/${encodeURIComponent(current)}/commands`)
  if (!result.ok || root !== current) return
  chatCommands = (readArray(result.data.commands) as unknown as ChatCommand[]).filter(command => typeof command.name === 'string')
  commandsForChat = current
  paintMarks()
}

function closeSlashMenu(): void {
  slashMenu.hidden = true
  slashIndex = 0
}

function insertSlashCommand(command: ChatCommand): void {
  message.value = `/${command.name} `
  message.dispatchEvent(new Event('input', { bubbles: true }))
  closeSlashMenu()
  message.focus()
}

function slashRow(command: ChatCommand): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'row'
  button.setAttribute('role', 'option')
  button.insertAdjacentHTML('afterbegin', '<svg><use href="#terminal-icon"/></svg>')
  const text = document.createElement('span')
  const name = document.createElement('code')
  name.textContent = `/${command.name}`
  const description = document.createElement('small')
  description.textContent = command.description
  text.append(name, description)
  button.append(text)
  button.onclick = () => insertSlashCommand(command)
  return button
}

function paintSlashMenu(matches: readonly ChatCommand[], query: string): void {
  const nodes: HTMLElement[] = []
  if (matches.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'row muted'
    empty.textContent = query === '' ? 'Commands appear after the first reply' : `No command starts with ${query}`
    nodes.push(empty)
  } else {
    const label = document.createElement('div')
    label.className = 'group-label'
    label.textContent = 'Commands'
    nodes.push(label, ...matches.map(slashRow))
  }
  const divider = document.createElement('div')
  divider.className = 'divider'
  const foot = document.createElement('div')
  foot.className = 'chat-menu-foot'
  foot.append('Commands come from the agent — ')
  const key = document.createElement('kbd')
  key.textContent = 'Enter'
  foot.append(key, ' to insert')
  slashMenu.replaceChildren(...nodes, divider, foot)
  slashMenu.hidden = false
  slashIndex = 0
  markSlashCurrent(matches)
}

function markSlashCurrent(matches: readonly ChatCommand[]): void {
  const rows = [...slashMenu.querySelectorAll<HTMLButtonElement>('button.row')]
  rows.forEach((row, index) => {
    const current = index === slashIndex
    row.classList.toggle('current', current)
    row.setAttribute('aria-selected', String(current))
  })
}

function updateSlashMenu(): void {
  const query = slashQuery(message.value)
  if (query === null || root === null) {
    closeSlashMenu()
    return
  }
  if (commandsForChat !== root) {
    chatCommands = []
    void loadCommands()
  }
  paintSlashMenu(filterSlashCommands(chatCommands, query), query)
}

message.addEventListener('input', () => updateSlashMenu())
message.addEventListener('blur', () => setTimeout(() => { if (!slashMenu.contains(document.activeElement)) closeSlashMenu() }, 80))
document.addEventListener('click', (event) => {
  if (!(event.target instanceof Node) || slashMenu.contains(event.target) || message.contains(event.target)) return
  closeSlashMenu()
})

function leavesEnterAlone(event: KeyboardEvent, highlighted: boolean): boolean {
  const intent = enterIntent(event, highlighted)
  return intent === 'newline' || intent === 'none'
}

composer.addEventListener('keydown', (event) => {
  if (slashMenu.hidden && mentionMenu.hidden) return
  if (!slashMenu.hidden) {
    const matches = filterSlashCommands(chatCommands, slashQuery(message.value) ?? '')
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (matches.length > 0) {
        slashIndex = event.key === 'ArrowDown' ? (slashIndex + 1) % matches.length : (slashIndex - 1 + matches.length) % matches.length
        markSlashCurrent(matches)
      }
      return
    }
    if (event.key === 'Enter' && leavesEnterAlone(event, matches[slashIndex] !== undefined)) return
    if (event.key === 'Enter' || event.key === 'Tab') {
      if (matches.length === 0 && event.key === 'Tab') {
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (matches[slashIndex] !== undefined) insertSlashCommand(matches[slashIndex])
      else if (event.key === 'Enter') composer.requestSubmit()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      closeSlashMenu()
    }
    return
  }
  const mentionMatches = mentionEntries()
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (mentionMatches.length > 0) {
      mentionIndex = event.key === 'ArrowDown' ? (mentionIndex + 1) % mentionMatches.length : (mentionIndex - 1 + mentionMatches.length) % mentionMatches.length
      markMentionCurrent()
    }
    return
  }
  if (event.key === 'Enter' && leavesEnterAlone(event, mentionMatches[mentionIndex] !== undefined)) return
  if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault()
    event.stopImmediatePropagation()
    const entry = mentionMatches[mentionIndex]
    if (entry !== undefined) insertMention(entry.insert)
    else if (event.key === 'Enter') composer.requestSubmit()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    closeMentionMenu()
  }
}, true)

const mentionMenu = document.createElement('div')
mentionMenu.className = 'popover mention-menu'
mentionMenu.setAttribute('role', 'listbox')
mentionMenu.setAttribute('aria-label', 'Project files')
mentionMenu.hidden = true
composer.append(mentionMenu)
let mentionFiles: Array<{ path: string }> = []
let mentionQuery = ''
let mentionIndex = 0
let mentionTimer = 0
let mentionProject = ''

const mentionAsker = (): PickerBot | undefined => {
  const bot = root === null ? askBot().bot?.id : rootBot === undefined ? historyBot : rootBot ?? SHIKIDAN_BOT_ID
  return feed?.bots.find(entry => entry.id === bot)
}
const botEntries = (query = mentionQuery): Array<{ insert: string; bot?: CastBot }> => {
  const group = shownGroup()
  if (group !== null) return group.removed ? [] : groupMentions(group.bots, query)
  const asker = mentionAsker()
  const askable = feed?.bots.filter(bot => asker?.askable.includes(bot.id)) ?? []
  return botMentions(askable.map(bot => ({ id: bot.id, name: bot.name, look: bot.look, awake: true })), query)
}
const messageMarks = document.getElementById('message-marks')
function sentText(text: string): Array<string | HTMLElement> {
  return markedText(text, botEntries(''), commandsForChat === root ? chatCommands.map(command => command.name) : [])
}
const paintMarks = messageMarks === null ? () => {} : markComposer(message, messageMarks, () => ({ mentions: botEntries(''), commands: commandsForChat === root ? chatCommands.map(command => command.name) : [] }))
const mentionEntries = (): Array<{ insert: string }> => [...botEntries(), ...mentionFiles.map(file => ({ insert: file.path }))]

function closeMentionMenu(): void {
  clearTimeout(mentionTimer)
  mentionMenu.hidden = true
  mentionIndex = 0
}

function markMentionCurrent(): void {
  const rows = [...mentionMenu.querySelectorAll<HTMLButtonElement>('button.row')]
  rows.forEach((row, index) => {
    const current = index === mentionIndex
    row.classList.toggle('current', current)
    row.setAttribute('aria-selected', String(current))
  })
}

function insertMention(path: string): void {
  const token = mentionToken(message.value, message.selectionStart, botEntries('').map(entry => entry.insert))
  if (token === null) {
    closeMentionMenu()
    return
  }
  const start = message.selectionStart - token.length - 1
  message.setRangeText(`@${path} `, start, message.selectionStart, 'end')
  closeMentionMenu()
  message.dispatchEvent(new Event('input', { bubbles: true }))
  message.focus()
}

function mentionRow(file: { path: string }): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'row'
  button.setAttribute('role', 'option')
  button.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 20 20"><use href="#file-icon"/></svg>')
  const name = document.createElement('span')
  const marks = new Set(mentionMarks(file.path, mentionQuery))
  const caret = document.createElement('kbd')
  caret.className = 'rtn'
  caret.textContent = 'Enter'
  for (const [index, character] of [...file.path].entries()) {
    if (marks.has(index)) {
      const bold = document.createElement('b')
      bold.textContent = character
      name.append(bold)
    } else {
      name.append(character)
    }
  }
  button.append(name, caret)
  button.onclick = () => insertMention(file.path)
  return button
}

function memberRow(entry: { insert: string; bot?: CastBot }): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'row'
  button.setAttribute('role', 'option')
  if (entry.bot === undefined) button.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 20 20"><use href="#users-icon"/></svg>')
  else {
    const face = document.createElement('span')
    face.className = 'mention-face'
    setSpirit(face, entry.bot.look, 20, entry.bot.awake ? 'idle' : 'sleep')
    button.append(face)
  }
  const name = document.createElement('span')
  name.className = 'mention-name'
  name.textContent = entry.insert
  const caret = document.createElement('kbd')
  caret.className = 'rtn'
  caret.textContent = 'Enter'
  button.append(name, caret)
  button.onclick = () => insertMention(entry.insert)
  return button
}

function paintMentionMenu(): void {
  const matches = mentionFiles
  const members = botEntries()
  const nodes: HTMLElement[] = []
  if (members.length > 0) {
    const label = document.createElement('div')
    label.className = 'group-label'
    label.append(Object.assign(document.createElement('span'), { textContent: shownGroup() === null ? `${mentionAsker()?.name ?? 'This bot'} can ask` : 'In this group' }))
    nodes.push(label, ...members.map(memberRow))
  }
  if (matches.length === 0 && members.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'row muted'
    empty.textContent = mentionQuery === '' ? 'No files in this project yet' : `Nothing matches ${mentionQuery}`
    nodes.push(empty)
  } else if (matches.length > 0) {
    const label = document.createElement('div')
    label.className = 'group-label'
    const scope = document.createElement('span')
    scope.textContent = `Files in ${mentionProject === '' ? 'this project' : mentionProject}`
    const count = document.createElement('span')
    count.textContent = `${matches.length} match${matches.length === 1 ? '' : 'es'}`
    label.append(scope, count)
    nodes.push(label, ...matches.map(mentionRow))
  }
  mentionMenu.replaceChildren(...nodes)
  mentionMenu.hidden = false
  mentionIndex = 0
  markMentionCurrent()
}

async function loadMentionFiles(query: string): Promise<void> {
  if (root === null && !isAdmin()) return
  const result = await getJson(`/api/chat/files?root=${encodeURIComponent(root ?? '')}&q=${encodeURIComponent(query)}`)
  if (!result.ok || mentionMenu.hidden || query !== mentionQuery) return
  const payload = result.data as { files?: unknown; project?: unknown }
  mentionFiles = (readArray(payload.files) as unknown as Array<{ path: string }>).filter(file => typeof file.path === 'string')
  mentionProject = typeof payload.project === 'string' ? payload.project : ''
  paintMentionMenu()
}

function updateMentionMenu(): void {
  const token = mentionToken(message.value, message.selectionStart, botEntries('').map(entry => entry.insert))
  if (token === null) {
    closeMentionMenu()
    return
  }
  mentionQuery = token
  clearTimeout(mentionTimer)
  if (/\s/.test(token)) mentionFiles = []
  else mentionTimer = window.setTimeout(() => { void loadMentionFiles(token) }, 120)
  paintMentionMenu()
}

message.addEventListener('input', () => updateMentionMenu())

send.addEventListener('click', event => {
  if (send.dataset.mode !== 'stop') return
  event.preventDefault()
  void stopReply()
})
message.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !running || document.querySelector('.popover:not([hidden])') !== null) return
  event.preventDefault()
  void stopReply()
})

addEventListener('quiet:chat-agents', (event) => outcomes.setSource(`chat=${encodeURIComponent((event as CustomEvent<string>).detail)}`))
addEventListener('quiet:new-chat', () => { navigation += 1; keepRefusedDraft(); drafts.switchTo(NEW_CHAT_DRAFT); clearEasterEgg(); stopLoader(); outcomes.setSource(null); liveShown.clear(); liveRendered = new WeakMap(); root = null; openGroup = null; threadGroup = null; rootBot = undefined; rootOwner = undefined; refusedChat = null; refusedDraft = null; closeDetail(false); paintHead(); agents = []; shownTurns = []; drawnFrom = null; paintedFrom = null; held = null; asks = []; askedBy = null; askedIn = null; forgetQuestionCards(); threadVersions = {}; branchPoints = []; pendingFrom = null; paintComposerBanner(); closeLiveText(); messages.replaceChildren(...unsentRows()); paintQueue([]); setRunning(false); stopPolling(); setUrl(null); delete document.body.dataset.chat; delete document.body.dataset.chatEngine; delete document.body.dataset.chatBot; dispatchEvent(new CustomEvent('quiet:activity-scope', { detail: null })) })
addEventListener('quiet:open-chat', (event) => openChat((event as CustomEvent<string>).detail))
addEventListener('quiet:open-turn', (event) => { const { chat, turn } = (event as CustomEvent<{ chat: string; turn: string }>).detail; openChat(chat, turn) })
addEventListener('quiet:open-group', (event) => openGroupChat((event as CustomEvent<string>).detail))
addEventListener('quiet:groups-changed', () => { if (root !== null && shownGroup() !== null) void refresh() })
addEventListener('quiet:groups', (event) => {
  groupChoices = readGroupChoices((event as CustomEvent<unknown>).detail)
  paintHead()
})
addEventListener('quiet:bots', (event) => {
  takeFeed((event as CustomEvent<unknown>).detail)
  paintMarks()
  if (!sendWhenBotsLoad) return
  sendWhenBotsLoad = false
  const loaded = (event as CustomEvent<unknown>).detail !== null
  setTimeout(() => {
    if (root) return
    if (loaded) composer.requestSubmit()
    else toast('Couldn’t load your bots, so the message wasn’t sent. Try again.')
  }, 0)
})
addEventListener('quiet:show', (event) => { if ((event as CustomEvent<string>).detail === 'conversation') schedule(); else stopPolling() })
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); else stopPolling() })

addEventListener('quiet:history', (event) => takeHistory((event as CustomEvent<unknown>).detail))
void getJson('/api/bots').then(result => { if (result.ok && feed === null) takeFeed(result.data) })
void getJson('/api/groups').then(result => { if (result.ok && groupChoices.length === 0) { groupChoices = readGroupChoices(result.data); paintHead() } })
void getJson('/api/history').then(result => { if (result.ok && botChats.length === 0) takeHistory(result.data.items) })
async function learnViewer(): Promise<void> {
  viewer = await me()
  repaint()
}
void learnViewer()
addEventListener('quiet:people', () => void learnViewer())
matchMedia(PHONE_QUERY).addEventListener('change', repaint)
onMobileLayoutChange(() => { const group = shownGroup(); if (group !== null) paintGroupHead(group) })
noticeButton.onclick = () => {
  const asked = askThread()
  if (asked !== null) { dispatchEvent(new CustomEvent('quiet:open-chat', { detail: asked.in.id })); return }
  const draft = refusedDraft
  refusedDraft = null
  $('new-chat').click()
  if (draft !== null) recoverDraft(NEW_CHAT_DRAFT, draft)
}
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && detail !== null) { event.preventDefault(); closeDetail(true) } })
document.addEventListener('click', (event) => { if (detail !== null && !(event.target instanceof Node && detail.card.contains(event.target))) closeDetail(false) })
stage.addEventListener('scroll', () => {
  closeDetail(false)
  const top = stage.scrollTop
  if (!$('conversation').hidden) {
    if (top > lastTop && fromBottom() < 80) stick = true
    else if (top < lastTop && readerActive() && fromBottom() > 1) stick = false
  }
  if (top !== lastTop) pinned = fromBottom() < 1
  lastTop = top
  updateJump()
}, { passive: true })
stage.addEventListener('wheel', (event) => { if (event.deltaY < 0) readerInput() }, { passive: true })
stage.addEventListener('scrollend', () => {
  if (gliding) { gliding = false; if (following()) toBottom('auto') }
  endJump()
})
messages.addEventListener('click', () => { pinned = false })
if (typeof ResizeObserver === 'function') {
  const keepBottom = new ResizeObserver(() => { if (following() && pinned) toBottom('auto'); updateJump() })
  keepBottom.observe(stage)
  keepBottom.observe(messages)
}
messages.addEventListener('focusin', (event) => { if ((event.target as Element).matches(':focus-visible')) readerInput() })
stage.addEventListener('touchstart', () => { readerHolds = true; readerDragged = false; endJump() }, { passive: true })
stage.addEventListener('touchmove', () => { readerDragged = true }, { passive: true })
stage.addEventListener('pointerdown', (event) => {
  if (event.pointerType !== 'touch') readerHolds = true
  endJump()
})
const release = (fling: boolean): void => { if (readerHolds && fling) readerInput(READER_FLING_MS); readerHolds = false }
for (const name of ['touchend', 'touchcancel'] as const) addEventListener(name, () => release(readerDragged), { passive: true })
for (const name of ['pointerup', 'pointercancel'] as const) window.addEventListener(name, (event) => { if (event.pointerType !== 'touch') release(false) })
addEventListener('blur', () => release(false))
document.addEventListener('keydown', (event) => { if (UP_KEYS.has(event.key) || (event.key === ' ' && event.shiftKey)) readerInput() })
void getJson('/api/providers').then(result => {
  if (result.ok) providers = (readArray(result.data.providers) as unknown as LaunchProvider[]).filter(item => typeof item.id === 'string')
})
addEventListener('quiet:screen', (event) => { updateJump(); if ((event as CustomEvent<string>).detail === 'history') void pollJobs() })
jumpButton.addEventListener('mousedown', event => event.preventDefault())
jumpButton.addEventListener('click', jumpToBottom)
document.addEventListener('keydown', (event) => {
  const key = event.ctrlKey && event.key === 'End' || onMac && event.metaKey && event.key === 'ArrowDown'
  if (!key || $('conversation').hidden) return
  const target = event.target as Element
  const inComposer = composer.contains(target)
  const inChat = inComposer || target === document.body || target === document.documentElement || $('conversation').contains(target)
  if (!inChat || !inComposer && target.closest('[role="menu"], [role="dialog"]')) return
  if (inComposer) event.stopPropagation()
  const field = event.target instanceof HTMLElement && event.target.matches('input, textarea, select, [contenteditable]')
  if (!field) event.preventDefault()
  jumpToBottom()
}, true)
void pollJobs()
const initial = new URLSearchParams(location.search)
if (initial.get('chat')) openChat(initial.get('chat')!)
else if (initial.get('group')) openGroupChat(initial.get('group')!)
