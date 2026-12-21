# Shikidan on phones and the iPhone Duo: redesign spec

Design only. Open `index.html` for every page at every size, with today's app beside it. `shots/overview.png` is one tall image of all the after mockups.

The look comes from the Variant C prototype the owner liked (`visualizer/shiki-mobile/proto/`), and the colours, radii and shadows come from `public/quiet.css`. The main change is smaller text, plus a fix for every page that looks broken today.

## Sizes

Safari gives Shikidan these page sizes:

| Device | Page size | Layout |
|---|---|---|
| Duo folded | 382 × 580–618 | Phone |
| iPhone | 390 × 844 | Phone |
| Duo open, portrait | 669 × 867–902 | Phone, with cards two to a row from 600px |
| Duo open, landscape | 951 × 585–620 | Sessions list on the left, the page on the right |

The breakpoint stays where the app has it: **below 900px is the phone layout.**

- **669 portrait.** The Nov 26 D4 frame draws two columns here, but its own rule says phone layout below 900px. Two columns would leave the chat 390px wide, so 669 keeps the phone layout and the Sessions list slides in at 340px.
- **951 landscape: option A, picked by the owner on 2026-12-21.** A 320px Sessions list stays open and the page gets 631px, running across the fold. Option B (50/50 on the fold, from Nov 26) was rejected. Today `public/quiet.css` pins a 264px sidebar in the 900–1100px touch-landscape block; the build widens it to 320px.

## Type scale (touch layouts)

| Use | Size |
|---|---|
| Body and chat text | 14px, line height 1.45–1.55 |
| Secondary lines (row subtitles, notes) | 12.5px |
| Meta (times, counts, tags) | 11.5px (tags 11px) |
| Page and sheet titles | 16px / 600 |
| Top bar title | 15px / 600 |
| **Every input, textarea and select** | **16px, always.** Below 16px, iPhone zooms the page when the field is tapped. |
| Code and terminal | 11.5–12px mono |

Today's phone sizes are larger: conversation 15–16px, top bar name 16px, page titles 20–25px.

## Spacing and targets

- Every tap target is at least 44 × 44px. A 36px button gets an invisible 4px margin above and below.
- Rows are 48px (list rows 50px, rows with a subtitle 56px). Cards have 12px padding, 16px radius and `--raised`. Sheet rows are 48px.
- Page side padding is 14px (20px on wide panes). Section headings are 11px uppercase `--muted`.

## Top bar

- One row, 48px high, never wraps.
- Left to right: Sessions (44px, with the waiting count), or Back, then the bot face (28px), the title (15px, ellipsized) with a status line (11.5px), then the AI chip, then ⋯.
- The AI picker becomes a 28px chip that opens a sheet. History, chat count, Pages, context, Rename, Export and Delete move into the ⋯ sheet.
- On Duo open the Sessions button is hidden, because the list is always there.
- A one-bot chat tints the bar with the bot's colour, as the Nov 26 design does.

## Composer

- One line at rest (44px textarea in a 48px box) that grows to 140px with text. Send sits inside on the right as a 34px button with a 44px tap area.
- Paperclip on the left. On New chat, the bot chip sits after the paperclip and opens the bot sheet. Inside a chat the bot is in the top bar, so the chip is gone.
- Attachments show as a tray row inside the composer.
- The session strip (passed/failed squares and context) is one 30px line above the composer.

## Sessions list

- Phones: a drawer of min(86%, 340px) over a scrim. Duo open: a fixed 320px column.
- Order:
  - Six tiles: Waiting on you, Queue, Flow, Agents, Studio, History.
  - New chat and New terminal.
  - Bots, Groups, Terminals and Plugins, as 50px rows.
  - A footer with the account (tap opens the account sheet), Bots, Connectors, Marketplace and Settings.

## Sheets, menus and feedback

- Every popover, hover menu and right-click menu becomes a bottom sheet: 18px top radius, a grab handle, a 16px title and a 44px close button.
- Forms are full-screen sheets with Cancel and the main button pinned at the bottom.
- Toasts float 16px above the bottom, or above the composer or pinned buttons when there are any. When the action can be undone, the toast has one 44px Undo.
- Risky buttons (Rotate, Delete chat, Remove, Uninstall) turn red on the first tap and run on the second.
- Desktop-only surfaces show a "Needs a bigger screen" card that names the surface and keeps the useful action (for example Run this workflow). They never just disappear.
  - Desktop-only: Studio editor and its panels, Git tree, Save as workflow, split panes (phones get chips instead), and the animated background.

## Per-page rules

- **Home / New chat:**
  - Opens on New chat with the last bot picked. Today the folded Duo opens on the full sidebar.
  - The logo is at most 240px. Recent bots are 40px pills, starters are 44px rows.
- **Bot picker:** a sheet with search, Recent, Presets, General bots, then Manage bots and New terminal instead.
- **Chat:**
  - Tool rows are 36px.
  - Approval, question and page cards stack in one column, with 44px answer buttons.
  - Queued messages are a dashed row with a cancel button.
- **Group chat:** the cast of three small faces sits in the top bar; the status line says who is answering.
- **Waiting on you:** cards with their answers as full-width buttons. The alert wording says "Phone alerts", not "Mac".
- **Queue:**
  - One-column cards, two from 600px.
  - Each card's ⋯ sheet holds Move up, Move down, Open run, Mark as done and Remove.
  - At once and Check replies go in ⋯; Add item is the +.
- **Pick a design:** one mockup at a time with swipe, then the pick list, a note and a pinned Pick button.
- **Flow:** steps run top to bottom. Approve sits in a banner. Stop flow and Step output are pinned at the bottom.
- **Agents:** a full page of agent rows; the open agent shows its log and a reply box.
- **Terminal:**
  - The bar has its own row (name, AI, folder, Live, Find, ⋯).
  - The key row starts with Attach, which opens the file picker and uploads like a desktop drop.
  - The Claude account select moves to ⋯.
- **Split panes:** chips under the top bar on phones and on Duo open (its 631px pane is too narrow to split). Real split panes start above 1100px, past the touch-landscape block.
- **Studio:** Workflows, Manage AIs, Runs and Rules tabs. Run stays; Edit and New workflow show "Needs a bigger screen". Roles can be swapped from the phone.
- **Bots:** two-line rows (name and AI, then power and role tags) with ⋯.
- **Bot settings:**
  - Settings and Test chat are tabs, even on Duo open, because 631px can't hold both.
  - Section names scroll in one row. Save is pinned at the bottom.
- **Tools and access:**
  - By role shows one role at a time (segmented Admin / Biz / PO / Dev), with each tool as a row and a state chip that opens a sheet.
  - Connectors are cards; MCP servers are rows plus an Add sheet.
- **My connections, Settings, Users, Change password, Account:** full pages or sheets built from the same rows. Users rows show the role as a tag, with actions in ⋯.
- **Pages:** a full page list with a This chat / All chats switch. The viewer is full screen with Preview and Code tabs.
- **Plugin window / computer:** docks under the top bar at 40% height, with collapse, full screen and close. Collapsed, it is a 44px strip. One docked window at a time.
- **Plugin screens:** fill the pane and are told they are on a phone. The ClickUp board shows one status column, with tabs to switch.
- **Marketplace:** a list first, then a full detail page per plugin.
- **Sign in, Choose a password:** a single centred card, also on Duo open.
- **Usage limit:** the stopped reply ends with Continue on <next AI> and Pick another AI as 44px buttons.
- **A bot asks another bot:** a nested card in the asked bot's colour, with the question, the streamed answer and Stop.
- **Queue add and ship:** full-screen sheets; the ship sheet shows the preflight log in a scrolling box with Confirm pinned.
- **Start chat from a plugin, Projects, Update Shikidan:** full-screen or bottom sheets built from the same fields and rows.

## Files each change touches

All paths exist in this repo today.

| Page or rule | Files |
|---|---|
| Type scale, spacing, sheets, toasts, breakpoints | `public/quiet.css` (the `max-width: 899px` blocks) |
| Shell markup, top bar, Sessions button, toolbar | `server/views/shell.ts`, `client/shell.ts` |
| Sessions list / drawer | `client/sidebar.ts`, `client/sidebar-queue.ts`, `client/roster.ts`, `client/terminal-landscape.ts` |
| Chat top bar, ⋯ sheet, AI chip | `client/chat.ts`, `client/chat-view.ts`, `client/chat-ai-pick.ts`, `client/screen-actions.ts`, `client/bot-chats.ts` |
| Composer, attachments, session strip | `client/shell-composer.ts`, `client/composer-grow.ts`, `client/attachments.ts`, `client/outcome-strip.ts`, `client/viewport-fit.ts` |
| New chat, bot picker | `client/bot-picker.ts` |
| Approval, question, page cards | `client/approval-card.ts`, `client/ask-card.ts`, `client/ask-block.ts`, `client/tool-cards.ts` |
| Group chat | `client/group-chat.ts`, `client/group-cast.ts` |
| Waiting on you | `client/attention.ts`, `client/attention-core.ts` |
| Queue, card menu, pick a design | `client/queue-view.ts`, `client/queue-tree.ts`, `client/queue.ts`, `client/queue-review.ts`, `client/queue-review-preview.ts`, `client/queue-review-decide.ts` |
| Flow | `client/flow-drawer.ts`, `client/flow-graph.ts` |
| Agents | `client/shell-activity.ts`, `client/flow-agents.ts` |
| Terminal, Attach, split chips | `client/terminals.ts`, `client/terminal-panes.ts`, `client/terminal-touch.ts`, `client/terminal-files.ts`, `client/chat-split.ts` |
| Studio (and the bigger-screen card) | `client/studio.tsx`, `client/studio-settings.tsx` |
| Bots, bot settings, new bot, groups | `client/bots-screen.ts`, `client/bot-config.ts`, `client/bot-fields.ts`, `client/test-chat.ts`, `client/look-maker.ts`, `client/group-chat.ts` |
| Tools and access, connectors, MCP | `client/tools-access.ts`, `client/connect-dialog.ts`, `client/mcp-dialog.ts` |
| My connections | `client/my-connections.ts` |
| Settings, toasts, confirm buttons | `client/access.ts`, `client/confirm-button.ts`, `client/undo-toast.ts` |
| Users | `client/users-screen.ts`, `server/views/users.ts` |
| Sign in, change password, account menu | `server/views/sign-in.ts`, `client/sign-in.ts`, `client/change-password.ts`, `client/account-menu.ts` |
| Pages | `client/pages-panel.ts`, `client/page-viewer.ts` |
| Usage limit, bot asks | `client/chat-continue.ts`, `client/bot-asks.ts` |
| Queue add, ship | `client/queue-dialog.ts`, `client/queue-land.ts` |
| Start chat from a plugin, projects, update | `client/plugins/launch-dialog.ts`, `client/projects-dialog.ts`, `client/update-dialog.ts` |
| Choose a password page | `server/views/reset-password.ts`, `client/reset-password.ts` |
| History | `client/shell.ts`, `client/screen-actions.ts` |
| Plugin window, plugin screen, marketplace | `client/plugins/plugin-window.ts`, `client/plugins/plugin-window-dock.ts`, `client/plugins/plugin-screen.ts`, `client/plugins/marketplace.ts` |
| Background off on phones | `client/backdrop.ts` |

## How the mockups were made

- **Before shots:** a throwaway fake-engine server on port 7795, scripted with Chromium (`isMobile`, `hasTouch`, scale 3) at the four sizes. These pages could not be reached there, so they are drawn from code and marked "no before" in the gallery: Pick a design, Split chats, Studio editor, New group, MCP servers, Pages, Page viewer, Change password, Plugin window, Plugin screen, Marketplace detail, Usage limit, A bot asks another bot, Queue add, Queue ship, Start chat from a plugin, Projects, Update Shikidan and Choose a password.
- **Nearest befores:** some pages show a state the fake server can't produce, so their before is the closest screen today, and the gallery says so. These are the chat cards, AI picker, composer draft, queue menu, toasts, confirm, terminal find and chat menu pages. Users is drawn with team mode on; its before has it off.
- **After shots:** `index.html?shot=<page>&dev=<382|669|951|951b|390>` renders one frame. Render any frame on demand with that URL; `overview.jpg` is the one-page overview.
- **Self-check:** `checkAll()` in the gallery's console lists, per frame:
  - top bars over 48px or wrapped,
  - fields under 16px,
  - tap targets under 44px,
  - text outside its frame or box,
  - buttons inside buttons.

  It reports none for all 221 frames.
- **`shots/overview.png`:** a layout index of all 55 pages at 34% size (1270 × 20549, captured in tiles and joined). It shows layout and density; open the per-frame shots to read text.
