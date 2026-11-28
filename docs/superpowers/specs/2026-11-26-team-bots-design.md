# Team bots: sign-in, roles and bots on top of chat

Status: draft, waiting for owner approval. Date: 2026-11-26. UI source of truth: `docs/design/team-bots/` (Claude Design handoff, start with its `README.md` and `Team Bots Overview.dc.html`).

## Gold rule: the UI follows the design 1:1 (owner)

- Every screen is built pixel-accurate to `docs/design/team-bots/`: layout, sizes, colours, radii, shadows, copy, states, at 1440 and 390, light and dark.
- A screen is done only after a side-by-side check: a screenshot of the built screen next to the matching mockup frame, every listed state included. Code reading is not the check.
- No element is dropped, moved or restyled without the owner's OK. If a phase cannot power part of a screen yet, that part still renders as designed, using the design's own empty or Off state (below); anything else is asked first.

## Summary

- **Every chat is a chat with a bot.** No "Default" chat: today's chat becomes the built-in **Shikidan** bot (full access, admin only). Old chats sit under it.
- The sidebar becomes a **bot roster** for everyone: bots like contacts, each bot's chats under it.
- What a bot may do is set **per role** in **Tools and access** (Allowed / Asks first / Off); each bot switches tools on within that. The server and the engine enforce it.
- Every bot runs on the **AIs signed in on the server**, and only those are shown (GLM no longer appears by default). People never bring their own AI login.
- **Gold rule: the UI follows `docs/design/team-bots/` 1:1.**
- **Sign-in (email + password) and roles** turn on only with **team mode**, which needs the auth plugin. Team mode off: one person, admin, no sign-in.
- Four phases, core first. Each ends with one check that proves it.

```
 sidebar (roster)            chat
 ┌──────────────────┐        ┌────────────────────────────────────────┐
 │ + New chat       │        │ header tinted with the bot's tone      │
 │ Bots             │        │ turns · tool cards · Blocked card      │
 │  (•) Shikidan    │  ───►  │ general bot answer (nested card)       │
 │  (•) Biz grill   │        │ composer: [bot chip ▾] message…        │
 │  (•) Super Dev   │        └────────────────────────────────────────┘
 │ Terminals (admin)│        every tool call checked: role policy ∩ bot switch
 └──────────────────┘
```

## Intent

Make Shikidan the centre of KlangTech's AI-native SDLC (`klangtech/core-sdlc`, `docs/ai-native-sdlc-playbook.md`). Each person signs in, gets a role, and talks to the bots for their part of the lifecycle. General bots made by the admin are the shared knowledge every bot can ask.

This round is a proof of concept with one real user (the owner). Later: teammates only, never outside users.

## Goals

1. Bots with tools the engine enforces per role and per bot, picked in the composer, listed in a roster.
2. A bot can ask a general bot without a shell; "Asks first" tools wait for a person's OK.
3. Sign-in, four roles, owner on every chat; people see only their own bots and chats, admin sees everything.
4. Later: group chats, connectors, MCP servers, test chat, iPhone Duo layout.

## Non-goals (later rounds)

- `intent.md` template, PR into `core-sdlc`, ClickUp card, PO approval and merge.
- Rules about which bot may talk about what (beyond "Can ask" switches).
- General bots with memory across conversations.
- A sandbox for non-admin shells. Instead Dev terminal access is an admin switch, off by default (see Decisions).

## Anti-goals

- A role check that only hides a button. Every limit is enforced by the server or the engine.
- Failing open: if the auth plugin breaks while team mode is on, nobody gets in from the browser.
- People bringing their own AI accounts into Shikidan.

## Constraints (from the code, 2026-11-26)

- **A chat is a job record**, not its own entity: `purpose:'chat'`, `threadRoot===id` (`server/jobs.ts:28-90`), stored in `~/.config/shikidan/jobs.jsonl`, transcript in `logs/<id>.log`. No owner field exists.
- **Chat runs through the Agent SDK bridge** for `claude` and `glm` only (`server/jobs-engine-iface.ts:68-76`, `server/chat-bridge-core.ts:229-245`). `codex` runs `codex exec --dangerously-bypass-approvals-and-sandbox` and cannot enforce a deny list. ACP connections cannot be chat roots.
- **Today's chat tool limits** are a four-tool denylist when `edit===false` (`jobs-engine-iface.ts:89`) plus an always-denied `AskUserQuestion` (`chat-bridge-core.ts:237`). `allowedTools` comes from "always allow" clicks (`jobs.ts:589,715`): it auto-approves, it does not cap.
- **Non-chat jobs (today's agents) skip the bridge.** They run `claude -p` under the owner's `~/.claude` settings, or glm under the worker profile's `bypassPermissions` (`server/worker-profile.ts:28,65-67`). Their only limit is `readOnly`/`toolless`, which becomes `--tools ''` (`jobs.ts:757`, `jobs-engine-iface.ts:118`).
- **Agent SDK evaluation order** is hooks, deny rules, ask rules, permission mode, allow rules, `canUseTool`. A `PreToolUse` hook deny holds even in `bypassPermissions`; a bare `allowedTools` entry like `Read` approves the tool before `canUseTool` runs. [SDK permissions docs](https://code.claude.com/docs/en/agent-sdk/permissions).
- **Read/Grep/Glob take absolute paths.** Without a path check a "read" bot can read `secrets.json`, `jobs.jsonl` and every log. `workspaceFile()` in `server/agent-bridge.ts:18` already does a realpath containment check.
- **One global API token.** Every chat gets the same `SKD_TOKEN` (`server/jobs.ts:719-726`); it can create, reply to, kill and land any job (`server/auth.ts:10-21`). Today's "chat starts an agent" is curl through Bash with that token.
- **Anything with a shell runs as the server's OS user** and can read every file Shikidan can: other users' chats, `secrets.json`, the API token, the owner's SSH keys.
- **Project memory crosses chats.** `projectMemory` (`server/chat-reports.ts:112-122`) copies the last message of every other chat in the same project into a new chat's prompt, whoever owns it.
- **Fake engines skip the SDK.** Under `SKD_FAKE_ENGINES` the bridge replays fixtures (`server/chat-bridge.ts:65-67`), so SDK hooks never run in offline tests.
- **Gate entry points** besides `requireLocal` (`server/auth.ts:40`, attached per route file with `onBeforeHandle`): `/ws/terminal/:id` (own `beforeHandle`), inline checks on `GET /` (`server/index.ts:345`) and the retired-page redirects (`server/index.ts:148`), asset exceptions in `routes/plugins.ts:64` and `routes/queue.ts:144`, studio's `fromBrowser`. Public on purpose: `/api/health`, `/js/*`, `/sw.js`, `public/`.
- **Plugins:** `/api/plugins/:id/call` has no per-user check; plugins cannot add `shiki` commands or a pre-sign-in screen (`cli/shiki.ts:36`). Trusted plugins load in-process (`server/plugins/runtime-trusted.ts:50`); isolated plugins stop after 10 idle minutes and after 3 crashes (`runtime-isolated.ts:23`). First-party plugins live in their own repos (for example `skd-plugin-clickup`).
- **AI accounts:** the owner using their own subscriptions is fine. Serving teammates through one subscription is not ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). Before teammates sign in, the server's Claude connection must be an API key (Console), and the same check applies to Codex and GLM.
- Repo rules (`AGENTS.md`): every feature ships with a `shiki` command and a `man/shiki.1` line in the same change; tests run offline (`bun test`); never test against the real instance on 7777.

## Approaches

| | Shikidan core | Plugin | Team mode off |
|---|---|---|---|
| A | small hidden hooks only | sign-in, roles, bots, Bots screen | exactly today |
| **B (picked)** | bots (reusing chat), roster, policy, gate, sessions | user list, passwords | roster with Shiki (the built-in bot) and your bots |
| C | nothing | bots as Claude agent `.md` files | exactly today |

Owner picked **B, with bots reusing the existing chat**, then approved the Claude Design result (two review rounds): no Default chat, roster for everyone. C was dropped: agent files are machine-wide, have no owner, and a user-made file could grant itself any tool.

## Decisions

**(owner)** marks the owner's decisions, including everything signed off in `docs/design/team-bots/`. Everything else is **(my call)**.

### Concepts

- **Bot** (owner, fields from the handoff README "State and data"): `{ id, name, description, kind, ownerId, presetId, look: { kind, palette }, engine, model, allowedModels, instructions, starters[], tools{}, projects[], roles[], canAsk[], limits }`. Stored in `~/.config/shikidan/bots/<id>.json`, same pattern as `createConnectionStore` (`server/agent-connections.ts:77`). (my call on storage)
- **Kinds** (owner): `preset` (admin-made, offered to `roles`), `general` (admin-made; its roles row starts with a "Bots" choice, ticked by default, stored as `botsCanAsk`, read as true when missing: other bots may ask it once phase 2's ask check reads that field; ticking Biz, PO or Dev also lets those people chat with it directly; Bots only is valid; Bots doesn't change who sees the bot: the admin uses every bot ("Admin always") and Biz, PO and Dev only when ticked; nothing ticked (Bots off, no Biz, PO or Dev, not Full access) is refused with "Pick at least one." by the form and the server, owner check R3 A, 2026-11-28; visibility rule: coordinator ruling pending the owner, review I2), `personal` (made by a person from a preset).
- **Built-in bot, Shiki** (owner, 2026-11-28 evening; replaces the built-in Shikidan bot): a `general` bot that every role can use, full access, the mochi look; it can't be changed or deleted. Its id stays `shikidan`, so chats with no `bot` field (all chats from before team bots), recent lists and saved picks stay with it. Its instructions are the app's own guide, `skills/shikidan/SKILL.md`, read at every turn so they update with the app. Admin turns get `CHAT_RULES` and then the guide; Biz, PO and Dev turns get the guard their role allows, like any bot, and so the guide and the tools line only.
- **Personal bots** (owner): change look, name, instructions, model (from `allowedModels`) and starters; tools are locked to the preset. They point to their preset (`presetId`) and every turn uses the preset's current tools and projects. Preset deleted or unshared: the bot and its chats show "No longer available" and are read-only. (my call on live link)
- **Missing bots fail closed:** a chat whose `bot` id no longer exists is refused, never downgraded to Shiki. The check runs on every turn: reply, resume, fork and agent-report turns. (my call)
- **Engines** (owner: "bots run on the AIs signed in on the server"): a bot's engine and models come only from the AIs connected on the server (`GET /api/providers`). Bots with any limit run on `claude` or `glm`; `codex` bots are always full access, so Codex is offered only where full access is (owner, handoff "Codex bots always edit and run").
- **Only signed-in AIs are shown** (owner, 2026-11-26: "remove GLM as default display"): GLM is no longer displayed by default. Every list of AIs (bot settings' AI and model, picker second lines, the admin's usage meters) shows only AIs signed in on the server; GLM appears once it is connected.
- **Chat record** gains `bot` and `owner`. Missing `owner` means the admin. Old records need no migration. (my call)
- **Roles** (owner): `admin, biz, po, dev`.
- **Look** (owner): the `<shiki-spirit>` element from `docs/design/team-bots/spirit.js` (six characters, six palettes, states), reused after a code review; six bot tones and four role tints mixed from existing tokens (handoff README "Design tokens").

### Tools and access

- **Tools this round** (my call, subset of the handoff's list): `read` (Read projects, with per-role readable projects), `edit` (Edit projects and run commands), `web` (Web search), and the role-only `terminal` (raw terminals, not a bot tool). Slack, Drive, ClickUp, GitHub and MCP servers come in phase 4.
- **Role policy** (owner): `policy[role][tool] = allowed | ask | off`. Admin is always allowed. A bot's effective tools = role policy of the **chat owner's** role ∩ the bot's switches. (my call: owner's role, so an admin's preset shared to Biz runs with Biz limits for a Biz user)
- **Power tags** (owner) are derived for display: no file tools = Talk only, `read` without `edit` = Reads files, `edit` = Full access.
- **Full access is admin only** (owner, handoff): `edit` cannot be set above `off` for Biz, PO or Dev.
- **Dev terminal** (owner, 2026-11-26): `terminal` is a switch in Tools and access, shown for Dev only, **off by default**. Turning it on shows a confirm that says a Dev terminal can read everything on this machine (other people's chats, saved secrets, the API token). Biz and PO never get terminals.
- **Enforcement** (my call): a `PreToolUse` hook in the chat bridge built from the effective tools. Deny by default; `read` confines every path argument to the bot's projects with the `workspaceFile()` check; MCP tools and the subagent tool are denied unless the bot has `edit`. For bots without `edit` the server pins `permissionMode` to `ask` and does not pass `allowRules`, so neither the request body nor an "always allow" click can raise the ceiling. Bots without `edit` get no `SKD_TOKEN`. Terminal routes and the terminal WebSocket check `terminal` for the caller's role.
- **Asks first** (owner): an `ask` tool is allowed only after a person's OK, shown as the "Needs your OK" card. It reuses the existing permission request path (`canUseTool`, `onPermissionRequest` in `server/index.ts:190`).

### Phase 1: bots, roster, picker, bot settings, Tools and access

Screens: `01 Bot Picker`, `02 Bots`, `02E Bot Config` with Test chat, `03 Chat v2` single-bot states (Blocked, No longer available), `07 Tools and Access`, roster sidebar (`Roster.dc.html`), `Bot Characters`, and the layout rule from `08 iPhone Duo` (phone layout below 900px, roster and chat split 50% from 900px).

- Parts that need later phases render exactly as designed in their empty or Off state (gold rule): the roster's Groups section shows its empty state; connector and MCP rows in Tools and access show Off and cannot be changed until phase 4; the Connectors and MCP tabs show the design's "nothing connected yet" state. (my call)
- Test chat (`TestChat.dc.html`) runs the draft bot through the same bridge and hook, is never saved to history, and connectors run read-only, as the design's footer says. (my call: moved into phase 1 so Bot Config matches 1:1)

- Starting a chat sends `bot` only. The server fills engine, model, cwd, tools and instructions from the bot; body values for those fields, and `project`, are ignored. A bot's chat starts in "Auto": the shared parent folder of the bot's still-existing projects for the role, or its one project, and that folder is the chat's project. With no projects, or projects that share only the home folder, it starts in Chat home with no project. Shiki always starts in Chat home. The tool guard's projects always come from the bot, wherever the chat starts. The message box has no project tag: projects are set in bot settings only (owner, 2026-11-28 evening, reverses R1 B). Every bot turn starts with one line naming the bot ("You are Shiki, the built-in guide to Shikidan, talking with its owner." or "You are <name>, a bot in Shikidan, talking with its owner."). Shiki, for Admin, gets `CHAT_RULES` and then its guide. A Full access admin bot, with web on or off, gets `CHAT_RULES` (and the chat's project line and memory) with its instructions appended after them, and the chat environment (`SKD_URL`, the token) those rules use. Any other bot with a tool guard (Talk only, Reads files, or any bot used by a member role) gets only its instructions, one line naming its tools ("Your only tool is project files.", "You can only talk."), a line listing its project folders when it reads files ("Always pass one of them as the path for Read, Grep and Glob.") and the chat's Markdown style rule. A read outside the projects is refused with "Search inside one of your projects: <folders>.", so the bot can correct itself. It never gets `CHAT_RULES` (owner check Q3, 2026-11-28).
- New chat opens with the last-used bot picked and focus in the message box (owner). Recent bots: max 4 per person.
- Project memory only draws from chats with the same owner and bot. (my call)
- CLI: `shiki bots list|show|add|edit|remove`, `shiki policy show|set <role> <tool> <allowed|ask|off>`. Man page lines.
- **Proof, offline:** the hook is a plain function (effective tools, projects, tool call → allow, ask or deny) with tests: Bash denied without `edit`; subagent and MCP tools denied; Read outside projects denied, including via `..` and symlinks; Read inside allowed; `ask` returns ask. Route tests: body `engine`/`permissionMode`/`edit` ignored for a bot; a deleted bot's chat is refused; `edit` cannot be set for Biz/PO/Dev; terminal routes refuse a role whose `terminal` is off.
- **Proof, live (once, by hand):** throwaway instance, real `claude` engine, a Reads-files bot with one test project is told to run `ls` with Bash and to read the throwaway's `secrets.json`. Both show the Blocked card from the hook; a file in the project is read fine.
- **Proof, UI 1:1:** for every phase 1 screen and state, a screenshot of the throwaway instance beside the matching mockup frame at 1440 and 390, light and dark; differences fixed or brought to the owner before the phase is called done.

### Phase 2: asking general bots, Asks first

- The bridge gives bots an in-process tool, `ask_bot(bot, question)`, that calls the server with a token scoped to that chat and to asking only; the server works out the caller's chat, owner and role.
- The server checks the target is a `general` bot in the asking bot's `canAsk` and shared with the owner's role, then runs it fresh **through the chat bridge** with the same hook, under a new purpose (for example `bot-ask`): not a chat root, not in the roster, no project memory. The answer returns through the agent report path (`server/chat-reports.ts:143`) as the nested general-bot card.
- "Needs your OK" card for `ask` tools.
- CLI: `shiki bots ask <bot> "<question>" --chat <id>`. Man page line.
- **Proof:** a Talk-only bot asks a Reads-files general bot "what files are in <project>?" and the answer appears in the chat; asking a bot outside `canAsk` is refused; an `ask` tool waits for OK and runs only after it.

### Phase 3: sign-in, users, team mode, member view

Screens: `04 Sign In`, `05 Admin` (Users, account menu, Mine / Everyone), `06 Member View`.

- **Split** (my call, forced by plugin limits): core owns the sign-in page, the session cookie (`HttpOnly`, `SameSite=Strict`, `Secure` behind Tailscale), `/api/auth/login|logout|me`, sessions, team mode, policy and `shiki users`. The **auth plugin** (`skd-plugin-auth`, own repo, `isolated` runtime) owns the user list and password hashing (`Bun.password`). This repo's tests use a small fake auth plugin.
- **Accounts** (owner): email + password; admin creates users with a generated temporary password; reset password signs the person out everywhere; the last admin cannot be demoted or removed; sessions last 7 days.
- **Team mode** is stored in core (`config.json`, `auth: { on, plugin }`). On: needs the plugin installed and enabled and at least one admin; existing chats and bots become the admin's. Off: only `shiki auth off` or the admin's switch in Users, with a confirm (owner); it works with the plugin down. Disabling, updating or uninstalling the plugin does not switch team mode off: while it is on and the plugin can't answer, the gate stays shut. Both switches are logged in `server/audit-log.ts`. (my call on storage and plugin-down behaviour)
- **Gate:** one function replaces `requireLocal` and covers every entry point in Constraints. Team mode off: today's rule. On: browser needs a session (Tailscale allowlist still applies remotely); the `shiki` CLI token on this machine is admin; Biz, PO, Dev get a default-deny route allowlist shaped like `allowToken` (own chats, bots they may use, own personal bots, `/api/auth/me|logout`, terminals for Dev only when `terminal` is on). Everything else 403, including `/api/plugins/*`, secrets, settings, Studio, Queue. Hidden pages redirect to New chat with "That page is for admins." (owner)
- **Fail closed:** team mode on but the plugin not answering: every browser request gets "sign-in unavailable"; the CLI token still works locally.
- CLI: `shiki auth on|off|status`, `shiki users list|add|role|reset|remove` (hardcoded command over `/api/plugins/<id>/call`, like `cli/commands/clickup.ts`). Man page lines.
- **Proof:** team mode off, today's access tests (`auth.test.ts`, `local-access.test.ts`, `remote-access*.test.ts`, `api-token-auth.test.ts`) pass unchanged. On: no session gives 401; a Biz user cannot read the admin's chat, open a terminal, or call `/api/plugins/*`; a Dev user opens a terminal only after the switch is on; making the fake plugin's calls fail refuses all browser requests while the CLI token works; disabling the plugin leaves the gate shut.

### Phase 4: extras

Group chats, and connectors (Slack, Drive, ClickUp, GitHub) and MCP servers in Tools and access, filling in the UI that phase 1 already renders in its empty or Off state. Planned separately when phase 3 lands.

## Left to the builder

- Exact file layout and names; how the hook is wired into `launchOptions`.
- Session storage format.
- How the roster and composer markup map onto the existing `client/` and `server/views/shell.ts` patterns. The look is not left to the builder: it follows the handoff 1:1.
- Whether role checks cache plugin answers, as long as removing a user or changing a role takes effect within a minute.

## Must verify before relying on it

- That a `PreToolUse` hook also fires for tool calls made by subagents and skills (the design denies the subagent tool for bots without `edit` anyway).
- That `glm` through the bridge honours the same hook (same bridge, different `CLAUDE_CONFIG_DIR`).
- `spirit.js` code review before it ships in the client (it came from a design export).
