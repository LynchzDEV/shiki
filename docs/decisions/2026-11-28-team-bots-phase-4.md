# Team bots phase 4: group chats, connectors and MCP servers, and the defaults taken

Phase 4 adds group chats (4a) and connectors and MCP servers (4b). The plan, `.superpowers/2026-11-28-team-bots-phase-4.md`, asked the owner seven questions and was built on its recommended answers. This record lists those answers, the rulings the owner made while 4a was built, the 4a decisions G1 to G22 in one line each, and where the group screens differ from the frames in `docs/design/team-bots/`.

## The owner questions, answered with the defaults

| # | Question | Default taken |
|---|---|---|
| 1 | Screens the handoff does not draw | Built as the plan describes: the group picker (check boxes, a People group in team mode, Start group), the sender's first name above others' messages, the skipped-bot line, the cast titles, and `Group chats can’t take images yet.` The 4b screens (Connect and MCP dialogs, answered pink cards, the undrawn connector lines) follow the same answer. iPhone Duo D2 and D4 are not built; group chats use the 1440 and 390 layouts. |
| 2 | Connector writes always ask (4b) | Yes, for every role, Admin included. `Allowed` frees reads only. |
| 3 | Whose name connectors act under (4b) | Slack posts as the Shikidan app, GitHub uses a fine-grained token, Drive reaches shared drives only. |
| 4 | No @mention in a group | The bot that answered last goes on; a new chat's first message goes to the lead. |
| 5 | People in groups | A group has one role, its creator's. Only people of that role, and admins, join, and every turn runs as that role. Messages from different people are answered one at a time, oldest first. |
| 6 | What bots can't do in groups and on Codex | Group turns can't start agents and can't be edited, regenerated or branched. Codex bots get no connectors or MCP servers. |
| 7 | MCP secrets (4b) | Set from the CLI only; the add dialog stays as drawn; servers that need an OAuth sign-in are refused. |

## Rulings while 4a was built (2026-11-29)

- **No attachments in group chats** this phase. The composer hides the paperclip in a group chat, and pasting or dropping a file says `Group chats can’t take images yet.` The phone ChatMain group frame draws the paperclip; it is not built.
- **A deleted group** keeps its record (`deletedAt`) instead of moving to a removed list. Its chats open read-only: no composer, one muted line, `This group was deleted.` It leaves the Groups section; admins list deleted groups with `shiki groups --deleted` (`GET /api/groups?deleted=1`). Every write to it answers 409. Deleting a group stops its running turns and clears its queue. This replaces G12's composer line.
- **Errors show the server's own words**: 409 for a deleted group, 403, 404, and the 4000-character limit, which refuses a longer message instead of cutting it.
- **Stop** in a group chat is the same Stop control as in a one-bot chat, and it ends the whole round.
- **Admins edit or delete any group.** The owner edits only while they still hold the group's role. Admins therefore see the Add bot tile too.
- **Taking a person out** of a group, or changing their role away from it, drops their queued messages there and stops the turns they asked.

## G1 to G22

| # | Headline |
|---|---|
| G1 | A group is a JSON record: name, 2 to 8 bots in cast order, a lead, people, a fixed role and an owner. |
| G2 | Validation refuses with fixed words, such as `Pick two or more bots.` and `A group holds up to 8 bots.` Personal bots can't join. |
| G3 | The default name joins the bot names: `A and B`, `A, B and C`, `A, B and <n> more`. |
| G4 | Job records gain `group`, `speaker`, `said`, `queueBots`, `groupAsk` and `skipped`. A group start doesn't move a bot up the bot list. |
| G5 | `@name` and `@everyone` pick who answers; with no mention the last speaker goes on, then the lead. Unavailable bots are skipped. |
| G6 | Each speaker gets a packet of the messages since it last spoke, fenced so other bots' answers read as information, not instructions. |
| G7 | A speaker turn resumes its own session, runs as the group's role, and has no API token. |
| G8 | Group turns get group rules: answer only what is asked, and no agents or workflows. |
| G9 | Replaced 2026-11-30, see below: bots named together answer at once. Was: one bot answers at a time; a restart finishes a cut round; Stop clears the round first. |
| G10 | Replies are always queued. Edit, regenerate, branch and images are refused with 409. |
| G11 | `POST /api/groups/:id/chats` starts a chat in one write. |
| G12 | Who reads, writes, stops and deletes, always checked against the person's current role. |
| G13 | The member allowlist gains the six group routes. |
| G14 | History items carry the group, who is answering, and the last message. |
| G15 | The roster Groups section, with three stacked spirits per row. |
| G16 | The group chat header: name, sub-line, cast, Add bot and the chats button. |
| G17 | Turns carry their speaker's face and name, others' messages their sender's name; skipped bots get a muted line. |
| G18 | `shiki groups` with `show`, `add`, `edit`, `remove --yes`, `chat` and `say`. |
| G19 | Group bots may still ask other bots; Codex speakers can't. |
| G20 | Every role a group thread uses is the group's role. |
| G21 | The person a turn answers is its asker; permission cards go to them. |
| G22 | HTML previews in group turns are strict: no scripts and no network. Amended 2026-11-30: they open on the page, not on Code, in chat and in the full-screen viewer. |

## Where the group screens differ from the frames (owner rulings, 2026-11-29)

- **Everyone view.** Accepted: groups show under each person as `Group · <time>`, as the Roster Everyone frame draws them. The frame wins over G15's separate section.
- **Undrawn additions.** Accepted: the phone group header's More button; the read-only chat for an admin outside a group, with `<group name>` over `Only people in this group can write here.`; the admins' session strip and context and cost line in a group chat, as in a one-bot chat (members don't see them); phase 3's member toolbar above the group header on desktop (the 06 frames draw it, 03 Chat v2 B1 doesn't).
- **The group picker and admin Add bot.** Accepted: the People group appears once two bots are checked; Add bot opens the picker at the composer, where the picker always opens; admins see Add bot because they may edit any group.
- **A deleted group's header.** Accepted: it reads `Removed group`, with `This group was deleted.` under the chat. Its sub-line keeps the record's bots, asleep, and its people, like a live group (`Group · 2 bots · you and Lena`; the count is the record's, since a group has two or more bots), and a write in it answers `This group was deleted.`. Its chat has no Rename and no Delete chat; Export as Markdown stays.
- **Who sees which group action (review 4a-ui).** Only the asker sees Deny and Allow once on a permission card; everyone else sees it read-only with `Waiting for <first name>`. Delete chat, in the chats menu and the phone More menu, shows to admins and to the owner while holding the role (`canDeleteGroupChat`); Rename shows to people who write in the group. The X on a queued message shows only on your own; others' queued messages carry their first name. Group chats have no Retry: a failed turn shows its error, and the asker can send again. Adding a bot checks only the bots being added; bots already in the group stay, asleep or removed.
- **The lead (review 4a-ui N1).** A lead must be an awake bot the group's role can use: a PUT that names an asleep, removed or not-allowed bot as lead is 400. A kept lead that falls asleep doesn't block other edits. Dropping the lead makes the next awake bot in cast order lead, or else the first awake bot the same edit adds (final review Note A; only when no bot in the new cast is awake is the stored lead an asleep one), and while the lead is asleep a message with no mention goes to the next awake bot in cast order (wrapping). With none awake, a first message that names no bot is 409 `No bot in this group can answer right now.`
- **An asleep last speaker (final review F1).** In an existing chat a message with no mention goes to the last speaker while it is awake and the group's role can use it; otherwise to the lead, or the next awake bot in cast order after the lead. With none awake the reply is still 409.
- **A link to a group that isn't there.** Undrawn: the chat goes back to a new chat with the toast `That group isn’t available.`
- **Roster tile order.** Changed: the third spirit, which carries the state, is the bot answering or the bot that answered last (`spoke` in the history item); the first two are the next bots in cast order. A group with no chat yet stacks in cast order.

## C1 to C31

| # | Headline |
|---|---|
| C1 | One catalog, `server/connectors/catalog.ts`, describes each connector: its role rows, actions and copy. |
| C2 | Each role's policy gains `apps` rows; a missing row reads as `off`. |
| C3 | Bots switch connectors and MCP servers on with `apps`, one switch per connector. Personal bots take the preset's apps minus their `appsOff`. |
| C4 | What a bot may do with an app comes from its switch, the role's row and whether the connector works, for reads and writes apart. |
| C5 | Each connector offers a fixed list of actions, each a read or a write with its own input schema. |
| C6 | Tokens live in `connector-tokens.json` at mode 0600, written atomically. Bots never see them. |
| C7 | Slack connects with a pasted bot token and posts as the Shikidan app. |
| C8 | GitHub connects with a pasted fine-grained token. |
| C9 | Google Drive signs in with OAuth (PKCE, loopback redirect) from the computer running Shikidan, and reaches shared drives only. |
| C10 | ClickUp uses the clickup-board plugin's own token. |
| C11 | A refused token marks the connector signed out until an admin signs in again. |
| C12 | Picking roles on connect sets their read rows to allowed and their write rows to ask. |
| C13 | MCP servers live in `mcp-servers.json` at mode 0600, with their secrets beside them. |
| C14 | "Command or URL" becomes a stdio command or an HTTP or SSE address. |
| C15 | MCP servers run inside Shikidan with a minimal environment and no redirects, and stop after 10 idle minutes. |
| C16 | MCP tool names are made safe and kept within the API's 64-character limit. |
| C17 | A turn's grant lists the app tools it may use, each allowed, asked or sent for approval. |
| C18 | Every connector and MCP result reaches the bot fenced as external text. |
| C19 | The tool guard decides app tools by exact name, and guarded turns use a strict MCP config. |
| C20 | The chat bridge reaches connectors through Shikidan's `shiki_apps` server with a token for that turn only. |
| C21 | Codex bots get no connectors or MCP servers. |
| C22 | Write requests wait in memory for a person, and expire after 10 minutes with nothing sent. |
| C23 | A request is answered once, by its approver only; pending requests put the chat in the viewer's waiting set. |
| C24 | Members may list connectors (a narrow view with their own role's access) and answer their own requests. |
| C25 | Tools and access shows live connector and MCP rows, connector cards, the MCP table and their dialogs. |
| C26 | Bot config's Tools card lists the connector and MCP switches, with copy for admins and for members. |
| C27 | The pink approve card in ChatMain and TestChat. |
| C28 | Connect, disconnect, role picks, the Drive list and MCP changes are audited by name, never by value. |
| C29 | `shiki connectors`, `shiki mcp`, the app rows in `shiki access`, and `shiki apps approve` and `skip`. |
| C30 | Not built in 4b: MCP servers that need an OAuth sign-in, per-person sign-in, Slack and ClickUp search, and My Drive. |
| C31 | A turn that held apps gets strict HTML previews, and so does its chat from then on. Amended 2026-11-30: strict previews open on the page; they still run no scripts and load nothing from the network. |

## Rulings while the 4b screens were built (2026-11-29)

- **Connector tiles** in Tools and access and its dialogs use the link icon. MCP rows, bot config rows and the approve card keep the mono letter.
- **The approve card shows every published field**, and Edit first edits every field the request lets a person change. A field with hidden characters shows them as `\u{XXXX}` with the muted line `This has hidden characters.`
- **Card states.** While sending, the buttons are off and the card reads `Posting…`. Then it reads `Posted.`, the server's own message when sending failed, or `It may have been posted. Check before posting again.` when the answer was lost. Someone who isn't the approver sees the card read-only with `Waiting for <name>`.
- **Waiting for your OK** shows in the chat header and on the turn's line only for the person who may answer.
- **Connector tools never offer Always allow** on a permission card.
- **Every screen action has a `shiki` command**; the 4b ones were already in place.

## Rulings from the 4b screens review (2026-11-29)

- **A stopped turn's approvals expire at the kill.** `killJob` marks the job stopped and expires its pending approvals before the process is signalled, for every kill: Stop, role change, removal, group delete, workflow stop, ask cancel and timeouts. A late Post, Skip or Edit gets 409 `This turn was stopped.`; when the asker has already lost access, the access check answers first. A stopping turn can't open a new approval, and the bridge tells the model `This turn was stopped. The call wasn’t made.`
- **A turn that ends any other way expires its approvals too (final review F2).** Done, failed and a failed finish (the log can't be read or the save fails) all settle through `settleJob`, which runs the settle hook even when the save throws, so the approvals expire, the bell item clears and Post is 409 with nothing sent.
- **The bell** shows approval titles and details with hidden characters as `\u{XXXX}`. Approval items have no Dismiss; they clear when answered or expired.
- **ClickUp's card** offers Disconnect only when the server allows it. A connected ClickUp shows the plugin's muted line instead, and a not-connected one has a ⋯ menu with Connect, which opens the marketplace.
- **People who can't answer a card** see no `Needs your OK` pill, only `Waiting for <name>`.
- **An approve card hides one tool row**: the nearest earlier call of the same tool whose input matches the approval's. Every other row shows, refused calls included.
- **Edit first on a field with hidden characters** posts what the box shows, so the escaped `\u{XXXX}` text is sent as written. Removing the characters is up to the person editing.

## Bots answer together (owner ruling, 2026-11-30)

- The owner compared groups with Grok, where every bot answers at once. A message naming several bots, or `@everyone`, now starts all of them together instead of queueing them. G9 is replaced.
- Each bot gets its own turn, chained in start order so the thread stays one line; the first carries the message. A bot doesn't see the answers written alongside its own; on its next turn its packet includes them, because they ended after it started.
- Every running turn streams through one connection: the thread answers with `lives`, one live turn each, and `GET /api/jobs/:id/live?turns=<id>:<offset>,...` follows them all, tagging each chunk with its turn id. One stream per bot ran into the browser's six connections per server, and with eight bots two replies never started and the chat hung. `live` stays as the newest for older clients, which still use `/stream`.
- The chat polls fast while any running turn has no stream, for 2 s after a running turn first appears (a refresh can land between two bots starting), and while a stopped turn is still shutting down.
- New jobs get a start time at least 1 ms after the previous one, so bots started together never tie and every start-time sort keeps them in order.
- Stop on any running turn of a group chat ends all of them. A round already queued by an older build still runs one bot after another after the restart.
- Typing `@` in a group lists everyone and the group's bots before files.
- Known limit: bots answering together run in the same start folder at the same time, as two separate chats would.

## Where the 4b screens differ from the frames

- The approve card adds the request's other fields above the payload box (ruling above), and an answered card collapses to one line with the title and the outcome.
- The chat header reads `Waiting for your OK` where the ChatMain frame's header reads `Needs your OK` (Q2).
- Tools and access shows four connector cards; the frame's Notion card is not built.
- ClickUp's Connect opens the plugin marketplace, because ClickUp uses the plugin's token. The not-connected card's ⋯ menu, which the frame doesn't draw, holds that Connect.
- A non-approver's card has no pill, which the frame doesn't draw either.
- Undrawn and built with the plan's defaults: the connector card menu, the connector chooser, the empty MCP group and table, the phone MCP table, `Hasn’t worked yet`, the empty log line, the signed-out and not-responding bot config rows, and the GitHub and member ClickUp copy.
- The dark frame's role chips are unreadable, so the chips use the app's role colours.
