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

## Owner checks, 2026-11-28

On 2026-11-28 the owner answered the first round of owner checks from `docs/design/team-bots/VERIFY.md`.

| # | Question | Pick | What it means in the app |
|---|---|---|---|
| Q2 | Header while a chat waits for your OK | A | The chat header reads "Waiting for your OK" (soft text) while a permission is pending, and "Answering…" (accent) while the bot replies. |
| Q3 | What limited bots are told | A (spec changed) | A limited bot (one with a tool guard) gets only its own instructions and one plain line naming its tools, not `CHAT_RULES`. The built-in Shikidan bot and Full access admin bots keep `CHAT_RULES`. |
| Q4 | Web switch on a Full access bot | C | The Web search switch stays as is. |
| Q5 | Dot grid in light theme | A, with lower opacity | Light dots use the design's dot colour (`--studio-dots`, #cfd5e3) at 60% of the mock's strength. Dark and touch devices are unchanged. |
| Q6 | Card title when a bot asks first | A | The approval card names the bot: "<bot> wants to search the web", "<bot> wants to open a web page", otherwise "<bot> wants to use <tool>". |
| Q7 | How a personal bot names its preset | A | "Started from <preset>. Yours to change." and "Set by <preset>." |
| Q8 | Marketplace row while Marketplace is open | B | The Marketplace footer row is not marked current. |
| K3 | Recent bot pills on a phone | Change ("only one row allow") | On a phone the recent pills and "All bots" stay on one row. Pills that don't fit are left out. |
| K6 | Shikidan's second line in the bot picker | Change ("remove ai name") | The built-in Shikidan row drops the AI name. |

### How the build applies Q2, Q3, Q6 and K6

These are build calls on top of the owner's picks, not owner picks.
- Q2: the same wording reaches the Test chat and the sidebar (coordinator ruling, 2026-11-28). A Test chat turn with a pending permission reads "Waiting for your OK" instead of "Thinking · Ns"; the chat's own per-turn line is unchanged. The sidebar "Needs your OK" badge now also lights while the bot's latest chat has a pending permission request (the server's open permission alerts, so it clears when the request is answered or the turn ends). It still lights for a failed agent the chat has not retried once nothing is running: the bot has stopped and nothing moves until the owner retries or drops it, so that chat really waits on the owner.
- Owner ruling (2026-12-04): for a failed agent the sidebar badge reads `Needs you`; `Needs your OK` stays for a pending permission. Stop on a failed agent (its row in the agents panel, or `shiki job kill <id>`) marks it stopped, which drops it and clears the badge; an agent that finished without failing still answers "job is not running". This replaces the badge wording above for failed agents.
- Q3: "limited" means a turn with a tool guard: Talk only, Reads files, or used by a member role. A Full access admin bot with web off (its web-only guard) counts as Full access and keeps `CHAT_RULES`, the project line and project memory (coordinator ruling, 2026-11-28). Its environment also gets `SKD_URL` and the token, like an unguarded chat, so the chat rules' curl steps work (review M2; owner Q4 C: web off blocks only the web search and web page tools). Other guarded turns get only the chat id.
- Q3: one generic part of `CHAT_RULES` stays for limited bots: the Style section (Markdown subset, no emoji, no tables). "What always needs the owner's click … Never push." is not added: every limited turn has edit off (member roles never get edit, and an admin bot with edit is Full access), so that branch could never run and was deleted (review M1).
- Q6: the built-in Shikidan bot is named too, for consistency: "Shikidan wants to search the web" (coordinator ruling, 2026-11-28). Only a launch with no bot name keeps "Claude wants to …".
- Q6 titles for other tools (review M3): web search and web page keep the plain titles above. Otherwise Claude Code's own title is kept, with a leading "Claude" swapped for the bot's name ("Claude wants to run a command" → "Shikidan wants to run a command"); a title that doesn't start with "Claude " is kept as it is. Only when Claude Code sends no title is it "<bot> wants to use <tool>".
- K6: the line was the bot picker's, not the sidebar's (a sidebar row never shows an AI name). With nothing but "web" left after dropping the AI name, the Shikidan row shows its description, the line a sidebar row shows when a bot has no chat.

Kept as built: K4 (five phone screens follow their desktop frame), K5 (the look while dragging a row), K7 (seven Bots screen details) and K9 (Tools and access details).

The second round (below) answered Q1, K1, K2, the K8 roles error and the K9 icons question.

### Round 2, 2026-11-28

The owner's answers: `R1: B · R2a: A · R2b: keep toolbar, keep ⋯, keep fold, keep session — R3: A · R4: A`.

| # | Question | Pick | What it means in the app |
|---|---|---|---|
| R1 (was Q1) | Where a chat's project comes from | B | A separate project tag next to the bot tag in the message box. Shikidan offers any recent project or none (Chat home), a bot with 2 or more projects offers its own (first by default), a one-project bot shows its project fixed, Talk only bots and bots with no projects show no tag. Once a chat has started the tag shows its project, fixed. |
| R2a (was K1) | Several conversations per bot, or one | A | As built: each bot keeps several conversations, and the chat header's "N chats" button lists them with Rename, Export and Delete. |
| R2b (was K2) | Four extras the design doesn't draw | Keep all four | The desktop toolbar above the chat header, the phone ⋯ button, the fold card for turns with more than 3 tools, and the "This session" strip with the context meter all stay. |
| R3 (was the K8 roles error) | A "Bots" choice on general bots | A | On a general bot the roles row starts with "Bots", ticked by default: other bots may ask it (phase 2). Biz, PO and Dev still let those people chat with it. Bots only is valid. The error becomes "Pick at least one." |
| R4 (was the K9 icons question) | Icons for connectors | A | Connectors swap their letter tile for the app's connector icon, the link icon on the sidebar's Connectors button. Tools keep their icons and MCP servers keep their letter. The design draws letter tiles for connectors; the owner chose the icon knowing that, so this is an owner decision, not a design match. |

How the build applies round 2 (build calls, not owner picks):
- R1: Shikidan's list is the old composer project picker's list, the recent folders saved in the browser (`skd.term.recentCwd`); its default is the last project picked for Shikidan, else No project. A bot's pick must be one of the bot's projects for the role (the server refuses others with "Pick one of this bot's projects."), and the tool guard keeps the bot's own project list. `shiki bots chat --project` picks it from the CLI. (Superseded: the composer tag and `--project` went with the change to R1 B below, and review M3 removed `--cwd`; the server picks where a bot chat starts.)
- R3: the field is `botsCanAsk` on general bots only (the server drops it from presets and personal bots, also on a kind switch), and the bots feed always sends it for general bots, true when missing. The New bot dialog makes personal bots only, so the chip appears in bot settings, including a new general bot.
- R3, who sees a Bots-only bot (coordinator ruling after review I2, 2026-11-28, pending the owner): Bots doesn't change who sees or uses a bot. Visibility stays as on main: the admin uses every bot ("Admin always", which the owner picked), and Biz, PO and Dev use a bot only when ticked (`botUsableBy`). The field is stored for phase 2's ask check only. The first build hid Bots-only bots from the picker and sidebar, with a Full access exemption; that hid every general bot made with the old CLI without `--role` and made the Bots screen's Chat say "no longer available", so it was removed.
- R3, "Pick at least one." (review I3): the server refuses a general bot with Bots off, no Biz, PO or Dev and no Full access, the same rule as the form, so the CLI gets it too.

### Chat home: one setting, no popup, 2026-11-28

The owner on the "Where do your projects live?" popup: the account menu already has a Chat home field, so being asked again in a popup is "weird to set it two times". Their instance had Chat home unset, with 75 known project folders under `~/Work` and `~/SideProject`. The old guess gave up because those folders share only the home folder, and the popup then showed an empty field.

- The popup is gone. Chat home is set only in Settings, or with `shiki chat-home set <folder>`. `shiki chat-home` shows it.
- A bot with a project of its own starts in that project and never reads Chat home.
- When the known folders share no root below home, the server groups them by their top folder under home and takes the shared root of the biggest group, with ties going to the first name. For the owner this is the Work side. A configured value still wins.
- With no known projects, Shikidan and bots with no project don't start. The chat shows "Set your projects folder in Chat home first." with an "Open Chat home" button that opens Settings at the field.

How the build applies it (build calls, not owner picks):
- The client decides "has a project of its own" the way the server does: not Shikidan, and at least one of the bot's project folders still exists. It does not use the Talk only rule, so a Talk only bot with projects also starts at once.
- A failed start used to clear its error line and go back to the welcome screen. The no-Chat-home case now keeps its line and gives the message back to the composer. Other failed starts behave as before.
- Folders in the smaller groups (the owner's `~/SideProject`) sit outside the worked-out Chat home. Setting Chat home in Settings covers them.

Still open after round 2: the other four K8 details (Kind can switch between preset and general, phone bot settings has Back only, Instructions can't show paragraph gaps, the Codex copy).

### Owner requests, 2026-11-28 evening

- No streaming caret: a reply grows without the 2px accent bar after its text. The owner read it as a thick purple line under "Thinking". The chat design may draw a caret; this is an owner decision, not a design match.
- The recent bot pills and "All bots" show only on the generic New chat (the sidebar's New chat button and its shortcut). A new chat opened for one bot (its sidebar row's Chat, a bot row with no conversation yet, the Bots screen's Chat) hides the row, since the bot chip already names the bot. The owner: "why open bot chat still suggestion the bots to talk to?" Design 01 frame 1E draws the pills on the new-chat screen; this narrows it, an owner decision.
- Composer project tag removed; projects are set in bot settings only; chats start at the shared parent of the bot's projects (changes R1 B). The owner: "move it back under bots. and make it not configurable here. the concept of project setup at bot setting page." A one-project bot starts in that project. A bot with no projects, or with projects that share only the home folder, and the built-in Shikidan bot start in Chat home. A bot with limited tools (Talk only, Reads files, or a role below Admin) still reads only inside its own projects, through the tool guard. A Full access bot has no tool guard; its only boundary is the edit rule in its prompt, which names its project folders ("Edit files only inside: <folders>"), not the shared parent, so sibling folders under that parent stay out (review I2, coordinator ruling). With no projects it says Chat home as before.
- Q9: the built-in bot becomes Shiki (owner: "a pre-setup bot called 'Shiki' that has all knowledge of the app… remove mine and use this too", approved "ok to all"). It is a general bot every role can use, can't be changed or deleted, and keeps the id `shikidan` and the mochi look, so old chats, recent lists and saved picks stay with it. Its instructions are `skills/shikidan/SKILL.md`, read at each turn. Admin gets `CHAT_RULES` and the guide; Biz, PO and Dev get the guide and their role's tools line under their role's guard, with no special case. Its approvals read "Shiki wants to search the web".
- Q10: every bot turn names its bot once, first: "You are Shiki, the built-in guide to Shikidan, talking with its owner." or "You are <name>, a bot in Shikidan, talking with its owner." `CHAT_RULES` no longer calls the bot "the system chat of Shikidan" (owner bug report: a Full access bot called itself "Shikidan's system chat").
- Q11: bots never mention what a message, turn or chat costs, in money or tokens (owner: "never let bot talk about cost of message"). The app's own cost meter is unchanged.
- Q12 (coordinator ruling): a guarded bot is told its project folders and to pass one as the path for Read, Grep and Glob, and a read outside them is refused with "Search inside one of your projects: <folders>."
  - Replaced by D20 (named projects, 2026-11-28): the refusal names no folder, and the folder line moved into the prompt's `## Projects` block.
- Q13 (coordinator ruling, reversed after review M4): Codex chat turns get the 400k limit again, as the owner asked for every bot chat. The reviewer confirmed in Codex 0.172.0's source (`codex-rs/protocol/src/openai_models.rs`) that Codex caps `model_auto_compact_token_limit` at 90% of the model's window, so a limit above the window still compacts.
- Q14: bots can show HTML (owner: "let the bot able to display html too! like when i ask to create graph it will able to display html"). A finished reply's `html` block shows live in a locked sandboxed frame. No mockup exists, so the preview reuses the code card: its head shows "HTML", a Code toggle and Copy.
- Q15 (coordinator decision): Shiki's sidebar row shows the General badge like any general bot, now that Shiki is a general bot.
- Q16 (coordinator decision, was a build call): with Shiki a general bot, an install with no presets has no Presets section, so the empty My bots card says "Make one with New bot, or start a chat with a bot below." and has no Browse presets button, which had nothing to go to.
- Q17 (review 2, C-1): Previews run on their own only for bots with web access; others get Run preview (owner default, 2026-11-28). A preview can send data out through an image or by navigating itself, which only a turn that could already reach the web may do unasked. Web access is the turn's own effective web tool, after the role's and the bot's limits, recorded on the turn when it starts, and an old turn with no record counts as no web. Build call, not part of the ruling: only "Allowed" counts; "Ask" counts as no web, because an Ask turn needs the owner's OK for every web call and an unasked preview would skip that. Run preview renders that one block with the same sandbox and CSP, and nothing is remembered.

## Owner requirements, 2026-11-28: phase 2

The owner's phase 2 requirements, the answers to the eight questions ("yes"), and the coordinator's rulings. They win over the spec and the drawings where they differ.

- **R1** A bot can't act as its owner. Bot turns stop carrying the owner's API token; each turn gets its own token, which the server refuses for starting chats, replying in chats, test chats, permission answers and secrets.
- **R2** A bot-to-bot conversation is hidden from every list. The owner's chat shows one small card that opens it.
- **R3** Each pair of an owner's chat and an asked bot is its own conversation that keeps its context.
- **R4** Only bots on the asker's Can ask list, with their Bots switch on and shared with the chat owner's role, can be asked. Asks first applies inside an ask.
- **R5** Bots are told to reach other bots only through the ask tool.

| # | Question | Answer built |
|---|---|---|
| Q1 | Nested streaming card or a small card? | One small card with the nested card's header row (tile, name, kind pill, Answering…, Stop). The question box, streamed answer and footnote live only in the opened conversation. |
| Q2 | "Starts fresh" copy | Bots hint: `Any bot can ask these. Each chat keeps its own thread with them.` Can ask subtitle: `Bots it may ask mid-chat. They see only its questions, never this chat.` No footnote. |
| Q3 | Shiki's ask list | Shiki may ask every bot that takes questions from bots and is shared with the chat owner's role; its Can ask section shows them on, read-only. |
| Q4 | Which bots can be asked (changed by the owner) | Any preset or general bot whose Bots switch is on and that is shared with the chat owner's role. The switch shows for presets too. Presets now start with it on like general bots (owner ruling 2026-11-30, below); it was off for them. |
| Q5 | Asks first card | The existing permission card, titled with the bot's name. The pink card comes with Slack posting in phase 4. |
| Q6 | The same bot asked again in a later turn | A new card in that turn, counting that turn's messages. Both cards open the same conversation. |
| Q7 | Where the conversation opens | In the chat area, read-only, with Back to chat. |
| Q8 | Test chats and asking | Test chats can't ask other bots in this phase. |

Coordinator decisions:
- **C1** An asked preset's card shows the bot's usual roster kind pill: none for a preset. No new style.
- **C2** Personal bots can't be asked by other bots.
- **C3** Asks first inside an ask is proven in phase 2 with Full access bots plus unit and fake-bridge tests; the live member check moves to phase 3.
- **C4** A spike with real Claude Code and Codex checks the tool before any code (passed, 2026-11-28).
- **C5** Turn tokens are principals that carry the chat owner and role, and ask threads record their owner. The asked bot runs with that owner's role.

### Named projects, 2026-11-28

The owner: "The project is 'project', not dir. User will tell which are what. I hate to config the dir since one feature touches many dirs."

The approved model: a project is a name the owner picks ("KlangTech", "MoNi"), a short description, and the git repos it covers. Projects are made once in bot settings and shared by many bots; a bot lists project names. The owner never types or sees a folder path. Shikidan finds the repos under Chat home, and each bot is told its projects and where their repos live.

- D1 Storage: one file per project at `<configDir>/projects/<id>.json` (folder `0o700`, written atomically, read through zod); a bad file is skipped with one log line.
- D2 Shape: `{ id, name, description, repos, updatedAt? }`; name 1–40 characters on one line, unique ignoring case; description up to 200 on one line; 1–50 repos stored as real paths.
- D3 Ids: `proj-` plus 8 characters of a random UUID; renaming changes only the name.
- D4 Bots reference ids: `Bot.projects` holds project ids; a personal bot copies its preset's ids that still exist; a preset or general bot with an unknown id is refused.
- D5 Migration: at startup, under a PID lock, every folder a bot lists becomes a project named after the folder; files are backed up first, written in the order backup, projects, tool policy, bots, so a crash at any step recovers; later starts do nothing.
- D6 Role grants: `readProjects` holds project ids; an old folder grant maps to every project whose repos all sit under it, so a grant never widens.
- D7 Effective projects: admin gets the bot's projects; a member role gets the bot's projects its grant lists; their repos feed the guard, the start folder and the prompt.
- D8 Resolution: each turn resolves a bot's project ids to repos that exist, sit under home, aren't home, aren't hidden and aren't Shikidan's config folder.
- D9 Prompt: one module builds the `## Projects` block, so every prompt takes it with a one-line call.
- D10 Discovery: repos are found under Chat home, three folders down, skipping hidden folders, `node_modules`, `vendor` and links, with caps on repos, folders and time.
- D11 Missing repos: a repo that no longer resolves stays in the project and shows "No longer exists" until the owner unticks it.
- D12 Removing a project takes it off every bot and role, after a confirm that names them (the CLI needs `--yes`).
- D13 Adding repos to a project that bots use, or that a role may read, asks first and names those bots and roles.
- D14 A new repo must be an absolute folder under home, not home, not hidden, not the config folder, with a `.git` entry.
- D15 Projects are made only in bot settings (New project, Manage projects) and with `shiki projects`; Tools and access only picks which a role may read.
- D16 The bot feed carries project ids, project names, whether any repo resolves, and ids no longer in the store.
- D17 Folder-based helpers are removed: `reposIn`, `missingProjects`, `projectFolders` and the guarded folder line.
- D18 A chat's recorded project stays its start folder, so project memory doesn't change.
- D19 A Full access bot's prompt ends with its projects and the line that they come before the Project section; its edit line limits edits to its projects' repos.
- D20 Change to Q12: the out-of-projects refusal is now "Blocked: <bot> can only open files in its projects. Pass a repo folder from your Projects list as the path." It names no folder, and the guarded prompt's folder line moves into the `## Projects` block.
- D21 An asked bot (team bots phase 2) gets its projects block too.

Owner questions, answered "yes" (the defaults stand):
1. Removing a project that bots use takes it off those bots after a confirm that names them.
2. Adding repos to a shared project asks first, naming every bot that gains them and every role that can read them.
3. Only Chat home is scanned, three folders down; widen Chat home to see more.
4. The description is optional, up to 200 characters, and its hint says bots read it.
5. Parts the design doesn't draw are built from existing components only.
6. Migration makes one project per folder; the owner merges them later.

Coordinator rulings after the build review, 2026-11-29:
- I2: the Blocked card (in chat and in Test chat) names only the file or folder the bot tried, never its path, in the text and in the tooltip. A Glob pattern that starts with `/` or `~` is cut to its last part too. Bash commands still show as typed.
- I3: the migration never widens a role. A role's folder grant that is a link isn't turned into projects; the server log names the role and the folder, and the admin grants the projects by name in Tools and access. Likewise, a bot folder written through a link is never granted to a role through a root that holds only its real path.
- I1: one bot file the migration can't read (a broken link, a folder named like a bot file, a file it may not open) is left alone with one log line, and the server still starts.

## Phase 3 owner answers, 2026-11-28

The owner answered "yes" to the phase 3 questions, so the defaults for OQ1–OQ9 stand. OQ10 follows the coordinator addition of the same day: build Change password.

| # | Question | Answer |
|---|---|---|
| OQ1 | No frame draws the sign-in page while the sign-in plugin isn't answering. | Reuse the "Can’t reach Shikidan" state (red banner, alert icon, "Try again") with "Sign-in isn’t available right now. Ask your admin to check Shikidan." Also used when `auth.json` can't be read. |
| OQ2 | The Users card is drawn only with team mode on. | Same card with the switch off, title "Team mode is off", line "Anyone who can reach this address gets full access. Turn it on to make people sign in." Phone line: "No sign-in". |
| OQ3 | Turning team mode back on when admins exist. | Same dialog and fields; body "People will need to sign in. Sign in with an admin account to turn it on." |
| OQ4 | Gendered words in the Users copy. | "their/them": "Their 6 chats stay.", "Share this with them; it won’t be shown again.", "their 2 bots are removed. Their 6 chats stay readable…" |
| OQ5 | The role menu note when no bot stops working. | "Moving Tom to Dev: no bots stop working. Their 6 chats stay." |
| OQ6 | Caps Lock warning copy. | "Caps Lock is on." 12px `--muted`, in the error line's place. |
| OQ7 | The server's Claude connection must be a Console API key before teammates sign in. | No code check; an owner step before the first Biz, PO or Dev account. |
| OQ8 | Add user "regenerate" has no drawn control. | Not built; the Copy chip only, as drawn. |
| OQ9 | Can another admin demote or remove the account that turned team mode on? | No: "The owner stays admin." Turning team mode off and on keeps the same owner. |
| OQ10 | A person can't change their own password, so a generated password stays theirs. | Build "Change password" (coordinator addition, owner default): an account menu item with a dialog for the current password, a new one (10–200 characters) and a confirm. `POST /api/auth/password` takes the session only, checks the current password under the sign-in rate limit, and ends the person's other sessions. |

## Phase 3 build calls, 2026-11-28

Calls the builder made where the design and the owner answers left a choice. The numbers are the phase 3 plan's decision numbers.

1. Team mode lives in its own file, `auth.json` in the config folder (mode 0600), not in `config.json`. `config.json` drops keys it doesn't know and reads a corrupt file as empty, and either would turn team mode off without a word. A file that can't be read counts as on and broken: the browser is shut out, the CLI token still works, and `shiki auth off --yes` moves the broken file aside before turning team mode off.
23. Only a chat's owner writes in it: replies, permission answers, undo, rename, delete and queued messages. That holds for admins and the CLI token too, and anyone else gets "Only <first name> can reply." (a removed owner keeps the name they had). Stopping a turn stays open to admins, because it stops spending and speaks for no one. Members may change only a chat's label, title lock, pin and deleted flag.
26. Terminals remember who opened them. Dev sees and uses only their own; admins see and attach to every terminal, because a terminal is a shell as the server's user, which an admin has anyway. The list of this machine's Claude Code sessions is for admins only. Terminals from before team mode belong to the owner.
29. Project memory is kept per owner and bot. "Waiting on you" shows a permission request only to the chat's owner, and admins also see everything that isn't a chat. The phone webhook pings for a permission request only when the chat belongs to the owner of the server, since that phone is theirs.
38. People are managed through core only (Users and `shiki users`), never through the sign-in plugin's own call route. Core has to sign a person out everywhere on a reset, remove their bots on a removal, and audit every change, and only core can. `POST /api/plugins/<id>/call` for the plugin `auth.json` names answers "Manage people with shiki users."

Coordinator rulings after the build review, 2026-11-29:
- The plugin-call block follows the plugin `auth.json` names, never a default id. While `auth.json` can't be read, nothing names the plugin, so every plugin call except from the CLI token is refused with "Sign-in is unavailable." (bots included, even the owner's).
- Removing a person writes their name to `users-removed.json` before the plugin is asked, so the name survives a removal that is only confirmed on a retry. A clear refusal (the last admin) takes the entry back.
- During Change password and for 60 seconds after, the cookie it replaces gets a plain 401, without the header that clears the cookie, so a request sent before the change can't sign the person out.
- A role change reaches a turn that is already running only in phase 4: until then the turn keeps the tools of the role it started with, while its calls back to Shikidan use the new role at once. Superseded later the same day: a role change stops the person's running turns and bot asks (they carry the old role's tools) and keeps their sessions, so the page reloads into the new role.
- While a removal is not confirmed, the person's sign-in is refused with the same answer as a wrong password. A Remove sent while the plugin is down keeps blocking sign-in, the safe side, until a confirmed Reset by an admin clears the mark.
- A reset that isn't confirmed stays marked in `users-reset-unconfirmed.json` next to `users-removed.json`, so a restart keeps the mark; a confirmed reset or removal clears it.
- Chat drops (`POST /api/chat/drops`) take any kind of file, for members too, into the person's own `drops/<person>/` folder, and a chat turn's read tools may open only its owner's folder there. Images stay at 3.75 MB. Admins keep 100 MB a file with no total. Members get 25 MB a file ("That file is over 25 MB.") and 500 MB in all: an upload that would pass 500 MB deletes that person's oldest drops first. A deleted image answers 404, and the chat shows its name with "No longer stored". A chat's title and sidebar preview name an attachment by its file name, never its drops path, for members and admins. A Dev's terminal drops keep today's 100 MB a file but go to their own folder and count toward the same 500 MB, oldest deleted first.

Coordinator rulings on the phase 3 UI build, 2026-11-29 (for the owner to check):
- Change password (no frame; built from the account menu and the 5D dialog): it sits after the divider, just before Sign out, for admins and members. Dialog copy: title "Change password", body "You stay signed in here. Your other devices are signed out.", fields "Current password", "New password" (help "At least 10 characters.") and "Confirm new password" ("The passwords don’t match."), buttons "Cancel" and "Change password", toast "Password changed.", and "That isn’t your current password." under Current password for a wrong one (the server keeps its generic sign-in answer). Owner to check.
- A Dev's terminal launcher offers only the "Default" workflow, because Studio workflows are admin-only; the server picks its default.
- The sign-in page follows 04 Sign In where the 08 iPhone Duo thumbnail differs.
- The phone Users screen has 5C's ⋯ button. The frame draws no menu for it, so it holds "Add user" and "Find a person"; the second shows the search field the phone layout hides, on its own row under the header. Owner to check.
- On a phone, while Everyone is shown, the whole drawer scrolls: the groups run to the bottom of the screen as 5C draws them, and Bots, Connectors, Marketplace and the account row follow them, one scroll away. Mine keeps them pinned at the bottom. Owner to check.
- A member's open page checks `/api/auth/me` every 15 seconds while visible in team mode, on window focus and after a 403 for a role, and reloads once when their role, team mode or terminal access changed. Owner to check.
- A member's phone chat keeps 6B's header (sidebar button and logo, no chat head, no ⋯), and members see no context or cost line in the message box, as 06 draws it. Open question for the owner: the design has no place on the phone where a member can export or delete a chat.

### Phase 3 Users and Everyone: coordinator decisions, 2026-11-29

- Users rows sort by last active with "Never signed in" last, as the plan asks; the mock lists them in creation order.
- In someone else's chat the composer is hidden, not removed from the page, as for an unavailable bot.
- People's bots have no Chat button, because the server refuses that chat (decision 23). Edit, Duplicate and Remove stay, because the server allows them for admins.
- The bot picker (New chat, All bots, recent pills, default pick) never lists someone else's personal bot, admins included.
- Role tints in dark mode use the app's `--role-*` tokens. The mock's pale chips come from its token file mixing against light paper.
- Copy for undrawn states:
  - zero people: "No one here yet. Turn on team mode to become the first admin.";
  - People's bots hint: "Bots each person made for themselves. Only they can chat with them.";
  - terminal rows in Everyone: "Terminal · <time>";
  - plugin not installed: the server's 409 text;
  - a member who reaches the Users screen: "Only admins can see people.".
- Everyone groups start open or closed by a rule inferred from 5B and 5C, which needs the owner's confirmation:
  - your own group starts closed;
  - the group holding the open chat starts open;
  - on a wide screen the first three other people also start open, ranked once per page load;
  - on a phone nothing else starts open, so with no chat open every group starts closed.
- A person's open or closed toggle is kept per viewer in `skd.roster.open.<viewerId>.<personId>`, replacing the plan's per-person key, and always beats the default.

## Presets take bot questions by default (owner ruling, 2026-11-30)

- The owner asked why a preset like moni bot couldn't be asked. A preset's Bots switch now starts on, as a general bot's does: a missing `botsCanAsk` reads as on for both, and a new or kind-switched preset shows Bots ticked. A preset saved with the switch off stays off. Personal bots still can't be asked.
- The Can ask list stays (owner's pick over "a ticked switch is enough"): a bot other than Shiki asks only bots on its own list; Shiki asks every bot whose switch is on.
- A side effect worth knowing: a preset with no stored switch now takes questions. That covers presets saved while the server still dropped the field from presets (R3), and presets made from the CLI without `--bots`/`--no-bots`. Presets saved from the app since Q4 stored the switch, so they keep it.

## @ in one-bot chats (owner ruling, 2026-11-30)

- The owner: "the @ mention is not only in the group too. each chat bot can be mention other bot". Picked "Chat's bot asks it": in a one-bot chat, `@` lists the bots the chat's bot may ask, and mentioning one tells the chat's bot to ask that bot with ask_bot (Codex: `shiki bots ask`) and bring the answer back. The chat stays one-bot; nobody else joins it.
- The list is the server's, not the saved Can ask list: every bot feed entry carries `askable`, worked out with the same checks as an ask (Bots on, shared with the role, an engine that can limit its tools, not personal, not itself). A bot ticked on a Can ask list that fails a check is left out, so `@` never offers a bot whose ask would be refused. The feed lists the store once per load.
- The menu shows "<bot> can ask", those bots, then files; no `everyone`. A new chat uses the picked bot. A bot with nobody to ask shows files only.
- The chat's rules gain one sentence where the ask rule already lives (`MENTION_ASK`), only when the list is non-empty. Group bots never get it: in a group, `@` picks who answers.
- CLI: a `shiki bots chat` prompt may carry `@name` the same way, and `shiki bots show` prints the list as `can ask now`.


## Only your own chats (owner ruling, 2026-12-03)

- The owner reversed admin chat reading: in team mode a chat is seen only by its owner, admins and the CLI token included, and a group chat only by the people in it. This reverses team-bots-design.md:43 ("admin sees everything"), bot-pages:47 (admins see every page), the phase 3 Everyone rulings (people's chats under Everyone, read-only notice), and narrows decision 26 (admins still see and manage every terminal, but a terminal opened from someone else's chat is a private row) and decision 29 ("Waiting on you" and the attention feed show only what the viewer can read).
- D1. Everyone in the sidebar lists people's terminals only, never chats. A private live terminal offers Stop.
- Owner ruling (2026-12-04): the Mine / Everyone switch is gone from the sidebar ("there should not be that tab anymore … no one see each other chat"). Every sidebar, admins' included, lists only your own bots, groups and terminals. A terminal of your own you can no longer read stays a row with only Stop. An admin stops another person's work from Users (D2) or `shiki users stop <user>`. This replaces D1 and the phase 3 phone layout for Everyone.
- D2. The Users screen shows a person's running work as a count with Stop (`POST /api/users/<id>/stop-turns`, `shiki users stop <user>`), never chat counts or titles. Role-change impact no longer counts chats.
- Owner ruling (2026-12-04): a person's running work includes their open terminals. Stop ends them too and counts them; the person stays signed in. This takes over from the Everyone switch's Stop on another person's terminal.
- D3. Group management stays with admins (list, edit, delete any group); a group's chats need membership.
- D4. Chats of removed people and deleted groups can't be opened by anyone in team mode. With team mode off, a deleted group's chats stay readable and writes answer 409.
- D5. Studio runs follow the chat (and terminal) they were started from; anything else is 404 `Run not found`, except that an admin may still stop a run.
- D6. Writes to a chat you can't read answer the same 404 `job not found` as reads; an unknown id answers the same.
- D7. The machine's Claude Code sessions (`/api/sessions/external`, history `sessions`) are for the server owner only.
- D8. `--owner` and the OWNER column are gone from `shiki jobs` and `shiki history`, since everything they list is yours. `shiki terminals` and `shiki bots` keep them.
- Build call: group chats need membership **and** a fitting role (admins always fit), not membership alone. A role change doesn't take people out of a group, and the existing rule that a role change loses the group stays.
- Build call: outcome entries record where they came from (`main`, `job:<id>`, `run:<id>`); entries written before this change get it from their key. In team mode a ledger read keeps only visible entries and numbers them 1..n.
- Review fixes: a job tied to both a chat (or review target or run) and a terminal must pass both, and naming a terminal you can't read when starting a job is a 404. The job list shows a terminal's session id only to people who can read that terminal.
- Review fixes: job log and live streams check access again before every chunk and every heartbeat, and close once it's gone. This covers the CLI token and work that reaches a group through a review, run or terminal.
- Review fixes: in team mode a run started from a chat or a chat's terminal can't be saved as a shared workflow (409); a run from no chat, or from an ordinary terminal, still can. Stopping a person's work finds it the same way reads do: their chat turns, the agents, reviews and runs that came from their chats (a terminal that resumed one of their chats included), and the owner's chats from before team mode. With team mode off, Studio start keeps its old rules. The slow-job webhook pings only for work the server owner can read, like the permission ping.
- Review fixes (build 4e9eef1a): in team mode every `/api/jobs/<id>` route answers an unknown id with the same 404 `job not found` as a chat you can't read, before the request itself is checked, so an empty reply or a PATCH gives nothing away; an admin's stop still answers `{ ok: true }` for both. A job that records both a chat and a review target must pass both, and a review target that's gone denies everyone.
- Chat home in team mode (2026-12-03): with team mode on, only the configured Chat home (`config.json.chatHome`) counts. A worked-out Chat home would be built from job and terminal folders, which include other people's private work, so team mode needs a configured one. Without it, Settings shows it as not set, project repos and the file picker find no Chat home folder, and every new chat, bot ask or group turn that would start in Chat home answers "Set your projects folder in Chat home first.". Bots with projects still start in their projects' folder. This replaces build 04bbeb92's per-caller version, which worked it out from the folders each caller could read and still let chat starts use everyone's. Team mode off keeps working it out from every known folder.
- Known limit: a Dev terminal or a Full access shell still runs as the server's user and can read chat files on disk.

## Codex terminals in team mode (build call, 2026-12-04)

- Every terminal of a person other than the server owner runs with `CODEX_HOME=<config folder>/codex-people/<id>`, whatever its AI, so Codex started in a shell or Claude terminal lands there too. The folder links `auth.json`, `config.toml`, `AGENTS.md` and `skills` from the shared Codex folder (`~/.codex`, or the server's `CODEX_HOME`) and keeps its own sessions, history and state; `CODEX_SQLITE_HOME` points there too, so Codex's session database is that person's. `codex resume` there lists only that person's sessions; sessions they made in `~/.codex` before this change no longer show up there. The owner's terminals and terminals opened with team mode off keep `~/.codex`. If the folder can't be set up the terminal refuses to open ("Your Codex folder couldn’t be set up. Try again.") rather than use the shared one.
- A Codex terminal's thread looks for its session only in that terminal's own Codex folder, by folder and start time, and weighs only the same person's other terminals. This replaces the earlier guard that refused a session while another person's terminal was open in the folder, which still lost to two people opening terminals at once, clock changes and Codex started outside Shikidan. The lookup reads a session's first line; it used to read the last 64 KB, which missed the session once its file grew (one short Codex reply already writes about 200 KB). Codex 0.174 writes the session file only when the first message is sent, but stamps it with the time Codex started, so a session counts as the terminal's when it started up to ten minutes after the terminal opened (time for a sign-in or trust screen), never before. After its first 15 seconds (Codex normally starts within about 4), any terminal the same person has opened in that folder since takes the session instead, so a slow start never shows Codex run from a shell; within those seconds only a later Codex terminal does, so a Claude terminal opened beside it doesn't. A terminal's open time is taken just before its process starts.
- Stop on a person ends their terminals first, and a turn whose stop fails isn't counted, so a failed turn stop no longer leaves their terminals open.
- Known limits: a terminal runs as the server's user, so a person can still read or link other folders on purpose (decision 26 and the known limit above); admins still see and attach to any terminal by id. Within one Codex folder the match is still by time, so a clock change can leave a thread empty and Codex run outside Shikidan in the owner's folder can show in the owner's terminal (their own work). With the Codex login kept only in the OS keyring (no `auth.json`), a person's folder has no login to link and Codex asks them to sign in, as cockpit worker jobs already do. With `FULL_AGENT_SETUP=1`, Codex chats and jobs also write to `~/.codex`, so the owner's Codex terminal could pick up one started in the same folder right after it opened, as before this change. A `sqlite_home` set in the shared `config.toml` would put everyone's Codex session database in one folder again; this install doesn't set it. Interactive Codex starts a background helper from the person's folder that outlives the terminal, as it does for the owner from `~/.codex`; Stop doesn't end it.

## Bots of your own from Blank (owner ruling, 2026-12-04)

- The owner, after a Dev was told by Shiki that they couldn't make a bot: "everyone should be able to create their own bot … make everyone can create bot under their own role's scope". Biz, PO and Dev can now make a personal bot from **Blank**, not only from a preset. This replaces team-bots-design.md:94 ("`personal` (made by a person from a preset)") and :96 for these bots, and R3's "The New bot dialog makes personal bots only" now includes Blank for everyone.
- A bot from Blank is `kind: 'personal'` with `presetId: null`. Only its maker sees it, it can't be asked by other bots and it can't join groups, like any personal bot. It keeps its own AI, model, instructions, tools, projects and connectors; a personal bot whose preset was removed (its `presetId` still set) stays "No longer available".
- Held to the role, at save and at every turn. For Biz, PO and Dev the server refuses: Edit projects and run commands; a named Claude account (`claude:<name>`); an AI that always edits and runs commands (Codex and other engines without the bridge); Read or Web when the role has it off; a project outside the role's readable projects; a connector the role has fully off. Kind, sharing (roles) and the list of models people can switch to that a member sends are not kept. Every bot from Blank, an admin's included, keeps the default limits, at save and at every turn, so a bot an admin made keeps no raised limit after the admin becomes a member. At every turn the existing clamps still apply (tools, projects and connectors narrowed to the role), and a bot from Blank on an engine members can't run shows as unavailable to them.
- Build call: the form for a bot from Blank shows Identity (Made from: Blank), Instructions, AI and model (no "People can switch to"), Tools and Can ask; no sharing or limits. Members aren't offered Codex or other always-edit AIs, nor New project or Manage projects. Duplicate of a bot from Blank opens a copy in the form, as for presets.
- Not in this change: Shiki in a member's chat still can't save a bot for them (bot turns can't call the bots routes for a person), so it points them to New bot → Blank. There is no per-role list of allowed models.
- Review fixes (Codex, build 483e9b6f): a bot ask aimed at any personal bot answers like an unknown id ("There's no bot called <id>."), so it never shows a private bot's name. A personal bot whose preset was removed can't be turned into a bot from Blank by an edit; its preset stays and it stays "No longer available". A member's project list no longer includes projects only their bots from Blank point at, so a project the role lost isn't shown. Second and third passes: a member's bot from Blank names only projects the role can still read (`GET /api/bots`), and the refusal for a lost project says "<Role> can't read one of this bot's projects." without naming it. Deferred: groups, roster and Test chat still answer differently for a private bot id and an unknown one; ids are random and never shown to other people.
