# Team bots phase 4: group chats, and the defaults taken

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
| G9 | One bot answers at a time; a restart finishes a cut round; Stop clears the round first. |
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
| G22 | HTML previews in group turns are strict: no scripts, no network, and they open on Code. |

## Where the group screens differ from the frames (owner rulings, 2026-11-29)

- **Everyone view.** Accepted: groups show under each person as `Group · <time>`, as the Roster Everyone frame draws them. The frame wins over G15's separate section.
- **Undrawn additions.** Accepted: the phone group header's More button; the read-only chat for an admin outside a group, with `<group name>` over `Only people in this group can write here.`; the admins' session strip and context and cost line in a group chat, as in a one-bot chat (members don't see them); phase 3's member toolbar above the group header on desktop (the 06 frames draw it, 03 Chat v2 B1 doesn't).
- **The group picker and admin Add bot.** Accepted: the People group appears once two bots are checked; Add bot opens the picker at the composer, where the picker always opens; admins see Add bot because they may edit any group.
- **A deleted group's header.** Accepted: it reads `Removed group`, with `This group was deleted.` under the chat. Its sub-line keeps the record's bots, asleep, and its people, like a live group (`Group · 2 bots · you and Lena`; the count is the record's, since a group has two or more bots), and a write in it answers `This group was deleted.`. Its chat has no Rename and no Delete chat; Export as Markdown stays.
- **Who sees which group action (review 4a-ui).** Only the asker sees Deny and Allow once on a permission card; everyone else sees it read-only with `Waiting for <first name>`. Delete chat, in the chats menu and the phone More menu, shows to admins and to the owner while holding the role (`canDeleteGroupChat`); Rename shows to people who write in the group. The X on a queued message shows only on your own; others' queued messages carry their first name. Group chats have no Retry: a failed turn shows its error, and the asker can send again. Adding a bot checks only the bots being added; bots already in the group stay, asleep or removed.
- **The lead (review 4a-ui N1).** A lead must be an awake bot the group's role can use: a PUT that names an asleep, removed or not-allowed bot as lead is 400. A kept lead that falls asleep doesn't block other edits. Dropping the lead makes the next bot in cast order lead, and while the lead is asleep a message with no mention goes to the next awake bot in cast order (wrapping). With none awake, a first message that names no bot is 409 `No bot in this group can answer right now.`
- **A link to a group that isn't there.** Undrawn: the chat goes back to a new chat with the toast `That group isn’t available.`
- **Roster tile order.** Changed: the third spirit, which carries the state, is the bot answering or the bot that answered last (`spoke` in the history item); the first two are the next bots in cast order. A group with no chat yet stacks in cast order.
