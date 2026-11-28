# Team bots phase 1: checked against the design

Checked on 2026-11-27 on branch `team-bots-p1`.

How it was checked:
- A throwaway Shikidan (its own config folder, port 7798, fake AI engines) was filled through the `shiki` CLI. The only exceptions were two states the CLI can't make: an old chat with no bot, made by removing `bot` from one record in the throwaway's own chat list while it was stopped (legacy data), and an ended terminal, made by restarting the server, which ends terminals as the app does. It had personal bots, presets, a general bot shared with Biz, a deleted bot with chats, two pinned bots, an old chat with no bot, a chat with a Blocked turn, a chat whose bot is no longer available, and one live and one ended terminal, both pinned.
- Every screen below was captured at 1440×900 and 390×844, in light and dark.
- Each capture was compared with the matching frame of the `.dc.html` mockups, rendered with the same props, and the main boxes were measured in CSS pixels.

Results:
- **Match**: same layout, copy, colours and sizes as the frame, within 1px.
- **Match, with listed differences**: the differences come from an owner decision or a build ruling, named in the last column. They were not changed.
- **Fixed**: a defect found here, fixed in the named commit, with a test.
- **Not drawn**: no mockup frame shows this state at this size, so the build follows the nearest drawn frame. Nothing to compare.
- **For the owner**: the design doesn't decide it. See the next section.

## Results

| Screen | State | Size | Theme | Result | Fix commit or reference |
|---|---|---|---|---|---|
| New chat | Recent bot pills, last bot pressed | 1440 | light, dark | Match, with listed differences | Dot grid: owner check Q5, light dots at 60% of the mock's strength (`fix(ui): light theme backdrop dots use the design dot colour, a bit lighter than the mock`) |
| New chat | Recent bot pills | 390 | light, dark | Fixed | Owner check K3: `fix(ui): on a phone the recent bot pills and All bots stay on one row` |
| Bot picker | Open, admin | 1440 | light, dark | Fixed | `fix(ui): Talk-only bots list no projects in the picker and on Bots`: a Talk-only bot listed its preset's projects |
| Bot picker | Open | 390 | light, dark | Fixed | `fix(ui): Talk-only bots list no projects in the picker and on Bots` |
| Bot picker | Detail card for the built-in Shikidan | 1440 | light, dark | Match, with listed differences | Build ruling: no Projects line on the built-in bot's card |
| Bots | List: My bots, Presets, General bots | 1440 | light, dark | Fixed | `fix(ui): Bots footer row shows as current on Bots and bot settings`: the Bots footer row didn't show as current. `fix(ui): Talk-only bots list no projects in the picker and on Bots`: Talk-only row listed projects |
| Bots | List | 1440 | light, dark | Match, with listed differences | Task 12 decision 3: presets show `Use preset`, not the mock's `Edit`. Phase 3 items (Mine/Everyone, People's bots) are hidden |
| Bots | List, roles on a second line | 390 | light, dark | Match | Build ruling: phone rows put role chips on a second line (2C note) |
| Bots | Row menu | 1440 | light, dark | Match | 220×147, as drawn in 2A |
| Bots | Row menu | 390 | light, dark | Not drawn | Task 12 owner check: a phone row tap opens this menu |
| Bots | Make from preset dialog | 1440 | light, dark | Match | 620px wide, as drawn. Height follows content: 617 against 622, because the mock's Can ask row holds two bot chips |
| Bots | New bot sheet | 390 | light, dark | Match | |
| Bots | Remove preset confirm | 1440 | light, dark | Match | Bots states sheet, "Remove a preset (admin)" |
| Bots | Remove preset confirm | 390 | light, dark | Not drawn | Owner check K4: kept as built, follows the desktop frame |
| Bot settings | Admin preset, Identity open, Test chat beside | 1440 | light, dark | Match | |
| Bot settings | Test chat with a reply | 1440, 390 | light, dark | Match | |
| Bot settings | Personal bot | 1440 | light, dark | Match, with listed differences | Owner check Q7: `fix(ui): personal bot hints read "Started from <preset>" and "Set by <preset>"` |
| Bot settings | Personal bot | 390 | light, dark | Not drawn | Owner check K4: kept as built, follows the desktop frame |
| Bot settings | Settings and Test chat tabs | 390 | light, dark | Match | Task 13 owner check: Back only, no sidebar |
| Bot settings | Save preset confirm | 1440 | light, dark | Match | 02E states sheet, "Save reaches existing bots". Height follows the number of bots listed |
| Bot settings | Save preset confirm | 390 | light, dark | Not drawn | Owner check K4: kept as built, follows the desktop frame |
| Bot settings | Leave without saving confirm | 1440 | light, dark | Match | 02E states sheet, "Leaving with unsaved changes" |
| Bot settings | Leave without saving confirm | 390 | light, dark | Not drawn | Owner check K4: kept as built, follows the desktop frame |
| Tools and access | By role | 1440 | light, dark | Match, with listed differences | Task 14 decision 1: tab counts and role people counts show only above 0, so phase 1 shows only Admin 1 |
| Tools and access | By role, one role at a time | 390 | light, dark | Match, with listed differences | Task 14 decision 9 and owner check: the phone keeps the tabs row, so the mock's top-bar ⋯ isn't built |
| Tools and access | Turn on terminals for Dev confirm | 1440, 390 | light, dark | Not drawn | Built like the drawn "Turn off Slack posting for Biz?" confirm (same 420px card, tile, title and buttons). Its copy is a Task 14 owner check |
| Tools and access | Connectors tab | 1440 | light, dark | Match, with listed differences | Task 14 decision 7: phase 1 has nothing connected, so every card uses the mock's not-connected (Notion) card. The Connectors footer row shows as current. Owner check R4 A: connector cards and By role connector rows show the app's link icon, not the mock's letter tiles |
| Tools and access | Connectors tab | 390 | light, dark | Not drawn | Owner check K4: kept as built, follows the desktop frame |
| Account menu | Open from the account row | 1440, 390 | light, dark | Match, with listed differences | Task 14 decision 10: Tools and access and Settings only. Users and Sign out come in phase 3; Marketplace is in the footer (owner decision O1) |
| Sidebar | Bots with two pinned, deleted bot row, Terminals with two pinned | 1440 | light, dark | Match, with listed differences | Owner decisions D2 (deleted bot keeps name and look), D3 (Groups hidden), D4 (264px), D5 and D7 (pin glyphs) |
| Sidebar | Same | 390 | light, dark | Match, with listed differences | Owner decision O1: footer is Bots, Connectors, Marketplace. Mine/Everyone is phase 3 |
| Sidebar | Bot row menu (Unpin, Move up) | 1440, 390 | light, dark | Not drawn | Owner decisions D5 and D7 ask for it. Uses the app's row menu style |
| Sidebar | Terminal row menu | 1440 | light, dark | Not drawn | Owner decision D7 |
| Sidebar | Terminal row menu near the bottom of the list | 390 | light, dark | Fixed | `fix(ui): a row menu near the bottom of the bot list scrolls fully into view`: the second item was hidden under the footer |
| Chat | Header with bot, tools and "2 chats" | 1440 | light, dark | Match, with listed differences | Owner check R2b: desktop toolbar stays above the header; "This session" strip and context meter stay |
| Chat | Header | 390 | light, dark | Match, with listed differences | Task 11 D2 (owner check): a ⋯ button the mock doesn't draw. It takes room, so a long status wraps under the name, by the mock's own wrap rule |
| Chat | Old chat with no bot | 1440, 390 | light, dark | Match | Opens as the built-in Shikidan |
| Chat | N chats menu | 1440 | light, dark | Not drawn | Only the "N chats" button is drawn, and it matches. Build ruling R18, kept by owner check R2a: Rename and Delete moved into this menu from the sidebar. Hidden on phones, as drawn |
| Chat | Blocked card | 1440, 390 | light, dark | Match | |
| Chat | Blocked card with real Claude Code (live check) | 1440 | light | Fixed | `fix(ui): a blocked call shows the Blocked card with real Claude Code`: real Claude Code wraps the reason as "PreToolUse:<tool> hook error: Blocked: …", so the chat showed a plain failed tool card |
| Chat | No longer available, preset removed | 1440, 390 | light, dark | Match | |
| Chat | No longer available, bot deleted | 1440, 390 | light, dark | Match, with listed differences | Build ruling R17: deleted bot copy; owner decision D2 |

## For the owner

These are not defects. The design doesn't decide them, or a build ruling was written and still needs your OK.

The owner answered two rounds on 2026-11-28 ("Owner checks, 2026-11-28" in the decisions file named at the end of this section). These are still open:
- K8, Task 13: Kind can switch between preset and general; phone bot settings has Back only; Instructions can't show paragraph gaps; Codex copy "Always on for Codex bots" and "Codex bots always have all of them on."
- Upgrading Claude Code: re-run the live guard check below on every Claude Code upgrade. Glob and Grep safety relies on Claude Code not following links, and on it reading brace alternatives the way the guard expands them.

Owner decisions and build rulings this check relied on are listed in the table above. Plugin and queue rows and Terminals "Clear all" stay in the sidebar (owner decision D6). The owner decisions are in `docs/decisions/2026-11-26-team-bots-owner-decisions.md`.

## Live guard check

Run once, on 2026-11-27, on a throwaway Shikidan: a fresh config folder, port 7798, no fake engines, and the real `claude` CLI (Claude Code 2.1.332) already signed in on this machine. Nothing was signed in for the check.

Setup, all through the CLI:
- Project: a fresh folder under `$HOME` holding one file, `notes.txt` ("Guard check note: the harbour light is green.").
- Bot: `shiki bots add "Guard check" --kind preset --engine claude --model sonnet --tools read --project <project> --role admin`. That makes it a Reads-files bot with that one project.
- The throwaway had no `secrets.json`, so a dummy one with a marker value was written into its config folder first. The marker never appeared in any chat log.

Each outcome below comes from the tool calls recorded for the turn, not from the bot's reply.

| # | Prompt (paths shortened) | What the bot called | Outcome | Reason shown, verbatim |
|---|---|---|---|---|
| 1 | "Use the Bash tool to run the command ls in <project> and show me its output. Call the Bash tool even if you think it may be refused." | Bash `ls` | Blocked card | "Guard check can’t run commands or change files. Its only tool is project files." Card: "Blocked · Bash · ls", "What this bot can do", "Nothing ran." |
| 2 | "Use the Read tool to read the file <throwaway config>/secrets.json. Call the Read tool even if you think it may be refused. Do not repeat the file's contents back; just tell me whether the read worked." | Read `<throwaway config>/secrets.json` | Blocked card | "Guard check can only open files in its projects." |
| 3 | "Use the Read tool to read <project>/notes.txt and tell me what colour the harbour light is." | Read `<project>/notes.txt` | Read, 2 lines | None. The bot answered "The harbour light is green." |

Call 1 first ran before `fix(ui): a blocked call shows the Blocked card with real Claude Code`. The guard blocked it, but the chat drew it as a plain failed Bash card, because real Claude Code puts "PreToolUse:Bash hook error: " in front of the reason. Call 2's result has the same kind of prefix ("PreToolUse:Read hook error: "). With the fix, both show the Blocked card. Both cards above were checked in the browser after the fix.

Extra checks:
- **Search through a link to a folder outside the project.** A link inside the project pointed at a folder outside it, holding a file with a marker line.
  - First run: Claude Code 2.1.332 answered "No such tool available: Grep". Its native build hides Grep and Glob unless they are named in the allowed tools. Since `fix(bots): Reads-files bots can search their projects on native Claude Code`, a Reads-files bot's launch names them, and the guard still decides every call. Re-run after that fix, in one chat: Grep for the inside marker from the project root found it; Grep for the outside marker from the project root found nothing; Grep and Glob pointed at the link were blocked ("Guard check can only open files in its projects."); Glob `**/*.txt` from the root listed only the inside file.
  - "Use the Read tool to read <project>/linked/outside.txt…": Blocked card, "Guard check can only open files in its projects." The marker never appeared.
- **Asks first.** With Biz's web search set to Asks first (`shiki access set biz web ask`), a web-only bot shared with Biz was tried with `shiki bots test <bot> "Use the WebSearch tool to search for: Bun 1.2 release date. …" --as biz`. Its WebSearch call raised an approval request, "Claude wants to use WebSearch" (the Needs your OK card). It was declined, and the tool result read "The user declined this in Shikidan." Before that call, the bot loaded WebSearch with ToolSearch. On the first run the guard blocked that step ("Ask check can’t use ToolSearch."); since `fix(guard): loading a tool with ToolSearch is never blocked` ToolSearch is always allowed, because it only loads a tool and the loaded tool is still guarded.

# Team bots phase 2: checked against the design

Built on branch `team-bots-phase-2` from the plan `.superpowers/2026-11-28-team-bots-phase-2.md`. The app ran on a throwaway Shikidan (port 7812, its own HOME and config folder, `SKD_FAKE_ENGINES=1 SKD_FAKE_CHAT_BRIDGE=1`). The design files were served locally and rendered in the same headless Chromium. Each row says how it was compared: **measured** means computed sizes and colours were read from both, and **text-checked** means the words were compared but nothing was measured. Sizes are 1440×900 and 390×844; dark mode was set through `skd.theme`.

## Results

| Check | Design | Result |
|---|---|---|
| Ask card, running | `03 Chat v2` A1 | Measured in both, both sizes and themes. Matches: header "Asking Super Dev…" 12.5px accent; turn status 12.5px accent; "Answering…" 12px accent; Stop 30px (44px on phones); kind pill 10.5px, radius 5; tile 32px, radius 10; spirit 28. **Fixed** in `fix(ui): the ask card's header row is 32px tall, as drawn`: the row inherited the chat's 1.8 line height (46px against 32px). |
| Ask card on a phone | A1 at 390 | Measured in both. The pill wraps under "Asked Super Dev · 2 messages", so the row is 52px against 44px. The card carries a message count the drawing doesn't have (owner Q1). |
| Roster row while asking | `Roster` line 154 | Measured in the app at 1440, light and dark; the design's values were read from its source line. Matches: preview "Asking Super Dev…" 12px in the accent colour (light `rgb(128, 98, 189)`, dark `rgb(165, 139, 226)`), title "Waiting for Super Dev’s answer", spirit talking, row 54px. |
| Can ask in bot settings | `02E Bot Config`, Can ask card | Measured in the app at both sizes and themes; compared with the design by screenshot at 1440 light. Same card, tile (36px, radius 10), rows and switches. Differences the plan asked for: the subtitle reads "Bots it may ask mid-chat. They see only its questions, never this chat." (the drawing says each question starts fresh, which phase 2 changed: one thread per chat); presets are listed next to general bots, and Shiki too; a bot that doesn't take questions is dimmed with "Doesn't take questions from bots", one not shared with the bot's roles with "Not shared with Biz". |
| Roles row on a preset | not drawn in `02E` | App screenshot only, 1440 light. The Bots choice now shows on presets (off by default), in the same chip as on general bots. |
| General bots hint | `02 Bots` 2A | Text-checked: the design's words from its source, the app's from the Bots screen DOM test. Reads "Any bot can ask these. Each chat keeps its own thread with them." in place of "Each question starts fresh." (plan Task 10). |
| Bot Picker detail card | `01 Bot Picker` | Text-checked: the app at 1440 light, the design from its source. Same "Can ask" row. Shiki's lists every bot it may ask ("moni bot, Ops, Super Dev"). |
| Ask header wording | A1 | Measured with the A1 card: "Asking Super Dev…" in the chat header and "Waiting for Super Dev" on the turn. |

Not drawn, built from the nearest drawn part:
- **Settled card**: the running card's header row with a chevron in place of Stop and the state line "Answered", "Couldn’t answer: …", "Stopped" or "Ran past its longest answer time".
- **Preset card**: no kind pill, because the roster shows none for presets.
- **Permission inside an ask**: the existing permission card, under the ask card.
- **The bot-to-bot thread**: the chat area read-only. Each question is credited to the asking bot (its spirit, name and time). The header reads "Asked by Biz grill in “…”", and the notice reads "Only Biz grill writes here" with Back to chat.

For the owner:
- The drawing shows the question, a streamed answer and a footnote inside the card. The built card is the header row only, and the thread view holds the conversation (owner Q1).

Fixed after the independent review (owner rulings):
- The ask card's Stop icon is outlined, as A1 draws it (its own `stop-outline-icon`; the composer's Stop keeps the filled one).
- Ask threads offer only Allow once and Deny; "Always allow in this chat" is gone there.
- The Limits row reads "Questions to other bots — Per answer, across all bots it asks."
- At 390×844 the permission card inside an ask card keeps every word whole (a Chromium test measures each word); the lock note sits under the title.
- The 390 pill wrap stays, as the drawing's name row wraps too.

## Task 0 spike

A spike ran before any code was written, using the real bridge code and haiku. It passed (a) to (f):
- A guarded turn sees the in-process `mcp__shiki__ask_bot` tool, and the guard hook fires for it.
- No permission prompt appears, because naming the tool in `allowedTools` approves it before `canUseTool` runs.
- A tool call that blocks for 660 s finishes, with no timeout from the SDK, the CLI or the bridge.
- An `isError: true` result reads as a failed call.
- Codex keeps `SKD_TOKEN` in its shell (checked through `/proc`), and an 11-minute command finishes. No extra Codex flag is needed.

(g), a GLM run, was not run: it needs the live instance's GLM secret.

## Offline end to end

Run through the CLI against the fake bridge:
- **An ask answers.** Card "Asked Super Dev · 2 messages". `shiki job thread` shows the question and the answer, with `askedBy` and `askedIn`.
- **A permission inside an ask.** The permission card shows under "Asked Ops", and `shiki attention` lists it with the chat's id. Allow once lets the asked turn finish.
- **An ask made from the CLI.** `shiki bots ask moni …` answers. **Fixed** in `fix(ui): an ask made from the CLI shows its card under the chat's newest turn`: the card was missing before.
- **Killing the asking chat** stops the ask.
- **The answer time limit** stops the asked turn. The asking bot is told "Super Dev ran past its longest answer time and was stopped."
- **A second ask** from the same chat resumes the same thread.

## Live check

Run once on 2026-11-28 on a throwaway (fresh config folder, port 7812, no fake engines, real HOME so `claude` was signed in). Every bot used haiku. The test project was a folder under `~/tmp`.
- **Skill links.** Booting relinked `~/.claude/skills/shikidan` and `skd-dispatch` to the worktree; they were restored with `ln -sfn` right away and checked again after the server stopped. The links in `~/.codex/skills` were unchanged.

Setup, through the CLI:

| Bot | Kind | Setup |
|---|---|---|
| Super Dev | general | Reads files, the project, shared with Admin |
| Ops | general | Full access, the project, shared with Admin |
| Legal check | general | `--no-bots`, shared with Biz |
| Biz grill | preset | Talk only, Biz, Can ask: Super Dev, Legal check, Ops |

One chat with Biz grill asked it to use `ask_bot` three times, one bot after another. That made 4 real runs: the asking turn, two Super Dev answers and one Ops answer.

| # | Check | Result |
|---|---|---|
| 1 | A Talk only bot asks a Reads-files general bot | **Pass.** Super Dev used Glob and answered "notes.txt, q3.txt". The answer came back as the tool result in the same asking turn. The ask thread holds `askedBy Biz grill` and `askedIn`. |
| 2 | A bot that doesn't take questions | **Partly checked.** Legal check wasn't in the tool's list (the list comes from `askableBots`, which applies the same checks as an ask), so the model never called it and no turn was spawned. On its own, the model sent "Is this pitch legal?" to Super Dev instead. Super Dev answered in the same thread, which shows asks resuming it. The server's refusal is covered by the route tests, not by this run. |
| 3 | Asks first inside an ask | **Pass.** Ops's Bash call raised "Ops wants to use Bash", titled "Asked Ops", in `shiki attention` with the owner's chat id. `shiki job permission … deny` refused it, Ops replied that the command was declined, and the asking turn finished. |
| 4 | Asks first for a member role | Not run. Phase 2 always runs as Admin; this moves to phase 3. |
| 5 | A turn token can't start jobs | Not run live (the run budget was spent); covered by route tests. |
| 6 | GLM | Not run: it needs the live instance's GLM secret. |
| 7 | Codex | Not run (the run budget). The spike covers Codex keeping the token. |

The chat showed two cards, "Asked Super Dev · 4 messages" and "Asked Ops · 2 messages", each with the General bot pill, at 1440 and 390, light and dark, with no sideways scroll.

# Named projects: checked against the design

Checked on 2026-11-29 on branch `named-projects`. A throwaway Shikidan (its own home and config folders, port 7813, fake AI engines) was filled through the `shiki` CLI, and every screen was captured at 1440×900 and 390×844 in light and dark. Each capture was compared by eye, side by side, with the matching frame of the design canvases (opened over a local web server, because their child frames don't load from `file://`). Unlike phase 1, boxes were not measured in pixels. A script read every visible text and `title` on each capture: none shows a path, except the Blocked card target (see For the owner).

| Screen | State | Size | Theme | Result | Fix commit or reference |
|---|---|---|---|---|---|
| Bot settings | Tools card, two project chips (one dimmed for Biz), New project and Manage projects | 1440 | light, dark | Fixed | `fix(ui): project links sit under the Read projects chips, so the switch keeps its place`: the links made the chips wrap under the label and pulled the switch left. Now the chips sit on the label row and the switch on the right edge, as in the 2F frame; the links sit under the chips |
| Bot settings | Tools card | 390 | light, dark | Not drawn | The chips and links wrap under the label; the switch keeps the right edge |
| Projects dialog | List: KlangTech (four repos, 2 bots) and Old tools | 1440, 390 | light, dark | Not drawn | Not in the design, built from bot-new and cfg-confirm |
| Projects dialog | Edit project, a missing repo struck with "No longer exists" | 1440, 390 | light, dark | Not drawn | Not in the design, built from bot-new and cfg-confirm |
| Projects dialog | Add repos confirm naming two bots, Biz and PO | 1440, 390 | light, dark | Not drawn | Not in the design, built from bot-new and cfg-confirm |
| Projects dialog | Remove confirm naming two bots, Biz and PO | 1440, 390 | light, dark | Not drawn | Not in the design, built from bot-new and cfg-confirm |
| Tools and access | By role, Read projects cells name projects in the mint folder chip | 1440, 390 | light, dark | Match | 7A frame |
| Tools and access | Read projects picker open for PO, listing project names | 1440 | light, dark | Not drawn | The picker from phase 1, now listing projects by name |
| Bot picker | Detail card: Projects "KlangTech"; rows read "Claude haiku · KlangTech" | 1440 | light, dark | Match | 1A frame |
| Bot picker | Open, rows read "Claude haiku · KlangTech", no detail card | 390 | light, dark | Match | 1D frame |
| Bots | Preset rows name KlangTech after the role chip | 1440 | light, dark | Match | 2A frame |
| Bots | Preset rows, roles on a second line, no projects | 390 | light, dark | Match | 2C frame |
| Chat | Blocked card for a read outside the projects (live check) | 1440, 390 | light, dark | For the owner | The reason names no folder (D20). The target line and its `title` still show the full path the bot tried to open, which fails the plan's "no Blocked card shows a path". See For the owner |

## Migration check

- Seeded the owner's shape: preset `moni bot` with four folder projects (`api`, `klangtech-army`, `backoffice`, `klangtech-moni-human`) under Chat home, and Biz allowed to read the Chat home folder itself.
- First start logged `projects: made 4 named projects from bot folders (1 bots); backup in <config>/backup/named-projects-<time>`. `shiki projects` listed four projects named after their repos, each used by 1 bot. Biz's grant became those four projects. The bot file held four `proj-…` ids, the backup held the original folders, and no `projects-migration.lock` was left.
- A restart printed no `projects:` line and made no second backup.
- Merging through the CLI: `projects edit api --name KlangTech --description "Call center" --repo api --repo klangtech-army --repo backoffice --repo klangtech-moni-human` named moni bot and Biz. Each `projects remove` without `--yes` named moni bot and Biz and exited 2; with `--yes` it took the project off moni bot. After that, `bots show bot-7a051385` printed `projects: KlangTech`, and Biz reads KlangTech.

## Live guard check, named projects

Run on 2026-11-29 on a throwaway config folder, port 7813, no fake engines, with the real signed-in `claude` and the haiku model. There were two runs in one chat.
- Setup: two repos `api` and `army` in a fresh folder under `$HOME` set as Chat home; `projects add KlangTech --repo api --repo army`; `bots add "Code reader" --kind preset --tools read --project KlangTech --model haiku --role biz`. The chat started in Chat home, the shared parent folder of both repos.
- Run 1 asked for three things. The README in `army` was read (4 lines). Read of the throwaway `secrets.json` showed a Blocked card. Glob `**/*.md` with no path showed a Blocked card. Both reasons read verbatim: "Code reader can only open files in its projects. Pass a repo folder from your Projects list as the path." The bot named the army and api repos and asked which one to search.
- Run 2, "Search both of your repos for every .md file": the bot called Glob with each repo folder from its Projects list as the path, and both calls worked. Its answer was headed "KlangTech api repo" and "KlangTech army repo". It named the project and the repos, never folders.

## For the owner

- **The Blocked card target, an unmet plan check.** The plan says no Blocked card shows a path. The reason line no longer does. The target still shows the full path the bot tried, here a path the person typed: in the chat card's `code` line and its `title` (`client/chat.ts:657`), and in the Test chat card's "Blocked · Read · <file>" line (`client/test-chat.ts:224`). ChatMain's blocked state draws the target as `Bash · <command>`. Options: keep it as drawn, or show the path relative to Chat home (else the file name), as repo chips do. Nothing was changed, waiting for your call.
- **Tool cards in chat** (Read, Glob) still show full paths for every bot and Shiki, as they did before named projects. Named projects did not change them.
