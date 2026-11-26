# Team Bots Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every chat is a chat with a bot: bot store, per-role Tools and access, a PreToolUse guard in the chat bridge, the bot roster, bot picker, Bots screen, bot settings with Test chat, and the Tools and access screen, built 1:1 with the Claude Design handoff.

**Architecture:** Bots are JSON records in `~/.config/shikidan/bots/`; a chat root records its `bot`. The server resolves the bot on every turn and fills engine, model, project and instructions from it. Effective tools = role policy ∩ bot switches; for anything below Full access the bridge gets a `toolGuard` and installs a `PreToolUse` hook that denies by default. Phase 1 has one user, the admin (`PHASE1_ROLE = 'admin'`); phase 3 replaces that constant with the signed-in role.

**Tech Stack:** Bun, Elysia, zod, `@anthropic-ai/claude-agent-sdk` 0.3.285, plain TypeScript client bundled on demand, `public/quiet.css`, jsdom for DOM tests.

**Spec:** `docs/superpowers/specs/2026-11-26-team-bots-design.md` (Decisions → Concepts, Tools and access, Phase 1). UI source of truth: `docs/design/team-bots/` (read its `README.md` first).

## Global Constraints

- Gold rule: every screen matches `docs/design/team-bots/` 1:1 (layout, sizes, colours, radii, shadows, copy, states) at 1440 and 390, light and dark. No element dropped, moved or restyled without the owner's OK.
- Parts needing later phases render in the design's own empty or Off state: roster Groups section empty; connector and MCP rows Off and locked; Connectors and MCP tabs in their "nothing connected yet" state.
- Only AIs signed in on the server are listed anywhere. GLM is not shown unless `zaiAuthToken` is set.
- Full access (`edit`) is admin only. Codex bots are always Full access.
- Dev `terminal` is a policy switch, default `off`; turning it on shows a confirm that a Dev terminal can read everything on this machine. Terminal routes check it in phase 1 (always passes for the phase 1 admin); phase 3 feeds in the signed-in role.
- Old chats with no `bot` field behave exactly as today and belong to the built-in `shikidan` bot.
- Every feature ships with a `shiki` command and a `man/shiki.1` line in the same commit.
- Never test against port 7777 or `~/.config/shikidan`. Throwaway: `SKD_CONFIG_DIR=$(mktemp -d) SKD_PORT=7790 SKD_FAKE_ENGINES=1 bun server/index.ts`.
- Comments: max 1 line, only for a trap no refactor can express. Decision records / measurements / rationale → commit body or docs/decisions/*.md — NEVER comment blocks.
- Do NOT match the surrounding code's comment density — existing dense files are legacy, not license.
- Commit messages: conventional (`feat:`, `fix:`, `test:`), no Co-Authored-By trailer. Commit on `main` (trunk based), never push.

## Review Focus

1. A bot is deleted or its preset is unshared while a chat with it is open: the next reply must be refused with "This bot is no longer available", never run on Full access. (Task 5 test `reply to a chat whose bot was deleted is refused`.)
2. A Reads-files bot reads through a symlink or `..` that points outside its projects, or reads `~/.config/shikidan/secrets.json` by absolute path: denied. (Task 3 tests `symlink escaping a project is denied`, `dotdot escaping is denied`.)
3. A client sends `engine: 'codex'`, `permissionMode: 'bypass'` or `edit: true` with a limited bot: ignored; the bot's own values win. (Task 5 test `body engine, edit and permissionMode are ignored for a bot chat`.)
4. An "always allow" click inside a limited bot's chat must not widen its tools on later turns. (Task 5 test `allowRules are not passed for a guarded bot`.)
5. Creating or editing a bot with an AI that is not signed in, or Codex without Full access: rejected with a clear message. (Task 6 tests `engine not signed in is rejected`, `codex bot needs edit`.)

---

## File map

| File | Responsibility |
|---|---|
| `server/bots.ts` (new) | Bot schema, built-in Shikidan bot, store, `resolveBot` |
| `server/tool-policy.ts` (new) | Roles, tools, role policy store, `effectiveTools`, `powerTag` |
| `server/tool-guard.ts` (new) | `toolGuardFor`, `decideTool` (pure decision, path confinement) |
| `server/chat-bridge-core.ts` | `BridgeLaunch.toolGuard`, PreToolUse hook in `launchOptions` |
| `server/jobs-engine-iface.ts` | pass `toolGuard` into the launch |
| `server/jobs.ts`, `server/routes/jobs.ts` | chat by bot, per-turn bot check, guarded-bot env and mode, `ephemeral` records |
| `server/chat-reports.ts` | project memory filtered by bot |
| `server/providers.ts` | `signedIn` on each provider |
| `server/routes/bots.ts` (new) | `/api/bots*`, `/api/policy`, `/api/bots/test` |
| `cli/commands/bots.ts` (new), `man/shiki.1` | `shiki bots …`, `shiki policy …` |
| `client/spirit.ts` (new) | `<shiki-spirit>` element |
| `client/roster.ts` (new), `client/sidebar.ts` | bot roster replaces the chat list |
| `client/bot-picker.ts` (new), `client/shell-composer.ts` | bot chip and picker replace engine/model/permission chips |
| `client/chat-view.ts`, `client/chat.ts` | bot header, turn avatars, tool cards, Blocked card, No longer available |
| `client/bots-screen.ts` (new) | Bots screen and "make from preset" dialog |
| `client/bot-config.ts` (new), `client/test-chat.ts` (new) | bot settings page and Test chat |
| `client/tools-access.ts` (new) | Tools and access screen |
| `client/shell.ts`, `server/views/shell.ts`, `public/quiet.css`, `client/shared.ts` | screens, markup, styles, 900px layout rule |

---

### Task 1: Bot store and the built-in Shikidan bot

**Files:**
- Create: `server/bots.ts`
- Test: `test/bots.test.ts`

**Interfaces:**
- Consumes: `configDir()` (`server/secrets.ts`), `atomicJson` and `identifier` as used in `server/agent-connections.ts:77-105`.
- Produces:
  - `type Role = 'admin' | 'biz' | 'po' | 'dev'` (re-exported from Task 2's file is fine; define here if Task 2 imports it)
  - `botSchema` (zod), `type Bot = z.infer<typeof botSchema>` with fields `id, name, description, kind ('preset'|'general'|'personal'), ownerId, presetId (string|null), look {kind, palette}, engine, model (string|null), allowedModels string[], instructions, starters string[], tools {read, edit, web: boolean}, projects string[], roles Role[], canAsk string[], limits`
  - `SHIKIDAN_BOT_ID = 'shikidan'`, `SHIKIDAN_BOT: Bot`
  - `createBotStore(base?: string): { get(id: string): Promise<Bot | null>; list(): Promise<Bot[]>; save(input: unknown): Promise<Bot>; remove(id: string): Promise<void> }`
  - `type ResolvedBot = Bot & { preset: Bot | null }`; `resolveBot(store, id: string): Promise<ResolvedBot | { unavailable: string }>`

Values pinned by the spec and the handoff: `look.kind` ∈ `mochi, kitsune, kumo, ofuda, hoshi, tama`; `look.palette` ∈ `sakura, lilac, sky, mint, peach, paper`; `description` ≤ 80 chars; `instructions` ≤ 4000; `starters` ≤ 4; `limits` has exactly the fields shown in the Limits section of `docs/design/team-bots/BotConfig.dc.html` (`renderVals`). `SHIKIDAN_BOT`: name `Shikidan`, kind `preset`, roles `['admin']`, tools all `true`, engine `claude`, model `null`, instructions `''` (today's `CHAT_RULES` already apply to every chat), look `{ kind: 'mochi', palette: 'lilac' }`.

- [ ] **Step 1: Write the failing tests** in `test/bots.test.ts` (temp `SKD_CONFIG_DIR` per test, like `test/chat-routes.test.ts`):
  - `list includes the built-in Shikidan bot first`: `(await store.list())[0].id === 'shikidan'`.
  - `the Shikidan bot cannot be saved over or removed`: `save({...SHIKIDAN_BOT})` and `remove('shikidan')` both reject with `/built-in/`.
  - `save round-trips a preset and rejects a 81-char description`.
  - `a personal bot resolves its preset's tools and projects`: preset tools `{read:true, edit:false, web:true}`, personal bot saved with `{read:false, edit:true, web:false}` → `resolveBot` returns tools and projects equal to the preset's.
  - `a personal bot whose preset was removed is unavailable`: `resolveBot` returns `{ unavailable: 'This bot is no longer available' }`.
  - `an unknown id is unavailable` with the same message.
- [ ] **Step 2: Run** `bun test test/bots.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement `server/bots.ts`** following `createConnectionStore`'s file layout (`bots/<id>.json`, dir mode `0o700`, `atomicJson`).
- [ ] **Step 4: Run** `bun test test/bots.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(bots): bot store with the built-in Shikidan bot`.

### Task 2: Role policy and effective tools

**Files:**
- Create: `server/tool-policy.ts`
- Test: `test/tool-policy.test.ts`

**Interfaces:**
- Consumes: `Bot`, `ResolvedBot`, `Role` (Task 1).
- Produces:
  - `ROLES = ['admin','biz','po','dev'] as const`
  - `type Access = 'allowed' | 'ask' | 'off'`
  - `BOT_TOOLS = ['read','edit','web'] as const`; `LATER_TOOLS = ['slack','drive','clickup','github','mcp'] as const`
  - `type Policy = Record<'biz'|'po'|'dev', { read: Access; edit: Access; web: Access; readProjects: string[] }> & { dev: { terminal: Access } }`
  - `DEFAULT_POLICY: Policy` = biz and po `{ read:'allowed', edit:'off', web:'allowed', readProjects:[] }`, dev the same plus `terminal:'off'`
  - `readPolicy(base?): Promise<Policy>`; `setAccess(role: Role, tool: string, access: Access, base?): Promise<Policy>`; `setReadProjects(role, projects: string[], base?)`
  - `class PolicyError extends Error`
  - `type EffectiveTools = { read: Access; edit: Access; web: Access }`
  - `effectiveTools(bot: ResolvedBot, role: Role, policy: Policy): EffectiveTools`
  - `effectiveProjects(bot: ResolvedBot, role: Role, policy: Policy): string[]`
  - `powerTag(tools: EffectiveTools): 'talk' | 'read' | 'full'`
  - `mayOpenTerminal(role: Role, policy: Policy): boolean` → admin always; dev only when `terminal === 'allowed'`; biz and po never
- Stored at `<configDir>/tool-policy.json`.

- [ ] **Step 1: Write the failing tests:**
  - `admin gets the bot's switches as allowed or off`.
  - `a role's off beats a bot's on`: biz `web:'off'`, bot web on → `web === 'off'`.
  - `ask passes through`: biz `read:'ask'`, bot read on → `read === 'ask'`.
  - `edit cannot be set above off for biz, po or dev`: `setAccess('dev','edit','allowed')` rejects with `PolicyError`.
  - `terminal exists only for dev`: `setAccess('biz','terminal','allowed')` rejects; `setAccess('dev','terminal','allowed')` resolves.
  - `later tools stay off`: `setAccess('po','slack','allowed')` rejects.
  - `admin policy cannot be changed`: `setAccess('admin','read','off')` rejects.
  - `effectiveProjects for a member is the bot's projects within the role's readProjects`.
  - `powerTag`: `{read:'off',edit:'off',web:'allowed'}` → `talk`; read on → `read`; edit on → `full`.
  - `only admin, and dev when terminal is allowed, may open terminals`.
- [ ] **Step 2: Run** `bun test test/tool-policy.test.ts` → FAIL.
- [ ] **Step 3: Implement `server/tool-policy.ts`.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(bots): per-role tool policy and effective tools`.

### Task 3: Tool guard decision

**Files:**
- Create: `server/tool-guard.ts`
- Test: `test/tool-guard.test.ts`

**Interfaces:**
- Consumes: `EffectiveTools`, `effectiveTools`, `effectiveProjects`, `powerTag`, `Policy`, `Role` (Task 2); `ResolvedBot` (Task 1).
- Produces:
  - `type ToolGuard = { botName: string; tools: EffectiveTools; projects: string[] }`
  - `type GuardDecision = { decision: 'allow' } | { decision: 'ask' } | { decision: 'deny'; reason: string }`
  - `toolGuardFor(bot: ResolvedBot, role: Role, policy: Policy): ToolGuard | null` → `null` only when the role is `admin` and `powerTag` is `full` (today's behaviour).
  - `decideTool(guard: ToolGuard, toolName: string, input: unknown): Promise<GuardDecision>`

Tool mapping (anything not listed → deny):

| SDK tool | Needs |
|---|---|
| `Read`, `Grep`, `Glob`, `LS`, `NotebookRead` | `read`, and every path argument (`file_path`, `path`, `notebook_path`; Glob/Grep default to cwd when absent) inside `projects` after `realpath` |
| `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, `BashOutput`, `KillShell`, `Task`, `Agent`, any `mcp__*` | `edit` |
| `WebSearch`, `WebFetch` | `web` |
| `TodoWrite`, `ExitPlanMode` | always allowed |

`ask` access → `{ decision: 'ask' }`. Every deny `reason` starts with the exact prefix `Blocked: ` (the client keys on it); the rest of the text uses the Blocked card copy in `docs/design/team-bots/ChatMain.dc.html`, naming the tool and `botName`. Path confinement: same rule as `workspaceFile()` in `server/agent-bridge.ts:18` (realpath of the target, or of its parent for a missing file, must equal a project root or start with root + `/`).

- [ ] **Step 1: Write the failing tests** (temp project dir plus a sibling "secret" dir with a file):
  - `Bash is denied without edit` → deny, reason starts with `Blocked: `.
  - `Read inside a project is allowed`.
  - `Read outside every project is denied` (absolute path to the secret file).
  - `symlink escaping a project is denied` (symlink inside the project → secret dir).
  - `dotdot escaping is denied` (`<project>/../secret/file`).
  - `Read with read:'ask' asks`.
  - `Task and mcp__x__y are denied without edit`; allowed with edit.
  - `WebFetch follows web`.
  - `an unknown tool is denied`.
  - `toolGuardFor returns null for an admin Full access bot and a guard for a Reads-files bot`.
- [ ] **Step 2: Run** `bun test test/tool-guard.test.ts` → FAIL.
- [ ] **Step 3: Implement `server/tool-guard.ts`.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(bots): tool guard decides every tool call for limited bots`.

### Task 4: Install the guard in the chat bridge

**Files:**
- Modify: `server/chat-bridge-core.ts:26-38` (`BridgeLaunch`), `:229-245` (`launchOptions`)
- Modify: `server/jobs-engine-iface.ts:76-101` (`chatBridgeSpawn`), `EngineResolverParams` (add `toolGuard?: ToolGuard | null`)
- Test: `test/chat-bridge.test.ts`

**Interfaces:**
- Consumes: `ToolGuard`, `decideTool` (Task 3). SDK types `HookCallbackMatcher`, `PreToolUseHookInput`, `PreToolUseHookSpecificOutput` (`node_modules/@anthropic-ai/claude-agent-sdk`).
- Produces: `BridgeLaunch.toolGuard: ToolGuard | null`. When non-null, `launchOptions` adds `hooks: { PreToolUse: [{ hooks: [guardHook] }] }` where `guardHook` maps `decideTool` to `{ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' | 'ask' | 'deny', permissionDecisionReason } }`. `ask` lands in the existing `canUseTool` permission flow.

- [ ] **Step 1: Write the failing tests** using the existing fake-query pattern in `test/chat-bridge.test.ts`:
  - `a guarded launch registers a PreToolUse hook and denies Bash` (call the captured hook with `{ hook_event_name:'PreToolUse', tool_name:'Bash', tool_input:{command:'ls'}, tool_use_id:'t1' }` → `permissionDecision === 'deny'`, reason starts `Blocked: `).
  - `an unguarded launch has no hooks` (`options.hooks === undefined`).
  - `a guarded ask returns permissionDecision ask`.
- [ ] **Step 2: Run** `bun test test/chat-bridge.test.ts` → the new tests FAIL.
- [ ] **Step 3: Implement** the field, the hook and the pass-through (`chatBridgeSpawn` sets `toolGuard: params.toolGuard ?? null`).
- [ ] **Step 4: Run** `bun test test/chat-bridge.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat(bots): enforce bot tools with a PreToolUse hook in the chat bridge`.

### Task 5: Chats run with a bot

**Files:**
- Modify: `server/jobs.ts` (`JobRecord` + `CreateJobParams`: add `bot?: string`, `ephemeral?: true`; `chatSpawnContext` `:703-717`; `chatSpawnEnv` `:719-726`; memory call site)
- Modify: `server/routes/jobs.ts` (`POST /api/jobs` `:407`, `chatRootFields` `:237`, `POST /api/jobs/:id/reply` `:579`, list `:480`)
- Modify: `server/chat-reports.ts:112` (`projectMemory` gains `bot: string`)
- Test: `test/jobs-routes.test.ts`, `test/chat-reports.test.ts`

**Interfaces:**
- Consumes: `createBotStore`, `resolveBot`, `SHIKIDAN_BOT_ID` (Task 1); `readPolicy`, `effectiveTools`, `effectiveProjects` (Task 2); `toolGuardFor` (Task 3); `EngineResolverParams.toolGuard` (Task 4).
- Produces:
  - `PHASE1_ROLE: Role = 'admin'` exported from `server/bots.ts` (phase 3 replaces its uses).
  - `POST /api/jobs` with `purpose:'chat'` accepts `bot` (string). With `bot`, `engine` is not required; engine, model, `edit` (= effective `edit !== 'off'`), project (first effective project, else chat home) come from the bot; body `engine`, `model`, `edit`, `permissionMode` are ignored. Without `bot`, the chat uses `shikidan` and behaves exactly as today.
  - Chat root records `bot`. Every turn resolves `root.bot ?? 'shikidan'`; `{ unavailable }` → `409 { error: 'This bot is no longer available' }`.
  - Guarded bots (`toolGuardFor` non-null): `permissionMode` pinned to `ask`, `allowRules` not passed, no `SKD_*` token env, bot `instructions` appended to `coreRules` after a `## This bot` heading.
  - `ephemeral` records are excluded from `GET /api/jobs`, history and project memory.
  - Server records the last-used bot: `<configDir>/bot-recents.json` `{ admin: { lastBotId, recent: string[] (max 4, newest first) } }`.

- [ ] **Step 1: Write the failing tests** in `test/jobs-routes.test.ts`:
  - `a chat started with a bot records it and uses the bot's engine and model`.
  - `body engine, edit and permissionMode are ignored for a bot chat` (send `engine:'codex', edit:true, permissionMode:'bypass'` with a Reads-files claude bot → resolver receives `engine 'claude'`, `edit false`, `permissionMode 'ask'`, non-null `toolGuard`).
  - `allowRules are not passed for a guarded bot` (root with `allowRules:['Bash']` → resolver `allowedTools` undefined).
  - `a guarded bot gets no token in its environment`.
  - `a chat with no bot runs as today` (resolver gets `toolGuard` null and the body's engine).
  - `reply to a chat whose bot was deleted is refused` → 409 and the exact message.
  - `ephemeral chats are not listed`.
  - `starting a chat updates the recent bots, newest first, max 4`.
  - in `test/chat-reports.test.ts`: `project memory only uses chats with the same bot`.
- [ ] **Step 2: Run** `bun test test/jobs-routes.test.ts test/chat-reports.test.ts` → new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test` (whole suite) → PASS.
- [ ] **Step 5: Commit** `feat(bots): every chat runs with a bot resolved on each turn`.

### Task 6: Signed-in AIs, bots API, policy API, Test chat API

**Files:**
- Modify: `server/providers.ts` (`Provider.signedIn: boolean`)
- Create: `server/routes/bots.ts`; register in `server/index.ts` next to `providersRoutes`
- Modify: `server/routes/terminals.ts` (`POST /api/terminals` `:61` and the `/ws/terminal/:id` `beforeHandle` `:204-209` refuse with 403 when `mayOpenTerminal(roleOf(request), policy)` is false; the routes take an optional `roleOf?: (request: Request) => Role` defaulting to `() => PHASE1_ROLE`)
- Test: `test/providers.test.ts` (or the existing providers test), `test/bots-routes.test.ts`, `test/terminals-routes.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3, 5; `readSecrets`, `resolveBinary`, `fakeEnginesEnabled`.
- Produces:
  - `signedIn`: claude/codex → binary installed; glm → `zaiAuthToken` set and the claude binary installed; custom connection → its command installed; all `true` under fake engines.
  - `GET /api/bots` → `{ bots: Array<Bot & { power: 'talk'|'read'|'full'; usable: boolean }>, recent: string[], lastBotId: string | null }`
  - `GET /api/bots/:id`, `POST /api/bots`, `PUT /api/bots/:id`, `DELETE /api/bots/:id` (built-in → 400)
  - `GET /api/policy` → `{ policy: Policy }`; `PUT /api/policy` `{ role, tool, access }` or `{ role, readProjects }` → `{ policy }`; `PolicyError` → 400 with its message
  - `POST /api/bots/test` `{ draft: unknown, message: string, chat?: string }` → `{ id }` of an `ephemeral` chat job running the draft with its guard (`chat` continues an earlier test turn); `DELETE /api/bots/test/:id` removes the ephemeral thread and its logs
  - Validation on save: engine must be a provider with `signedIn: true`; `engine === 'codex'` requires `tools.edit === true`; a bot with `tools.edit` must have `roles` = `['admin']`; personal bots keep the preset's tools, projects and engine family; `projects` must be folders under `$HOME`.
  - All routes use `requireLocal` like the other route files.

- [ ] **Step 1: Write the failing tests:**
  - providers: `glm is not signed in without zaiAuthToken`.
  - `engine not signed in is rejected` (400, message names the AI).
  - `codex bot needs edit` (400).
  - `a bot with edit can only be shared with admin` (400).
  - `personal bot cannot change its preset's tools` (saved tools equal the preset's).
  - `GET /api/bots lists power tags and the built-in first`.
  - `PUT /api/policy rejects edit for dev` (400, `PolicyError` message).
  - `POST /api/bots/test starts an ephemeral guarded chat and DELETE removes it`.
  - terminals: `terminal routes refuse a role that may not open terminals` (`roleOf: () => 'biz'` → 403; `() => 'dev'` with `terminal:'allowed'` → not 403).
- [ ] **Step 2: Run** `bun test test/bots-routes.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(bots): bots, policy and test chat API; only signed-in AIs are offered`.

### Task 7: CLI and man page

**Files:**
- Create: `cli/commands/bots.ts`; register `botCommands` in `COMMANDS` (`cli/shiki.ts:36`)
- Modify: `man/shiki.1` (new `.TP` entries after the plugin section, same style as `.BI "shiki plugin enable " id`)
- Test: `test/cli-bots.test.ts` (pattern: `test/cli-plugins.test.ts`)

**Interfaces:**
- Consumes: Task 6 routes.
- Produces commands:
  - `shiki bots list` (table: id, name, kind, AI, power, roles)
  - `shiki bots show <id>`
  - `shiki bots add <name> --kind preset|general|personal [--from <presetId>] [--engine <id>] [--model <m>] [--tools read,edit,web] [--project <path>]... [--role <role>]... [--instructions-file <path>]`
  - `shiki bots edit <id>` (same options)
  - `shiki bots remove <id> --yes`
  - `shiki policy show` (matrix: rows tools, columns biz/po/dev)
  - `shiki policy set <role> <tool> <allowed|ask|off>`
  - `--json` prints the server JSON, as other commands do.

- [ ] **Step 1: Write the failing tests** (fake fetch like `cli-plugins.test.ts`): `bots list prints a table`, `bots add sends the expected body`, `bots remove needs --yes`, `policy set posts role, tool and access`, `policy set prints the server's refusal`.
- [ ] **Step 2: Run** `bun test test/cli-bots.test.ts` → FAIL.
- [ ] **Step 3: Implement** with `arg`, `flag`, `stringOpt`, `table`, `keyValue` as in `cli/commands/plugins.ts`; add man lines.
- [ ] **Step 4: Run** `bun test test/cli-bots.test.ts && bun run typecheck:cli` → PASS.
- [ ] **Step 5: Commit** `feat(cli): shiki bots and shiki policy`.

### Task 8: Spirit element, tokens and the 900px layout rule

**Files:**
- Create: `client/spirit.ts` (port of `docs/design/team-bots/spirit.js` to TypeScript, same behaviour and attributes)
- Modify: `public/quiet.css` (add the six `--tone-*` variables and four role tints exactly as in the handoff README "Design tokens", light and dark); `client/shared.ts:168` (`PHONE_QUERY` → `'(max-width: 899px)'`) and every `@media (max-width: 600px)` in `public/quiet.css` that pairs with it
- Test: `test/spirit.dom.ts` + wrapper `test/spirit.test.ts` (pattern: `test/sidebar-queue.test.ts` spawns its `.dom.ts`)

**Interfaces:**
- Produces: custom element `shiki-spirit` with attributes `kind`, `palette`, `size`, `state` (`idle|listening|thinking|talking|happy|blocked|sleep`), `track`, `listen`, `shy`, `calm`, `still`; one shared rAF loop, paused off-screen and under `prefers-reduced-motion`; `aria-hidden="true"` set on connect.

- [ ] **Step 1: Read `docs/design/team-bots/spirit.js` in full and review it** (no network calls, no `eval`, no globals beyond the element registration). Note anything removed in the commit body.
- [ ] **Step 2: Write the failing DOM tests:** `registers shiki-spirit`, `renders the requested kind and palette`, `sets aria-hidden`, `does not start the loop under prefers-reduced-motion`.
- [ ] **Step 3: Run** `bun test test/spirit.test.ts` → FAIL.
- [ ] **Step 4: Implement** the port, tokens and breakpoint.
- [ ] **Step 5: Run** `bun test` → PASS (existing phone-shell tests updated only where the breakpoint value itself is asserted).
- [ ] **Step 6: Commit** `feat(ui): shiki-spirit element, bot tones and the 900px phone rule`.

### Task 9: Bot roster sidebar

**Files:**
- Create: `client/roster.ts`
- Modify: `client/sidebar.ts`, `server/views/shell.ts` (sidebar markup), `public/quiet.css`
- Test: `test/roster.dom.ts` + `test/roster.test.ts`

**Interfaces:**
- Consumes: `GET /api/bots`, `GET /api/jobs` (chat roots with `bot`), `<shiki-spirit>`.
- Produces: the roster from `docs/design/team-bots/Roster.dc.html` (desktop 264px, phone first screen): New chat ("bot or group"), sections **Bots**, **Groups** (design empty state), **Terminals** (admin; today's terminals list moves here). One row per bot with chats; a bot's row opens its latest chat; the header's history menu lists its other chats. Chats with no `bot` sit under Shikidan. "No longer available" rows at 70% opacity with the lock badge. Sidebar footer per the design: **Bots** first, then **Connectors** (admin, replaces Marketplace), **All history**, account row.

- [ ] **Step 1: Write the failing DOM tests:** `chats are grouped under their bot`, `chats without a bot sit under Shikidan`, `a bot with an unavailable preset shows the No longer available badge`, `Groups shows its empty state`, `Terminals section lists open terminals`.
- [ ] **Step 2: Run** `bun test test/roster.test.ts` → FAIL.
- [ ] **Step 3: Implement** 1:1 with `Roster.dc.html` (sizes, row heights 54/60px, tile 40px with 34px spirit, selected row tone 14% + `--raised`).
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(ui): bot roster replaces the chat list`.

### Task 10: Bot chip and picker in the composer

**Files:**
- Create: `client/bot-picker.ts`
- Modify: `client/shell-composer.ts` (remove the engine/model/permission chips from the composer), `client/chat.ts:1006` (send `bot` instead of `engine`/`model`/`permissionMode`/`edit`), `server/views/shell.ts`
- Test: `test/bot-picker.dom.ts` + `test/bot-picker.test.ts`

**Interfaces:**
- Consumes: `GET /api/bots` (`recent`, `lastBotId`), Task 5's `POST /api/jobs` with `bot`.
- Produces: per `01 Bot Picker.dc.html` and `Composer.dc.html`: bot chip first (20px spirit, name, power icon, chevron, tone 24% background); popover 340px above the composer with search from 8 bots, groups Recent (3), My bots, Presets for <role>, General bots; rows with power tag (only Full access coloured); hover/focus detail card 290px; footer "Manage bots" and, for admin, "New terminal instead"; recent pills (max 4) under the tagline, hidden below 2 usable bots; New chat opens with `lastBotId` picked and focus in the message box; in an open chat the chip is flat and does not open. Esc closes and returns focus; Enter picks the first match.

- [ ] **Step 1: Write the failing DOM tests:** `new chat preselects the last bot and focuses the message box`, `search filters every group and Enter picks the first match`, `Esc clears the search, then closes and returns focus`, `only Full access tags are coloured`, `starting a chat posts bot and no engine`, `the chip in an open chat does not open`.
- [ ] **Step 2: Run** `bun test test/bot-picker.test.ts` → FAIL.
- [ ] **Step 3: Implement** 1:1.
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(ui): bot chip and picker replace the engine and model chips`.

### Task 11: Chat view for bots

**Files:**
- Modify: `client/chat-view.ts`, `client/chat.ts`, `public/quiet.css`
- Test: `test/chat-view.test.ts`

**Interfaces:**
- Consumes: chat root `bot`, `GET /api/bots/:id`, 409 "This bot is no longer available" from reply.
- Produces, per `03 Chat v2.dc.html` direction B and `ChatMain.dc.html`: header tinted `color-mix(tone 20%, paper)` with 56px spirit tile, name, live status, description, tool chips and "N chats" history menu; turn avatar tiles in the bot's tone; tool cards (tone 15% background, 1px tone 34% border, expandable); the **Blocked** card for any tool result whose text starts with `Blocked: ` (red-bg card, "Blocked" pill, command in JetBrains Mono, reason, "What this bot can do", "Nothing ran."); **No longer available**: composer replaced by the notice with New chat, spirit asleep, chat read-only.

- [ ] **Step 1: Write the failing tests:** `a tool result starting with Blocked: renders the Blocked card with the command`, `a 409 no longer available replaces the composer with the notice`, `the header uses the bot's tone and name`.
- [ ] **Step 2: Run** `bun test test/chat-view.test.ts` → FAIL.
- [ ] **Step 3: Implement** 1:1.
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(ui): bot header, tool cards and Blocked card in chats`.

### Task 12: Bots screen

**Files:**
- Create: `client/bots-screen.ts`
- Modify: `client/shell.ts:6` (add `'bots'` to `screens`), `server/views/shell.ts`, `public/quiet.css`
- Test: `test/bots-screen.dom.ts` + `test/bots-screen.test.ts`

**Interfaces:**
- Consumes: `GET/POST/DELETE /api/bots`.
- Produces, per `02 Bots.dc.html`: header (title, count, search 260px, New bot), admin role filter chips with counts, raised section cards My bots, Presets, General bots, People's bots (admin), row grid `38px | 1.3fr | 190px | 1fr | 190px` with tinted spirit tile, AI line with provider icon, power tag and tool letter tiles, role chips, actions (Use preset / Edit, Chat, ⋯); "Make a bot from a preset" dialog 620px (character, colour, name, instructions, model; tools locked). Delete asks to confirm and names the chats that become unavailable.

- [ ] **Step 1: Write the failing DOM tests:** `sections list bots by kind`, `role filter narrows rows`, `Use preset opens the dialog with tools locked`, `deleting asks to confirm`, `the built-in Shikidan bot has no delete action`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** 1:1.
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(ui): Bots screen`.

### Task 13: Bot settings page with Test chat

**Files:**
- Create: `client/bot-config.ts`, `client/test-chat.ts`
- Modify: `client/shell.ts` (`'bot-config'` screen), `server/views/shell.ts`, `public/quiet.css`
- Test: `test/bot-config.dom.ts` + `test/bot-config.test.ts`

**Interfaces:**
- Consumes: `GET/PUT /api/bots/:id`, `GET /api/providers` (only `signedIn`), `GET /api/policy`, `POST/DELETE /api/bots/test`, `GET /api/jobs/:id/stream`.
- Produces, per `02E Bot Config.dc.html`, `BotConfig.dc.html`, `TestChat.dc.html`: header (back, 52px spirit tile, name, kind and role chips, used-by line, unsaved count, Discard, Save); grid `1fr | 440px`; section tabs with unsaved dots; seven section cards for admins (Identity, Instructions, AI and model, Tools, Who can use it, Can ask, Limits), five for a personal bot; Tools rows disabled with "Off for <Role> in Tools and access"; connector and MCP groups shown Off; Test chat panel ("Test as <role>" / "Testing as you", restart, "Not saved to history. Uses real AI time; connectors run read-only."). Phone: Settings and Test chat tabs, Save pinned. Leaving with unsaved changes asks first.

- [ ] **Step 1: Write the failing DOM tests:** `only signed-in AIs are offered`, `codex forces Full access and admin-only sharing`, `a personal bot shows five sections and locked tools`, `editing marks the section unsaved and Discard restores`, `Test chat posts the draft and restart deletes the test thread`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** 1:1.
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(ui): bot settings page with Test chat`.

### Task 14: Tools and access screen and account menu

**Files:**
- Create: `client/tools-access.ts`
- Modify: `client/shell.ts` (`'tools-access'` screen), `server/views/shell.ts` (account row and menu), `public/quiet.css`
- Test: `test/tools-access.dom.ts` + `test/tools-access.test.ts`

**Interfaces:**
- Consumes: `GET/PUT /api/policy`, `GET /api/bots`.
- Produces, per `07 Tools and Access.dc.html`: By role matrix (rows Read projects, Edit projects and run commands, Terminal, Web search, Slack read/post, Drive, ClickUp, GitHub, MCP servers; columns Admin always / Biz / PO / Dev), cell states Allowed (mint), Asks first (sakura), Off (muted); Read projects cells list projects; cell menu names affected bots; Edit cells for Biz/PO/Dev fixed Off; Terminal only for Dev, turning it on opens a confirm saying a Dev terminal can read everything on this machine (other people's chats, saved secrets, the API token); later-tool rows Off and locked; Connectors and MCP tabs in the design's empty state. Account menu per `05 Admin.dc.html` with team mode off: Tools and access, Marketplace, Settings (Users and Sign out appear in phase 3).

- [ ] **Step 1: Write the failing DOM tests:** `changing a cell puts the policy`, `edit cells for members are locked Off`, `turning on Dev terminal asks to confirm with the warning text`, `later-tool rows are locked Off`, `a refused change shows the server message and keeps the old value`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** 1:1.
- [ ] **Step 4: Run** `bun test` → PASS.
- [ ] **Step 5: Commit** `feat(ui): Tools and access screen and account menu`.

### Task 15: 1:1 check and the live guard check

**Files:**
- Create: `docs/design/team-bots/VERIFY.md` (results table: screen, state, size, theme, match/diff, fix commit)

- [ ] **Step 1: Start a throwaway instance** (`SKD_CONFIG_DIR=$(mktemp -d) SKD_PORT=7790 SKD_FAKE_ENGINES=1 bun server/index.ts`), seed bots and chats through the CLI from Task 7.
- [ ] **Step 2: Screenshot every phase 1 screen and state** (picker open, recent pills, Bots, make-from-preset dialog, Bot Config admin and personal, Test chat, Tools and access with Dev terminal confirm, roster, chat header, Blocked card, No longer available) at 1440×900 and 390×844, light and dark, with Playwright (the repo dependency; Chromium under `~/.cache/ms-playwright`). Open each matching mockup frame in `docs/design/team-bots/*.dc.html` the same way.
- [ ] **Step 3: Compare side by side and fix every difference**, or list it in `VERIFY.md` for the owner when the design itself is unclear.
- [ ] **Step 4: Live guard check (once):** throwaway instance without fake engines, real `claude`; a Reads-files bot with one test project is asked to run `ls` with Bash and to read the throwaway's `secrets.json`. Both show the Blocked card; a file inside the project is read. Record the result in `VERIFY.md`.
- [ ] **Step 5: Run** `bun test && bun run typecheck:studio && bun run typecheck:cli` → PASS.
- [ ] **Step 6: Commit** `test(ui): team bots phase 1 verified against the design`.
