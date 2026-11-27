# Team bots phase 1: the owner's decide-later picks

On 2026-11-26 the product owner chose between drawn options for the parts of the team-bots design that were left open. The picks override the mockups in `docs/design/team-bots/` where they differ. Everything else stays 1:1 with the design.

| # | Pick | What it means in the app |
|---|---|---|
| D1 | open | The owner asked whether picking a bot already picks the project. It does for every bot except the built-in Shikidan bot, which has no project. The message box keeps option A (the design: the bot chip only) until the owner picks again. |
| D2 | B: keep the name and look | Deleting a bot keeps a small record of its name and look in `bots-removed.json`. Its old chats show the real name, asleep, with a lock and "No longer available". "Removed bot" is left only for bots deleted before this change. |
| D3 | B: hide Groups | The Groups section stays hidden until group chats exist. Phase 1 has none. |
| D4 | C: 264px from 900px | From 900px wide the bot list is always 264px, including an iPhone Duo held sideways. This replaces the half-and-half split. |
| D5 | B, plus drag and drop | You can pin a bot to the top of the bot list and rearrange the pinned bots by dragging them. A row menu does the same from the keyboard and on touch. Unpinned bots stay sorted by their latest chat. |
| D6 | A: keep | Plugin and build-queue rows and the Terminals "Clear all" button stay. The old per-chat agent count and "landed" markers stay gone. No chats are deleted. |
| O1 | (in chat, same day) | The sidebar footer reads Bots, Connectors, Marketplace, then the account. All history moves to the search button. |
| D7 | Terminals pin and reorder like bots (owner, 2026-11-27) | Every row in the Terminals section (live and ended terminals, and Claude sessions) gets the same pin glyph, row menu and drag and drop as bot rows. |

Rejected: D2 A ("Removed bot" for every deleted bot), D2 C (hide those chats), D3 A (a bare header), D3 C (one line of new copy), D4 A (half and half from 900 to 1199px), D4 B (half and half at every width), D5 A (no pinning), D5 C (pinning inside a bot's chat list), D6 B (remove plugin rows and Clear all), D6 C (bring the markers back).

## How the build applies D2 and D5

- The pinned bot ids live in `roster.json`, in order. Read them with `GET /api/roster`, set them with `PUT /api/roster`, or use `shiki bots pin`, `unpin` and `order`.
- A pinned bot with no chats still shows. Its second line is its description, and clicking it starts a new chat with that bot.
- When you delete a bot, its id stays pinned only while it still has chats.
- "Pin to top" in the row menu puts the bot first. `shiki bots pin` adds it after the bots already pinned.
- Drag rules:
  - Dropping a row at or above the last pinned row pins it at that spot.
  - Dragging a pinned row past the first unpinned row unpins it.
  - The gap just below the pinned rows keeps a row in the group it came from.
  - With nothing pinned, dropping a row at the very top pins it and starts the pinned group. Dropping it lower does nothing.
- While you drag, the row's place in the list stays open at full height with a 2px accent line along its top, and the row you carry hangs just below the pointer so it never covers the line. Keeping the full height means the rows below do not jump up under the pointer when a drag starts. No drawing exists for this; it uses the design's accent, paper and raised shadow.
- On touch, hold a row to pick it up. Moving after the hold drags it. Letting go without moving opens the row menu.

## How the build applies D7

- The pinned terminal keys live in `roster.json` beside the pinned bots, as `terminals`, in order. `GET /api/roster` returns both lists, and `PUT /api/roster` takes either list or both. Use `shiki terminal pin`, `unpin` and `order` from the CLI.
- A pin follows the Claude session when the row has one (`session:<id>`), so it survives the session being reopened in a terminal and that terminal ending. A row without a session is pinned by its terminal id (`terminal:<id>`).
- A pinned row stays in the list after it leaves the last two days, for as long as its history item exists. "Clear all" skips pinned rows, and removing a pinned row also unpins it once the terminal has ended.
- A pin is never dropped just because its row is missing. History only lists the last 30 days and 60 sessions, and a failed scan reads as empty, so a save keeps those keys in place, next to the pinned row they sat before. A pin only goes when someone unpins it, removes its row, or sets the list with `shiki terminal order`. `shiki terminal unpin` also takes a raw key, so a pin whose row is gone can still be cleared. (Coordinator ruling, 2026-11-27, replacing the brief's "the key stays until the next save drops it".)
- The drag rules are the same as for bots, and rows never move between the Bots and Terminals sections.
- Dragging a live terminal onto the terminal screen still opens it beside or below the current one. The sidebar passes the pointer to the terminal screen during the drag, so the screen shows its usual drop zones. Letting go there splits the screen and leaves the sidebar order as it was. Ended terminals and Claude sessions only pin and reorder.
- On a terminal row, the ⋯ menu button sits just left of the Remove button. The ⋯ button hides while Remove asks for confirmation and while you rename a row.
