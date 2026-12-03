# Chat load speed (big chats open and refresh fast)

Owner request 2026-12-03: "my moni maintainer's chat take forever to load" → "yes fix everything including speed improve".

Measured on the Moni Maintainer chat (85 prompts, 87 turns, 3,152 tool rows), throwaway server on current main:
- `GET /api/jobs/:id/thread` returns 38.7 MB of JSON, uncompressed, ~1.0 s cold / 0.9 s warm.
- 25.2 MB of it is base64 screenshot data inside 117 Read tool results; the browser already discards it (`client/tool-cards.ts:196`).
- The turn cache (`server/thread-cache.ts`, 32M-char budget) cannot hold this chat, so it never hits.
- The open chat re-fetches the whole thread every 5 s idle, every 0.7 s while a turn runs (`client/chat.ts` `refresh` + `schedule`).
- Chromium: thread arrives at 1.9 s, then 1.6 s of main-thread long tasks; 172,920 DOM elements, 98,375 of them inside collapsed tool rows (71,774 in diff cards). `JSON.parse` of the 38 MB is only 40 ms.

Worktree: `/home/lynchz/Work/kingpinggroup/shiki/.worktree/chat-load-speed`, branch `chat-load-speed`, base `origin/main` (c4281b68). `node_modules` is a symlink to the main checkout; never run `bun install` here.

## Decisions

1. Image tool results keep a marker without the base64: the image block is JSON-formatted with `source.data` removed. Marker for a PNG is exactly `{\n  "type": "image",\n  "source": {\n    "type": "base64",\n    "media_type": "image/png"\n  }\n}`. It still starts with `{` and matches `/"type":\s*"image"/`, so the client keeps showing "image".
2. Compression: gzip only, via one global Elysia `mapResponse` hook in a new module `server/compress-json.ts`, used on the root app before every route. Compress only when the handler returned a plain object or array, the request's `accept-encoding` contains `gzip`, `set.cookie` has no entries, and the JSON text is at least 1024 characters. Level 4: `Bun.gzipSync(text, { level: 4 })` (measured on the image-free Moni thread, 12.9 MB: level 1 → 4.98 MB in 35 ms, level 4 → 3.52 MB in 87 ms, level 6 → 3.44 MB in 121 ms). Response headers: everything in `set.headers`, plus `content-type: application/json; charset=utf-8`, `content-encoding: gzip`, `vary: accept-encoding`; status = `set.status` when it is a number, else 200. No new dependency.
3. Thread delta (rev cost measured on the Moni chat: 20-30 ms per load for 85 turns): every thread response carries `turns: { id, rev, settled }[]` (chain order) and `from: number`. `rev` is chained: `rev[i] = Bun.hash(rev[i-1] + JSON.stringify(<that turn's final messages>)).toString(36)`, with `rev[-1] = ''`, so one rev commits to the whole prefix. `settled = job.status !== 'running'`. The client sends `have=<count>.<rev of turn count-1>` for the leading run of turns it received as settled; the server returns `from = count` and only messages of turns `count..` when that rev equals its own `turns[count-1].rev`, else `from = 0` and every message. Without `have`, the response is today's full response plus `turns` and `from: 0`.
4. Client delta state lives in a new pure module `client/thread-held.ts`, held per chat root only (not per leaf: the chained rev already rejects a different chain). A response without a `turns` array is treated as full and nothing is held (old servers, the DOM test fakes).
5. Tool-row details (`.tool-detail`: diff card, bash head, output) are built only when the row is open, the first time it opens, or when its card changes while open. `rowSignature` uses `card.output.length` instead of `card.output`.
6. The chat draws the newest 20 turns first (`RECENT_TURNS = 20`) and 20 more (`EARLIER_STEP = 20`) each time an invisible sentinel at the top comes within 800 px of the visible area. Scroll position is kept by distance from the bottom. Opening a chat at a specific turn draws back to that turn. Switching chats resets to 20.

## Preserve

- `tool-cards.ts:196` image detection and `test/tool-cards.test.ts:13` ("Read of an image says image and keeps no output").
- Text tool results are byte-identical to today (only blocks without `text` and with a base64 `source` change).
- Requests without `accept-encoding: gzip` (tests using `app.handle`, curl without `--compressed`) get exactly today's bytes.
- Routes that return a `Response`, a string, a stream or a generator (shell page, `/js/:file`, SSE log streams, plugin proxies) are never touched by the compressor.
- `GET /api/jobs/:id/thread` without `have` keeps every existing field and value; `messages` stays the full flat list. CLI and other callers keep working.
- Turn cache rules from 10200003 (`server/thread-cache.ts`) are unchanged.
- Tool rows: open/closed state and inner scroll position survive repaints (`collectRowStates`, `setRowScroll`, `trackRowScroll`, `client/tool-row-scroll.ts`); `.tool-row:not([open]) .tool-err` CSS stays.
- `revealOpenedTurn` (`client/chat.ts`) still scrolls to the requested turn.
- `liveReply`, the activity-label lookup and the unsent-row check (`client/chat.ts`) only ever look up the newest turns, which are always drawn.
- Following/stick/jump-to-bottom behaviour: drawing earlier turns must not count as the reader scrolling.

## Constraints (every task)

- Comments: max 1 line, only for a trap no refactor can express. Decision records / measurements / rationale → commit body or docs/decisions/*.md — NEVER comment blocks.
- Do NOT match the surrounding code's comment density — existing dense files are legacy, not license.
- Work only in the worktree above. Never run `bun install`. Never start a server on port 7777 or touch `~/.config/shikidan`. A throwaway server, if needed: `HOME=$(mktemp -d) SKD_CONFIG_DIR=$(mktemp -d) SKD_PORT=7791 SKD_FAKE_ENGINES=1 bun server/index.ts`, stopped by PID.
- Write the failing test first, see it fail, then implement.
- While iterating run only the tests for files you touch; run the full suite ONCE at the end of the task (`bun test`).
- Type checks for touched areas: `bun run typecheck:server` (server), `bun run typecheck:studio` and `bunx tsc -p tsconfig.shell.json` (client).
- One commit per task, message exactly as given, no `Co-Authored-By` or other trailers. Do not push. Do not rebase onto anything but `origin/main`.
- Commit body: what changed and the measured effect, plain language, no comment blocks in code.

## Task 1 — screenshots stop riding in the chat data

File: `server/activity.ts`.

1. Add a module-private function next to `toolResultText`:
   `function withoutBase64(block: Record<string, unknown>): Record<string, unknown>` — if `block.source` is a record whose `data` is a string, return `{ ...block, source: <source without its data key> }`; otherwise return `block` unchanged.
2. In `toolResultText`, change `parts.push(text === '' ? (formatToolInput(block) || '') : text)` to format `withoutBase64(block)` instead of `block`.

Tests, `test/threads.test.ts`, inside `describe('tool rows in thread mode')`:
- `keeps an image tool_result as a marker without its base64 data`: log = assistant `tool_use` id `t1` name `Read` input `{"file_path":"/tmp/shot.png"}`, then user `tool_result` for `t1` with content `[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0KGgoAAAANSUhEUg=="}}]`. Expect `result` toBe `'{\n  "type": "image",\n  "source": {\n    "type": "base64",\n    "media_type": "image/png"\n  }\n}'`.
- `keeps the text next to an image and drops only the base64`: content `[{"type":"text","text":"Screenshot taken"},{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":"/9j/4AAQ"}}]`. Expect `result` toBe `'Screenshot taken\n{\n  "type": "image",\n  "source": {\n    "type": "base64",\n    "media_type": "image/jpeg"\n  }\n}'`.

Test, `test/tool-cards.test.ts`, next to the existing image test:
- `Read of an image marker without data still says image`: `toolCard(call({ title: 'Read', result: '{\n  "type": "image",\n  "source": {\n    "type": "base64",\n    "media_type": "image/png"\n  }\n}' }), false, 0)` toMatchObject `{ summary: 'image', output: '' }`.

Commit: `perf(chat): screenshots an agent reads no longer ride in the chat data`

## Task 2 — large JSON answers are gzipped

1. New file `server/compress-json.ts` exporting `export function compressJson()` that returns `new Elysia({ name: 'compress-json' }).mapResponse({ as: 'global' }, handler)` implementing Decision 2 with `Bun.gzipSync`. Export `export const COMPRESS_MIN_CHARS = 1024`. "Plain object" means `Object.getPrototypeOf(value) === Object.prototype`; arrays also count. Copy `set.headers` entries whose value is a string or number (as strings).
2. `server/index.ts`: in the `const app = new Elysia()` chain (around line 509), add `.use(compressJson())` directly after the `.onAfterResponse(...)` call and before `.get('/', ...)`.

Tests, new file `test/compress-json.test.ts` (build small apps with `new Elysia().use(compressJson())`, call `app.handle(new Request('http://localhost/...', { headers }))`, gunzip with `Bun.gunzipSync`):
- `gzips a large JSON answer when the request accepts gzip`: route returns `{ items: Array.from({ length: 100 }, (_, i) => ({ i, text: 'row text' })) }`; with `accept-encoding: gzip, deflate, br` → header `content-encoding` is `'gzip'`, `vary` is `'accept-encoding'`, `content-type` is `'application/json; charset=utf-8'`, gunzipped JSON toEqual the object.
- `leaves a large JSON answer plain without accept-encoding gzip` → `content-encoding` null, `await res.json()` toEqual the object.
- `leaves a JSON answer under 1024 characters plain` → route returns `{ ok: true }` with gzip accepted → `content-encoding` null.
- `keeps the status of a large error answer` → handler sets `set.status = 409` and returns the large object → status 409, `content-encoding` `'gzip'`.
- `keeps headers the handler set` → handler sets `set.headers['x-kept'] = 'yes'` and returns the large object → `x-kept` is `'yes'`, `content-encoding` `'gzip'`.
- `never touches Response or string answers` → one route returns `new Response('x'.repeat(5000))`, one returns `'y'.repeat(5000)`; with gzip accepted both have `content-encoding` null and bodies `'x'.repeat(5000)` / `'y'.repeat(5000)`.
- `applies to routes of plugins used after it` → `new Elysia().use(compressJson()).use(new Elysia().get('/p', () => large))` → `content-encoding` `'gzip'`.

Commit: `perf(server): large JSON answers are gzipped when the browser accepts it`

## Task 2b — the context meter reads each turn's log once

Found after Task 1 (instrumented throwaway server, Moni chat, warm loads): assembling the thread takes 2-3 ms, but `chatUsage` (`server/routes/jobs.ts`, used for the thread's `usage` field) takes 380-410 ms on every load, because it reads and redacts every turn's whole log (198 MB here) to find two numbers.

1. New file `server/chat-usage.ts`:
   - `export type ChatUsage = { contextPercent: number | null; costUsd: number | null }`
   - `export function logUsage(log: string): ChatUsage` — the loop body moved from `chatUsage` unchanged: for each line that `mentionsLogEvent(line, 'context')` or includes `"total_cost_usd"`, parse it; the last `isLogEvent(type, 'context')` line with a finite numeric `percentage` sets `contextPercent`; the last `type === 'result'` line with a finite numeric `total_cost_usd` sets `costUsd`; torn lines are skipped.
   - `export function createUsageCache(read: (path: string) => Promise<string> = readRedactedLog): { usage(paths: readonly string[], engine: string): Promise<ChatUsage> }` — keeps, per path, `{ size, mtimeMs, usage: ChatUsage }`. For each path in order: `stat` first (a log that grows mid-read stays keyed by its older size, same rule as `server/thread-cache.ts`); a path that cannot be stat'ed contributes nothing and is not kept; same size and mtime → reuse; otherwise `read`, `logUsage`, keep. Combine in order: each field takes the last non-null value. Return `costUsd` only when `engine === 'claude'`, else null.
   - `export const chatUsageOf = createUsageCache()` (shared instance).
2. `server/routes/jobs.ts`: delete `type ChatUsage` and the body of `chatUsage`; `chatUsage(chain, manager, engine)` returns `chatUsageOf.usage(chain.map(turn => manager.logPath(turn.id)), engine)`. Import `ChatUsage` from `../chat-usage` where it is still named.

Tests, new `test/chat-usage.test.ts` (real temp files under `mkdtemp`, context lines written as `{"type":"skd_context","percentage":N}`, cost lines as `{"type":"result","total_cost_usd":N}`):
- `logUsage takes the last context percentage and the last cost in a log` — lines context 12.5, cost 0.5, context 40, cost 1.25 → `{ contextPercent: 40, costUsd: 1.25 }`.
- `logUsage ignores a torn line` — a cut-off JSON line between valid ones → values from the valid lines.
- `usage takes each value from the last turn that reports it` — log A: context 30, cost 1; log B: context 50, no cost → `{ contextPercent: 50, costUsd: 1 }` for engine `'claude'`.
- `usage reports no cost for engines other than claude` — same logs, engine `'codex'` → `{ contextPercent: 50, costUsd: null }`.
- `usage reads an unchanged log once` — counting `read` wrapper; call `usage` twice on two logs → 2 reads total; append a line to log B, call again → 3 reads total.
- `a missing log contributes nothing` — one real log (context 20) and one path that does not exist → `{ contextPercent: 20, costUsd: null }` with engine `'claude'` and no throw.

Commit: `perf(chat): the context meter reads each turn's log once, not on every refresh`

## Task 3 — an open chat refreshes only the turns that changed

Server, `server/threads.ts` (add, exported):
- `export type ThreadTurn = { id: string; rev: string; settled: boolean }`
- `export function threadTurns(chain: readonly JobRecord[], messages: readonly ThreadMessage[]): ThreadTurn[]` — group `messages` by `jobId` (Map, push), then walk `chain` computing the chained rev of Decision 3; a turn with no messages hashes `[]`.
- `export function heldTurnCount(have: string | undefined, turns: readonly ThreadTurn[]): number` — parse `/^(\d+)\.([0-9a-z]+)$/`; return the count when `1 <= count <= turns.length` and `turns[count - 1].rev === rev`, else 0.
- `export function messagesFrom(messages: readonly ThreadMessage[], turns: readonly ThreadTurn[], from: number): ThreadMessage[]` — `from === 0` returns `[...messages]`; otherwise only messages whose `jobId` is one of `turns.slice(from)` ids, order kept.

Server, `server/routes/jobs.ts`, route `.get('/api/jobs/:id/thread', ...)`: after `const messages = ...`, compute `const turns = threadTurns(chain, messages)` and `const from = heldTurnCount(typeof query.have === 'string' ? query.have : undefined, turns)`; in the returned object set `messages: messagesFrom(messages, turns, from)` and add `turns` and `from` right after it.

Client, new file `client/thread-held.ts` (imports `ThreadMessage` type from `./chat-view`):
- `export type ThreadTurn = { id: string; rev: string; settled: boolean }`
- `export type HeldThread = { root: string; turns: ThreadTurn[]; messages: ThreadMessage[][] }`
- `export function haveParam(held: HeldThread | null, root: string): string | null` — null unless `held?.root === root`; count = number of leading `settled` turns; null when 0; else `${count}.${held.turns[count - 1].rev}`.
- `export type Taken = { held: HeldThread | null; messages: ThreadMessage[] }`
- `export function takeThread(held: HeldThread | null, root: string, data: { messages: unknown; turns?: unknown; from?: unknown }): Taken | null` — messages = `Array.isArray(data.messages) ? data.messages : []`. No `turns` array → `{ held: null, messages }`. `from = typeof data.from === 'number' ? data.from : 0`. When `from > 0` and (`held?.root !== root` or `held.messages.length < from`) → return `null` (caller refetches in full). Otherwise group received messages by `jobId` into `turns.slice(from)` order, `kept = from > 0 ? held.messages.slice(0, from) : []`, new held `{ root, turns, messages: [...kept, ...grouped] }`, return it with `messages: newHeld.messages.flat()`.

Client, `client/chat.ts`:
- Module state `let held: HeldThread | null = null`; set `held = null` in `openChat` (next to `shownTurns = []`) and in the `quiet:new-chat` listener (next to `shownTurns = []`).
- In `refresh()`: build the thread URL with `URLSearchParams` holding `leaf` (when stored) and `have` (from `haveParam(held, root)`, when not null). After the generation check and `thread.ok`, call `takeThread(held, root, thread.data)`; on `null` set `held = null` and `return void refresh()`; otherwise assign `held` and pass the taken `messages` to `turnsFrom` where `readArray(thread.data.messages)` is used today.

Tests:
- `test/threads.test.ts`, new `describe('thread turns')`: `a turn's rev changes when it or an earlier turn changes, not a later one` (3 done jobs, change one message of turn 2 → rev 1 equal, revs 2 and 3 differ); `a running turn is unsettled`; `heldTurnCount takes a matching prefix` (`'2.' + turns[1].rev` → 2); `heldTurnCount refuses a stale rev, a count past the chain, a malformed value and none` (`'2.zz'` → 0, `'9.' + turns[1].rev` → 0, `'x'` → 0, `undefined` → 0); `messagesFrom keeps only the turns after from` (from 2 of 3 → only turn 3's messages).
- `test/jobs-routes.test.ts`, in `describe('GET /api/jobs/:id/thread')`, following the existing chat-thread setup there: `sends only the turns after the ones the caller holds` — two done turns; plain GET → `from` 0 and messages of both turns; `?have=1.<turns[0].rev>` → `from` 1 and only turn 2's messages; `?have=2.<turns[1].rev>` → `from` 2 and `messages` `[]`; `?have=1.bogus` → `from` 0 and both turns.
- New `test/thread-held.test.ts`: `haveParam counts only leading settled turns` (settled, settled, unsettled → `'2.<rev2>'`); `haveParam is null for another chat or nothing held`; `takeThread without turns holds nothing and passes messages through`; `takeThread appends new turns to the held prefix` (held 2 turns, data from 2 with turn 3 messages → flat messages of 1, 2, 3); `takeThread replaces a running turn` (held turns 1 settled + 2 running, data from 1 with new turn 2 messages → turn 1 kept, turn 2 new); `takeThread asks for a full load when it holds too little` (from 3, held 1 turn → `null`).

Commit: `perf(chat): an open chat refreshes only the turns that changed`

## Task 4 — tool rows build their output only when opened

File `client/chat.ts`:
1. Add `const rowCards = new WeakMap<HTMLDetailsElement, { card: ToolCard; turn: Turn }>()`.
2. Add `function ensureToolDetail(row: HTMLDetailsElement): void` — return if `row.querySelector(':scope > .tool-detail')` exists or `rowCards.get(row)` is undefined; else `toolDetail(card, turn)`, append it when not null, then `trackRowScroll(row)`.
3. `toolRow`: replace building and appending the detail with `rowCards.set(row, { card, turn })` and `row.addEventListener('toggle', () => { if (row.open) ensureToolDetail(row) })`, registered BEFORE the existing `trackRowScroll(row)` call so the detail exists when `tool-row-scroll.ts`'s own toggle listener restores the saved scroll.
4. `paintToolList`, update branch: after `row.replaceChildren(toolSummary(card))`, `rowCards.set(row, { card, turn })`; then only when `row.open`: `ensureToolDetail(row)` and `setRowScroll(row, saved)`. Remove the unconditional detail build there.
5. `paint()`: where a rebuilt reply restores row state (`if (state) row.open = state.open`), call `ensureToolDetail(row)` first when `state.open` is true.
6. `rowSignature`: replace `card.output` with `card.output.length`.

Tests, `test/chat-flow.dom.ts`: add a fixture chat `'c-tool-done'` to `chats` — thread `[prompt('c-tool-done', 'Run it'), { role: 'assistant', kind: 'tool', jobId: 'c-tool-done', title: 'Bash', detail: 'echo hello', input: '{"command":"echo hello"}', result: 'hello', resultIsError: false, toolUseId: 'tu1' }, { role: 'assistant', kind: 'text', jobId: 'c-tool-done', text: 'Done.' }]`, jobs `[job('c-tool-done', 'c-tool-done', 'done')]`. Add `a closed tool row has no output until it opens` (open `c-tool-done`; the `.tool-row` has no `.tool-detail`; set `row.open = true` and dispatch `new window.Event('toggle')`; `.tool-row .tool-detail .term-out` textContent contains `'hello'`) and `an open tool row keeps its output across a refresh` (open it as above, run the next poll, the row is still open and its `.term-out` still contains `'hello'`). Update any existing test that reads `.tool-detail` of a closed row to open the row first.

Commit: `perf(chat): tool rows build their output only when opened`

## Task 5 — big chats draw the newest turns first

Measured after Task 4 (CPU profile of opening the Moni chat in Chromium): `paint` 859 ms, of which code highlighting (`client/code-highlight` via markdown) 702 ms and the layout forced by `fromBottom` in `toBottom` 380 ms; all of it scales with the number of turns drawn.

Base: the worktree already contains the landed jump-to-bottom commit 696e025f. The stage scroll handler (`stage.addEventListener('scroll', ...)` in `client/chat.ts`) only changes `stick` when the reader moves toward or away from the bottom, and `pinned` from `fromBottom()`; keeping the distance from the bottom unchanged while older turns are added above is therefore neutral for following, pinned and the Jump pill. All anchoring happens inside `paint()`, so `paint()`'s own `following() && (reordered || grew)` → `toBottom` check sees an unchanged `fromBottom()`.

1. `client/chat-view.ts`: add `export const RECENT_TURNS = 20`, `export const EARLIER_STEP = 20` and
   `export function drawnStart(turnCount: number, current: number | null, revealIndex: number): number` — `newest = Math.max(0, turnCount - RECENT_TURNS)`; `start = current === null ? newest : Math.min(current, newest)`; return `revealIndex >= 0 ? Math.min(start, revealIndex) : start`. The first drawn index only ever moves earlier while a chat stays open; it never slides when new turns arrive.
2. `client/chat.ts`, state: `let drawnFrom: number | null = null` (first drawn turn index of the open chat) and `let paintedFrom: number | null = null` (the index the last paint used). Set both to `null` in `openChat` and in the `quiet:new-chat` listener, next to `shownTurns = []`.
3. `client/chat.ts`, sentinel: module-level `const earlier = document.createElement('div')` with `className = 'chat-earlier'` and `aria-hidden="true"`, and `const earlierWatch = 'IntersectionObserver' in window ? new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) drawEarlier() }, { root: stage, rootMargin: '800px 0px 0px 0px' }) : null`, then `earlierWatch?.observe(earlier)`.
4. `client/chat.ts`, `function drawEarlier(): void` — return unless `earlier.isConnected` and `drawnFrom !== null && drawnFrom > 0`; `drawnFrom = Math.max(0, drawnFrom - EARLIER_STEP)`; `paint(shownTurns, shownProject)`; then `earlierWatch?.unobserve(earlier)` and `earlierWatch?.observe(earlier)` so a batch that leaves the sentinel inside the margin fires again.
5. `client/chat.ts`, `paint(turns, project)`:
   - At the top: `const reveal = revealTurn === null ? -1 : turns.findIndex(turn => turn.id === revealTurn)`; `drawnFrom = drawnStart(turns.length, drawnFrom, reveal)`; `const start = drawnFrom`; `const addedAbove = !firstPaint && paintedFrom !== null && start < paintedFrom`; `paintedFrom = start`.
   - The per-turn loop iterates `turns.slice(start)` instead of `turns`. Everything else keeps the full `turns` (`shownTurns`, `settleAnswered`, `newestAnswer`, `unanswered`, `runningSince` in `refresh`).
   - When `start > 0`, put `earlier` first in `ordered` (before the first turn's rows).
   - Around `placeRows(ordered)`: when `addedAbove`, take `const fromEnd = stage.scrollHeight - stage.scrollTop` before it and after it set `stage.scrollTop = stage.scrollHeight - fromEnd` and `lastTop = stage.scrollTop`.
6. `public/quiet.css`: `.chat-earlier { height: 1px; overflow-anchor: none; }` next to the other chat message rules.

Tests:
- `test/chat-view.test.ts`, new `describe('drawnStart')`: `draws the newest 20 turns of a long chat` (`drawnStart(25, null, -1)` → 5), `draws a short chat whole` (`drawnStart(10, null, -1)` → 0), `does not slide when a new turn arrives` (`drawnStart(26, 5, -1)` → 5), `reaches back to a revealed turn` (`drawnStart(50, null, 3)` → 3), `keeps the newest 20 when the revealed turn is recent` (`drawnStart(50, null, 45)` → 30), `draws the newest 20 again when the chat shrinks` (`drawnStart(12, 30, -1)` → 0).
- `test/chat-flow.dom.ts`: a fixture chat `'c-long'` with 30 done turns `t1`..`t30` (each a prompt `Question N` and a text reply `Answer N`, jobs with `threadRoot: 'c-long'`); `a long chat draws only its newest 20 turns at first` (20 `[data-part="prompt"]` rows, the first containing `Question 11`, exactly one `.chat-earlier`, and it is the first child of `#messages`); `opening a long chat at an old turn draws back to it` (open `c-long` at turn `t3` → a prompt row containing `Question 3` exists and the first drawn prompt contains `Question 3`).
- `test/chat-scroll.test.ts` (real Chromium, reuse its harness and fakes): new `describe('a long chat draws older turns as the reader scrolls up (real Chromium)')` with a 60-turn done chat whose replies are several paragraphs long, and one test `scrolling to the top draws earlier turns without moving what the reader sees`: open it, wait for 20 prompt rows; scroll the stage up in steps until the first drawn prompt row is in view, record that row's `getBoundingClientRect().top`; wait until more than 20 prompt rows exist; that same row's `top` is within 2 px of the recorded value; the Jump pill (`#chat-jump`) is visible both before and after; scrolling to the very top eventually draws all 60 (`Question 1` present) and no `.chat-earlier` remains.

Commit: `perf(chat): big chats draw the newest turns first`

## Done means (every task)

Done means all of these hold, verified by you before you report:
1. The assignment's acceptance criteria are met, each checked against real behavior (run it), not by reading the code.
2. New or changed behavior has a test that fails without the change. The tests for every file you touched, and for code that depends on what you changed, pass. Run those while iterating and once more at the end. Do NOT run the full suite: the orchestrator runs it once at landing.
3. No regressions: existing callers, public interfaces, stored data and config keep working. Any intended break is named in your report with the reason.
4. The repo's own build, type check and linter pass for the files you touched with no new warnings. No debug output, commented-out code or hard-coded secrets are left behind.
5. Nothing on the remote is lost: fetch and rebase onto the latest base before you finish; never force-push or drop commits.
6. Docs that describe the changed behavior (README, docs/, help text) are updated in the same change.
Report the exact commands you ran and their summary lines as evidence for 2 and 4, and every intended break (or "none") for 3. The reviewer signs that evidence off, not you.
