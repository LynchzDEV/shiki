# Chat split screen

Owner picked variant A on 2026-11-30 (mockup and record: `visualizer/chat-split/DECISION.md`). Chats join the terminal split: same dockview, same right and bottom drop zones, the same thin pane strip with a bot face instead of an engine logo.

## How it is built

- A chat pane is an iframe of the app in pane mode, `/?chat=<id>&pane=1`. The server marks `<body data-pane>`; CSS hides the sidebar, toolbar and sidebar toggles. Each pane keeps its own chat state, so `client/chat.ts` stays a single-chat screen.
- Pane ids: terminals keep their ids, chats are `chat:<chatId>`. All chat panes are iframes, including the first one; the host page only arranges panes.
- Chat panels use dockview's `renderer: 'always'`. Dockview moves group elements when the grid changes, and moving an iframe in the DOM reloads it (a typed draft would be lost). With `always` the content sits in dockview's overlay and is only repositioned.
- Dockview places overlays from a measured rect once per size change. The 240 ms pane morph made it measure mid-animation and leave chat panes misplaced, so the morph is off while a chat pane is in the split (`#live-stage:has(.chat-pane) .dv-view`).
- The chat drives its own strip: `chat.ts` sends `quiet:chat-head` (title, caption, face) and, inside a pane, posts the same to the parent. The sidebar sends its own header with the drag so the strip is right before the frame loads.

## Connection budget

Browsers allow about six HTTP/1.1 connections per host. An earlier bug froze every fetch with eight live streams.

- Host page: `/api/attention/stream` and `/api/queue/stream`, 2.
- Each chat pane opens only its chat's live stream, and only while a reply runs. A pane never opens the attention or queue stream, and skips the usage, activity and viewer polls, the backdrop, the plugin list and terminal sessions.
- At most 3 chat panes, so the worst case is 2 + 3 = 5. Measured in Chromium with three replies running at once: 5 open EventSources, and a host `fetch('/api/history')` answered in 38 ms. Terminals use WebSockets and do not count toward the cap.

## Decisions this brief left open

- **Drag sources.** A bot row drags its latest chat (the `?chat=` its row opens). A bot row with no chat yet and a group row with no chat yet are not draggable into the split; dropping them does nothing and the sidebar reorder runs as before. Group rows now sit in their own Sortable box (`sb-groups`, `sort: false`) so they get the same drag ghost; their order is unchanged.
- **Dropping on an open chat.** The native chat is closed (`quiet:new-chat`) and replaced by its own iframe pane, so it does not keep a stream behind the split and a reload does not open it natively again.
- **URL.** A split with a chat in it uses `#split` and drops `?chat`, `?group` and `?terminal`. A reload restores the split only from `#split`; a terminal-only split keeps today's `#terminal` behaviour and is not saved.
- **Restore.** `skd.split` holds dockview's `toJSON()`; panel params carry only the strip header. On load the host checks chat ids against one `/api/history` read and terminal ids against live sessions, loads the layout, then closes the panes that are gone. If the history read fails, every chat is kept. Fewer than two panes left falls back to the normal view of the one left.
- **Leaving the split.** Opening another chat, screen or Studio hides the split like the terminal view does today; its frames stay loaded so drafts survive. Clicking a sidebar row whose chat is in the split shows the split again with that pane active instead of opening it natively. A terminal row click replaces the active pane, as it already did for terminals.
- **Closing.** Down to one chat pane: the split is cleared and that chat opens in the normal view. Down to one terminal: today's terminal view.
- **Phones.** The drop zones never answer on the phone breakpoint (`PHONE_QUERY`). An existing split shows chips above the panes; a chip activates its pane and dockview maximises it. Leaving phone width restores the split.
- **Enter in a pane.** A half-width pane is under 900 px, which the app reads as a touch layout where Enter makes a new line. In pane mode the touch check reads the parent window, so Enter still sends on a desktop.
- **Terminal key row.** On phones the terminal key row hides while a chat pane is active.
- **Event name.** `quiet:terminal-drag` became `quiet:pane-drag` with an optional `header`; only the sidebar and the terminal view used it.

## Not done

- A chat deleted while its pane is open shows the welcome screen inside that pane until it is closed; it is dropped from the layout on the next reload.

## 2026-12-03 follow-up

On desktop, drag chats from the main page’s history menu or use **Open beside** there and inside chat panes. Clicking a history row inside a pane also opens it beside. The host accepts `skd:pane-open` only from a known chat pane at the same origin. Pane headers and phone chips use the individual chat titles.
