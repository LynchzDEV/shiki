# Plugin bot tools, images and sockets: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Shikidan plugins three generic powers the computer plugin needs: bots can see images from tools, plugins can offer bot tools and learn who is asking, and a plugin screen can hold a WebSocket through Shikidan.

**Architecture:** Tool results gain an optional `images` list alongside `text` on every hop (MCP pool → run action → `/api/apps/call` → bridge). Plugin tools become a third grant source in `app-grant.ts`, keyed `plugin:<id>`, run through `createRunAction` into the plugin runtime with a `who` value. Sockets reuse the terminal socket's gate and hand the socket to a plugin method.

**Tech Stack:** Bun, Elysia, TypeScript, zod, `@modelcontextprotocol/sdk`, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-07-bot-computer-design.md`, section "Revision 2", items 1–4. The plugin itself is `docs/superpowers/plans/2026-12-14-computer-plugin.md`.

## Global Constraints

- `bun test` stays offline. Every route change is tested with team mode on (`test/support/team-app.ts`) and off.
- New routes are member-denied in `server/gate.ts` until allowlisted.
- Comments: max 1 line, only for a trap no refactor can express. Decision records / measurements / rationale → commit body or docs/decisions/*.md — NEVER comment blocks.
- Do NOT match the surrounding code's comment density — existing dense files are legacy, not license.
- No `Co-Authored-By` trailers. One commit per task. Never push.
- Run the suite with `bun test`; the whole suite must stay green at each commit.
- Plugin tools need `pluginApi: 3`; `SUPPORTED_PLUGIN_APIS` becomes `[1, 2, 3]`.

## Review Focus

1. An MCP server or plugin returning a huge image (10 MB base64): it must be refused with a text error, not passed to the model. Cap: 5 MB per image, 4 images per result. Test in Task 1.
2. A plugin tool called in an ask turn (bot-to-bot) or by a member whose row is off: the tool must not be granted. Test in Task 2.
3. A plugin tool call when the turn has no person actor (team mode on, `{ kind: 'none' }`): refused with `askAgain` text, plugin never called. Test in Task 2.
4. A socket opened with a turn token, from another origin, or by a signed-out person: refused before the plugin sees it. Test in Task 3.
5. A plugin socket handler that throws: the socket closes with code 1011, the server keeps running. Test in Task 3.
6. A plugin tool that waits longer than 30 s (a person holding control, the wake queue): it must not die at `RPC_TIMEOUT_MS`. `tool:` calls get `PLUGIN_TOOL_TIMEOUT_MS = 600000`. Test in Task 2.
7. A group chat (`root.group !== undefined`): no plugin tool is granted. Test in Task 2.
8. A bot turn calling `POST /api/plugins/:id/call` directly with its turn token, to reach `tool:*`, `people:*` or `vault:*` without a grant: refused 403 for every plugin. Test in Task 2.

---

### Task 1: Images pass through the tool path

**Files:**
- Modify: `server/mcp-pool.ts` (`resultText`, `call`)
- Modify: `server/connectors/run.ts` (`RunAction`, `createRunAction`)
- Modify: `server/routes/apps.ts` (`/api/apps/call` success branch)
- Modify: `server/apps-proxy.ts` (`AppResult`, `appsCall`, `appsServer`)
- Test: `test/mcp-pool.test.ts`, `test/apps-routes.test.ts`, `test/apps-proxy.test.ts`

**Interfaces:**
- Produces, in `server/mcp-pool.ts`: `export type ToolImage = { data: string; mimeType: string }` and `export const MAX_IMAGE_BYTES = 5_000_000`, `export const MAX_IMAGES = 4`. `call()` returns `{ text: string; isError: boolean; images: ToolImage[] }`.
- Produces, in `server/connectors/run.ts`: `export type RunOutput = string | { text: string; images: ToolImage[] }`; `RunAction` returns `Promise<RunOutput>`.
- Produces: `/api/apps/call` answers `{ text, isError, images? }`; `AppResult` gains `images?: ToolImage[]`.

- [ ] **Step 1: Write the failing tests**
  - `mcp-pool.test.ts` › `keeps image blocks beside the text`: a fake server returning `[{type:'text',text:'hi'},{type:'image',data:'iVBO',mimeType:'image/png'}]` gives `images` equal to `[{ data: 'iVBO', mimeType: 'image/png' }]` and `text` without `[image]`.
  - `mcp-pool.test.ts` › `refuses an image over the cap`: an image whose `data.length * 3 / 4 > MAX_IMAGE_BYTES` gives `isError: true`, `images: []`, text containing `too large`.
  - `apps-routes.test.ts` › `returns images from an app action`: a `run` dep returning `{ text: 'ok', images: [img] }` answers 200 with `images: [img]`.
  - `apps-proxy.test.ts` › `appsServer passes images to the engine`: the CallTool handler returns `content` `[{type:'text',text:'ok'},{type:'image',data,mimeType}]`.
- [ ] **Step 2: Run `bun test test/mcp-pool.test.ts test/apps-routes.test.ts test/apps-proxy.test.ts`** — the four new tests FAIL.
- [ ] **Step 3: Implement.** `resultText` keeps ignoring non-text blocks (no `[image]` placeholder when the block is a valid image); a new `resultImages(content): ToolImage[] | 'too-large'` collects them. The route passes `images` through only when non-empty; `redactProviderText` still applies to `text` only. `appsServer` appends one `{ type: 'image', data, mimeType }` block per image.
- [ ] **Step 4: Run `bun test`** — all PASS.
- [ ] **Step 5: Commit** `feat(apps): images from a tool reach the bot instead of turning into text`

### Task 2: Plugins offer bot tools and learn who is asking

**Files:**
- Modify: `server/plugins/manifest.ts` (schema, `PluginManifest.tools`, `SUPPORTED_PLUGIN_APIS`)
- Modify: `server/plugins/runtime-trusted.ts` (`ServerContext.who`, `call(method, params, who?)`)
- Modify: `server/plugins/runtime-isolated.ts` (`call` accepts and forwards `who` in the RPC params as `{ params, who }`)
- Modify: `server/routes/plugins.ts` (`/api/plugins/:id/call` passes `who` from `principalOf`)
- Modify: `server/app-grant.ts` (`GrantPlugin`, `GrantInput.plugins`, `pluginTools`)
- Modify: `server/tool-policy.ts` (`APP_ROW` and `AppRow` accept `plugin:<id>`)
- Modify: `server/connectors/actor.ts` (`callerFor`: `plugin:` apps need a person actor)
- Modify: `server/connectors/run.ts` (`plugin:` prefix → plugin runtime)
- Modify: wherever `appGrantFor` is called (find with `grep -rn appGrantFor server`) to pass installed, enabled plugins with tools
- Test: `test/plugin-manifest.test.ts`, `test/app-grant.test.ts`, `test/plugin-runtime-trusted.test.ts`, `test/plugins-routes.test.ts`, `test/apps-routes.test.ts`

**Interfaces:**
- Consumes: `RunOutput`, `ToolImage` (Task 1).
- Produces, in `server/plugins/manifest.ts`: `export type PluginTool = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean; engines?: Array<'claude' | 'glm'> }` (absent `engines` means every bridged engine); `PluginManifest.tools?: PluginTool[]`; tool `name` matches `/^[a-z][a-z0-9_]{0,39}$/`, at most 40 tools, `tools` needs `pluginApi: 3`.
- Produces, in `server/plugins/runtime-trusted.ts`: `export type Who = { userId: string | null; role: Role; team: boolean; via: 'screen' | 'cli' | 'bot' }`; `ServerContext.who: Who`; `TrustedRuntime.call(method, params, who?: Who)`.
- Produces, in `server/app-grant.ts`: `export type GrantPlugin = { id: string; name: string; tools: PluginTool[] }`; `GrantInput.plugins: GrantPlugin[]`. Granted plugin tools have `app: 'plugin:<id>'`, `action: <tool name>`, `short` from `mcpToolNames('p-' + id, names)`.
- Produces: a bot turn calls the plugin method `tool:<name>` with `params = input` and `who = { userId: <actor id or null>, role: <actor's role>, team, via: 'bot' }`. A result `{ text, images }` or a string is passed through as `RunOutput`.

- [ ] **Step 1: Write the failing tests**
  - `plugin-manifest.test.ts` › `accepts tools with pluginApi 3` and › `refuses tools under pluginApi 2` (error `tools needs pluginApi 3`) and › `refuses a tool name with capitals`.
  - `app-grant.test.ts` › `grants plugin tools to an admin bot that ticked the plugin`: bot `apps: ['plugin:computer']`, role admin → tools named `mcp__shiki_apps__p-computer_screenshot` etc., decision `allow`.
  - `app-grant.test.ts` › `member row off grants nothing` and › `member row ask makes every plugin tool ask`.
  - `app-grant.test.ts` › `drops non-read-only plugin tools in an ask turn`.
  - `app-grant.test.ts` › `a Codex bot gets no plugin tools` and › `a GLM bot gets no tool whose engines list is ["claude"]`.
  - `apps-routes.test.ts` › `a plugin tool runs with the actor as who` (team mode on, one-bot chat: plugin receives `who.userId === <owner id>`, `via: 'bot'`) and › `a plugin tool with no person actor is refused` (plugin never called).
  - `app-grant.test.ts` › `a group chat gets no plugin tools` (add `groupChat: boolean` to `GrantInput`; the caller sets it from the chat root).
  - `plugin-runtime-trusted.test.ts` › `a tool: call outlives the 30 s screen timeout` (inject `rpcTimeoutMs: 20`, `toolTimeoutMs: 200`, a 100 ms tool resolves).
  - `plugins-routes.test.ts` › `a turn token can't call any plugin directly` (403, replaces today's ClickUp-only rule) and › `the screen and CLI can't call tool: methods` (403 `Bot tools run only inside a bot turn.`).
  - `plugins-routes.test.ts` › `a screen call carries who` (team on: member session → `who.role === 'biz'`, `via: 'screen'`; CLI token → `via: 'cli'`; team off → `team: false`).
- [ ] **Step 2: Run `bun test test/plugin-manifest.test.ts test/app-grant.test.ts test/apps-routes.test.ts test/plugins-routes.test.ts`** — new tests FAIL.
- [ ] **Step 3: Implement.** `pluginTools` mirrors `serverTools` (same decision rules, same ask-turn drop). `effectiveApps` counts `plugin:<id>` as usable when the plugin is installed and enabled; admin access is `{ read: 'allowed', write: 'allowed' }`, members use `memberAccess` with row `plugin:<id>` (default off). `createRunAction` dispatches `plugin:` to the runtime pool's `call('tool:' + action, input, who)` and throws `FencedError` on `{ ok: false }`. Text from a plugin goes through `externalText('plugin:' + id, action, text)` like MCP text.
- [ ] **Step 4: Run `bun test`** — all PASS.
- [ ] **Step 5: Commit** `feat(plugins): a plugin can offer bot tools, and every plugin call says who is asking`

### Task 3: A plugin screen can hold a WebSocket through Shikidan

**Files:**
- Create: `server/routes/plugin-sockets.ts`
- Modify: `server/index.ts` (mount it next to the terminal socket)
- Modify: `server/gate.ts` (member allowlist row for `/ws/plugin/`)
- Modify: `server/plugins/runtime-trusted.ts` (load an optional `default.sockets` export)
- Test: `test/plugin-sockets.test.ts`

**Interfaces:**
- Consumes: `Who` (Task 2).
- Produces, the plugin side contract: a trusted plugin's server module may export `default.sockets: Record<string, SocketHandler>` where `type SocketHandler = (peer: SocketPeer, who: Who, ctx: ServerContext) => SocketSession | Promise<SocketSession>`, `type SocketPeer = { send(data: string | Uint8Array): void; close(code?: number, reason?: string): void }`, `type SocketSession = { message(data: string | Uint8Array): void; close(): void }`. Export these types from `server/plugins/runtime-trusted.ts`.
- Produces: route `WS /ws/plugin/:id/:name`, `:name` matching `/^[a-z][a-z0-9-]{0,39}$/`.

- [ ] **Step 1: Write the failing tests** in `test/plugin-sockets.test.ts`, with a fake trusted plugin whose `sockets.echo` echoes and records `who`:
  - `echoes through the plugin socket` (team off).
  - `passes who for a signed-in member` (team on).
  - `refuses a turn token` (403, plugin never opened), `refuses another origin` (403), `refuses a signed-out request` (401).
  - `closes with 1011 when the handler throws`.
  - `closes with 4404 for an unknown plugin, a disabled plugin or an unknown socket name`.
- [ ] **Step 2: Run `bun test test/plugin-sockets.test.ts`** — FAIL (route missing).
- [ ] **Step 3: Implement** `pluginSockets()` modelled on `terminalSocket` in `server/routes/terminals.ts`: `gateSocket`, `sentTurnToken`, `sameOrigin` in `beforeHandle`; `open` resolves the handler and stores the session per socket; `message` forwards; `close` calls `session.close()`. Isolated plugins get 4404 (sockets are trusted-only in this version).
- [ ] **Step 4: Run `bun test`** — all PASS.
- [ ] **Step 5: Commit** `feat(plugins): a plugin screen can hold a live connection through Shikidan`

### Task 4: Docs and CLI line

**Files:**
- Modify: `docs/SPEC.md` (plugins section: `tools`, `who`, `sockets`, pluginApi 3)
- Modify: `man/shiki.1` (`shiki plugin call` now says calls carry who is asking)
- Modify: the plugin SDK guide reference if `docs/` holds one (`grep -rln definePlugin docs`)

- [ ] **Step 1:** Write the three additions, one short paragraph each.
- [ ] **Step 2: Run `bun test`** — PASS (doc tests, if any, still green).
- [ ] **Step 3: Commit** `docs: plugin tools, who is asking and plugin sockets`
