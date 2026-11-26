# Handoff: Shikidan team bots

## Overview
Shikidan is a local web cockpit that runs AI coding agents from one chat. This feature adds **team mode**: sign-in by email, four roles (Admin, Biz, PO, Dev), and **bots** that people pick when they start a chat. There is no Default chat any more: every chat is with a bot. Dev and Admin can also open raw terminals (Claude Code, Codex). What a bot may do is set **per role** in a new Tools and access screen; each bot turns on tools within that.

Core story: Mai (Biz) signs in, New chat opens with her last bot (Biz grill bot) already picked and the message box focused, and she types. 0 clicks usually, 2 at most.

All decisions below were approved by the product owner in two review rounds (see `Review.dc.html` and the "Signed off" box in `Team Bots Overview.dc.html`).

## About the design files
The files in this bundle are **design references created in HTML**: prototypes showing intended look and behaviour, not production code to copy. Recreate them in Shikidan’s real codebase, which is plain HTML/CSS/TypeScript with **no UI library** and one stylesheet, `public/quiet.css`. Use its existing tokens, classes and view patterns (`server/views/shell.ts`, `client/*.ts`).

Each `*.dc.html` opens directly in a browser (it loads `support.js`). Screen files are wide canvases that show light and dark, 1440 and 390, side by side. Child files (`Roster`, `ChatMain`, `Composer`, `BotConfig`, `TestChat`, `Toolbar`) are the shared pieces the screens are built from; read them for exact markup and the `renderVals()` data.

## Fidelity
**High fidelity.** Colours, radii, shadows, type sizes and copy are final. Recreate pixel-accurately with quiet.css tokens. The only new colours are the six bot tones and the four role tints, which are mixed from existing tokens (see Design tokens).

Out of scope and unchanged: terminal view, Studio, Flow, Queue, Agents, the Marketplace screen itself. The admin toolbar area in the mocks is a screenshot of today’s toolbar.

## Screens

### 04 · Sign in (`04 Sign In.dc.html`)
Shown before the app only when team mode is on.
- Full-viewport `--paper` with the studio dot grid (`radial-gradient(circle, var(--studio-dots) 1.3px, transparent 1.9px)` at 22px). Centered column, gap 58px: wide logo (400px desktop, 280px phone), then a card max-width 400px, padding 44px 28px 26px, radius 16px, `--raised`.
- A 76px spirit (`mochi`, `sakura`) sits half above the card (top −46px). Decorative, `aria-hidden`.
- Title 22px/700, letter-spacing −0.4px: “Sign in to ” + accent “your team.” Subline 13px `--muted`: “Ask your admin if you don’t have an account yet.”
- Fields: label 12px `--muted`; input min-height 42px (48px phone), radius 10px, `--inset`, 14.5px (16px phone). Email (`type=email`, `autocomplete=email`, placeholder `you@kumo.co`) and Password with eye toggle (36px button inside right).
- Button: “Sign in”, min-height 42px (48px phone), radius 10px, `color-mix(in srgb, var(--accent) 10%, var(--paper))`, `--raised`, 14.5px/500 `--accent`.
- Footnotes 12px `--muted`: “You’ll stay signed in on this device for 7 days.” and “Forgot your password? Your admin can reset it.”
- No sign-up, no reset link.

### 01 · New chat and the bot picker (`01 Bot Picker.dc.html`, `Composer.dc.html`)
- Composer: 760px wide desktop, `--inset`, radius 16px, min-height 54px. First chip is the **bot chip**: spirit 20px + bot name + power icon + chevron, radius 12px, background `color-mix(in srgb, <bot tone> 24%, var(--paper))`, `--raised` (`--inset` when open). The AI/model/permission chips are gone.
- Picker: popover 340px, above the composer, radius 12px, `--float-shadow`, 1px `--float-edge`. Search field from 8 bots. Groups: Recent (3), My bots, Presets for <role>, General bots. Row: 24px spirit, name (13px `--text-strong`), second line 11px `--muted` (“Claude sonnet · from Biz preset”), power tag, check on current. Footer: “Manage bots”; Dev/Admin also “New terminal instead”.
- Power tag: 11px, radius 6px. Talk only (`#mk-chat`), Reads files (`#eye-icon`) on `--field`/`--text-soft`; **Full access** (`#terminal-icon`) on `--red-bg`/`--red-ink`. Only Full access is coloured.
- Detail card beside the list on hover/focus (290px): spirit 44px, name, “My bot · from Biz preset”, power rule in words, AI, projects, can ask, instructions excerpt.
- Recent bots under the New chat tagline: up to 4 pills (24px spirit + name), the current one `--inset` and tinted. Hidden when the person can start fewer than 2 bots.
- Phone: list opens full width above the composer, rows min-height 46px.

### 02 · Bots (`02 Bots.dc.html`)
- Reached from **Bots** at the top of the sidebar footer, every role.
- Header: “Bots” 24px/700, count, search (260px, `--inset`), “New bot” (`--raised`, accent).
- Admin only: role filter chips (All roles, Admin, Biz, PO, Dev with counts; active `--inset`).
- Sections as raised cards (radius 16px): My bots, Presets (for <role>), General bots; Admin also People’s bots. Rows grid `38px | 1.3fr | 190px | 1fr | 190px`: tinted spirit tile 38px (radius 11px, `color-mix(tone 28%, paper)`), name + AI line with provider icon, power tag + **tool letter tiles** (20px, radius 6px, tone-tinted, name on hover), role chips (role tints), actions (Use preset / Edit, Chat, ⋯).
- Make a bot from a preset (members): short dialog 620px (character, colour, name, instructions, model; tools locked to the preset).

### 02E · Bot configuration (`02E Bot Config.dc.html`, `BotConfig.dc.html`, `TestChat.dc.html`)
Full page from Edit on Bots. Same page for admins (presets, general bots) and people (their own bot, fewer sections).
- Header: back, tinted 52px spirit tile, name 20px/700, kind and role chips, “Used by 3 bots and 14 chats · Last saved by …”, unsaved count with accent dot, Discard, **Save** (solid `--accent`, text `--paper`).
- Body grid `1fr | 440px`, gap 28px. Left: section tabs (segmented on `--field`, dot = unsaved) and seven raised section cards, each with a 30px tone-tinted icon tile: Identity (character ×6, colour ×6, name, kind/made from, description ≤80), Instructions (≤4,000 + up to 4 starter prompts), AI and model (Claude/GLM/Codex; default model; models people may switch to), **Tools** (grouped: Files and commands, Research, Connectors, MCP servers; each a switch; projects as chips; disabled rows dimmed with reason “Off for Biz in Tools and access”; “Asks first” badge), Who can use it (role chips in role tints; Admin always), Can ask (general bots with switches), Limits (steppers). Member version: Identity, Instructions, AI and model, Tools, Can ask.
- Right: **Test chat** (raised card): header tinted with the bot tone, spirit, “Test as Biz” (member: “Testing as you”), restart. Turns show tool cards (tone-tinted, 1px tone border), a small stats card, and a “Needs your OK” Slack post (sakura) with Post / Edit / Skip; “Test chats never post”. Footer note: “Not saved to history. Uses real AI time; connectors run read-only.”
- Phone: Settings and Test chat become two tabs; Save pinned at the bottom.

### 03 · Inside a chat, direction B (`03 Chat v2.dc.html`, `Roster.dc.html`, `ChatMain.dc.html`)
Approved: **B · Bot roster**. The A frames on that page are for reference only.
- **Sidebar = roster** (264px desktop; first screen on phone). New chat (“bot or group”), then sections **Bots**, **Groups**, and for Dev/Admin **Terminals**. Row min-height 54px (60px phone): 40px tile tinted with the bot tone holding a 34px spirit whose state shows what it is doing (talking, thinking, asleep), name 13.5px (600 when selected/unread), time 11px, second line 12px: last line, or a badge (“Needs your OK” sakura, “General” field, lock + “No longer available” at 70% opacity). Selected row: tone 14% background + `--raised`. Group tiles stack three small spirits.
- **Chat header**: background `color-mix(tone 20%, paper)`, bottom border tone 38%. Single bot: 56px spirit tile, name 18px/700, live status, description and tool chips, “6 chats” history menu. Group: the cast of spirits, the answering one larger (56px) with a 2px accent ring, “Add bot”.
- **Turns**: avatar tile tinted with each bot’s tone. Tool cards (tone 15% bg, 1px tone 34% border, chevron to expand). Blocked: `--red-bg` card, “Blocked” pill, command in JetBrains Mono, reason, “What this bot can do”, “Nothing ran.” General-bot answer: nested card in that bot’s tone with “General bot”, the exact question, streamed answer, Stop. Needs your OK: sakura card with the exact payload and Post / Edit first / Don’t post. No longer available: composer replaced by a notice with New chat; spirit asleep.

### 05 · Admin (`05 Admin.dc.html`)
- Account menu (sidebar foot): Users, Tools and access, Marketplace, Settings, Sign out. Members: Dark theme switch, Sign out.
- Users: team-mode switch card on top; table `1.5fr | 180px email | 150px role | 70px chats | 130px last active | 84px actions`. Avatars and role menus use role tints. Role menu shows what each role allows and which of the person’s bots stop working. Reset password (shows once, signs out everywhere), Remove (confirm). Last admin can’t be demoted or removed.
- Sidebar: **Mine / Everyone** segmented above the roster. Everyone groups each person’s bots under them (role-tinted initials + role chip, count, live dot, chevron), 2–3 rows each and “Show N more”. Someone else’s chat is read-only.

### 06 · What Biz, PO and Dev see (`06 Member View.dc.html`)
Roster, Bots, All history, account row. Hidden: Waiting on you, Queue, Flow, Agents, Studio, usage meters, Connectors, Marketplace, Users, Settings, other people’s chats. Terminals for Dev only. Hidden URLs redirect to New chat with “That page is for admins.”

### 07 · Tools and access (`07 Tools and Access.dc.html`)
- Admin only. **Connectors** button in the sidebar footer (replaces Marketplace) opens the Connectors tab.
- By role: matrix, rows = tools (Read projects, Edit projects and run commands, Terminal, Web search, Slack read/post, Drive, ClickUp, GitHub, MCP servers), columns Admin (always) / Biz / PO / Dev. Cell states: **Allowed** (mint chip), **Asks first** (sakura chip), **Off** (muted). Read projects cells list projects. Cell menu names the bots affected.
- Connectors: cards (status, roles, bots using it, Sign in / Connect), plus “Browse marketplace”. MCP servers: table with command/URL, status, roles; Add with Test connection.

### 08 · iPhone Duo in Safari (`08 iPhone Duo.dc.html`)
Shikidan runs in Safari. Closed, Safari keeps its controls in a right-edge strip and gives the page **382 × 580–618**; open, its bar is on top and the page is **951 × 585–620** (landscape) or **669 × 867–902** (portrait). Rule: **below 900px page width use the phone layout; from 900px show roster and chat side by side, split at 50%** (lands on the fold). Preserve selection, draft and scroll across resize. Nothing is placed in Safari’s areas.

## Interactions & behaviour
The full per-control spec (what it does, empty, error, disabled) is in `Team Bots Overview.dc.html` → Interaction spec. Key rules:
- New chat opens with the last-used bot picked and focus in the message box.
- A chat is bound to one bot (or one group). The chip in an open chat is flat and doesn’t open.
- Bots a person can’t use are not listed. Power and tools are enforced by the server; blocked calls show the Blocked card.
- Tools: role allowance (Allowed / Asks first / Off) ∩ bot switch. Asks first renders a Needs your OK card and waits.
- Codex bots always edit and run, so Codex is unavailable to roles without that tool.
- Menus: Esc closes and returns focus to the trigger. Every control is keyboard reachable. Phone hit targets ≥ 44px.

## Bot characters (`spirit.js`, `Bot Characters.dc.html`)
`<shiki-spirit>` is a dependency-free custom element (one shared rAF loop, paused off-screen and under `prefers-reduced-motion`). Attributes: `kind` (mochi, kitsune, kumo, ofuda, hoshi, tama), `palette` (sakura, lilac, sky, mint, peach, paper), `size` (px), `state` (idle, listening, thinking, talking, happy, blocked, sleep), `track` (eyes follow pointer), `listen` (reacts to typing), `shy` (looks away while a password field is focused), `calm` (no idle antics, for lists), `still`. Each bot stores `look: { kind, palette }` (new field). It can be reused as-is.

## State and data
- Session: user `{ id, name, email, role }`, 7-day session, `teamMode` flag.
- Bot: `{ id, name, description, kind: preset|general|personal, ownerId, presetId, look, engine, model, allowedModels, instructions, starters[], tools{}, projects[], roles[], canAsk[], limits }`.
- Role policy: `policy[role][toolId] = allowed|ask|off`, plus readable projects per role.
- Per user: `lastBotId`, recent bots (max 4), roster order, Mine/Everyone, collapsed groups.
- Chat: `{ id, botId | groupBotIds[], ownerId, readOnlyReason? }`.

## Design tokens
All from `quiet.css` (copied verbatim in `quiet-tokens.css`). Light / dark:
- `--paper` #eaedf6 / #23262e · `--field` #e2e6f0 / #2c3039 · `--card` #f6f7fb / #2a2e37 · `--hi` #fff / #3b404c
- `--text-strong` #344155 / #e4e8f0 · `--text` #505e75 / #c8cfdb · `--text-soft` #606d82 / #b3bbca · `--muted` #626e82 / #98a1b3
- `--line` #dce2ee / #353a46 · `--q-line` #b9c2d3 / #4a5163 · `--accent` #8062bd / #a58be2
- `--purple-bg` #e6def7 / #3a3152 · `--purple-ink` #6b4fb0 / #c8b6f3 · `--green-bg` #dcece1 / #243a2d · `--green-ink` #3f7352 / #9dcaa8 · `--red-bg` #f5dde3 / #45262f · `--red-ink` #a13f58 / #eea0b2 · `--danger` #b0556a / #e27a91
- Shadows: `--raised` 5px 5px 10px #b4c1d699, −5px −5px 10px #ffffffd9 (dark #0000008c / #ffffff0d) · `--inset` same, inset · `--float-shadow` 6px 8px 22px #b4c1d677, −3px −3px 12px #ffffff99 · `--dialog-shadow` 12px 12px 35px #737ea333, −6px −6px 20px #ffffff66
- Radii: 6 / 8 / 10 (buttons) / 12 / 16 (cards, composer).
- From shikidan.com: `--sakura-1` #f2b9cc, `--sakura-2` #e48fad, `--sakura-3` #a8649f.
- **New, mixed from the above**: bot tones `--tone-sakura` #e48fad, `--tone-lilac` #a58be2, `--tone-sky` #91b0dc, `--tone-mint` #9dcaa8, `--tone-peach` #d4a091, `--tone-paper` #aeb8ca. Role tints `color-mix(in srgb, <tone> N%, var(--paper))`: Admin lilac 34%, Biz sakura 34%, PO sky 40%, Dev mint 42%. Tints in UI use 14–40% of a tone over `--paper`.
- Type: Helvetica Neue stack; JetBrains Mono for commands and paths. Sizes used: 11, 11.5, 12, 12.5, 13, 13.5, 14, 15.5 (transcript), 18–24/700 (titles).

## Assets
- `assets/logo-wide.png`, `logo-stacked-{light,dark}.png`, `s.png`, `app-icon.png`: cropped from the real app and shikidan.com; use the originals from the codebase.
- `assets/p-{claude,codex,glm,grok}.png`, `{claude,glm,codex}-{light,dark}.png`: provider marks from the site/app.
- `assets/toolbar-{light,dark}.png`: screenshot of today’s admin toolbar (placeholder, unchanged area).
- `assets/now/*`: real captures used for NOW vs NEW.
- Connector and MCP icons are letter tiles; swap for real brand marks.
- Icons: inline SVG sprite in `icons.js` (20×20, stroke 1.4, round caps), matching quiet.css icons.

## Files
- `Team Bots Overview.dc.html`: rationale for each decision, scale notes, full interaction spec. Start here.
- `Review.dc.html`: the 8-step review with the owner’s picks.
- Screens: `01 Bot Picker`, `02 Bots`, `02E Bot Config`, `03 Chat v2`, `04 Sign In`, `05 Admin`, `06 Member View`, `07 Tools and Access`, `08 iPhone Duo`, `Bot Characters`.
- Shared pieces: `Roster`, `ChatMain`, `Composer`, `BotConfig`, `TestChat`, `Toolbar` (`Sidebar` is the pre-round-2 chat-list sidebar, kept only for the A reference frames).
- Runtime for the references: `support.js`, `quiet-tokens.css`, `icons.js`, `spirit.js`.
