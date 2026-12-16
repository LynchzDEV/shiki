# Shikidan 2.0 — Multi-Engine AI Command Center

One continuous chat to the three-engine setup — Claude Code (Anthropic), GLM lane (z.ai coding plan via
an Anthropic-compatible endpoint), Codex CLI (ChatGPT Pro plan) — plus live terminals, a workflow
Studio, and a History of everything that ran. There is no login, no lanes/dispatch/review/settings
tabs, and no terminal-as-transcript mode: those pages were retired in 2.0 in favor of the chat and a
`/js`-served single-page shell. This file is the engineering contract, derived from the code in
`server/`, not from the product narrative in `docs/decisions/system-chat.md` (read that for intent;
read this for mechanics).

## Stack (fixed — do not substitute)

- Runtime: **Bun**, TypeScript executed natively — no build step, no bundler for the server.
- Backend: **Elysia** (`server/index.ts` mounts one `Elysia` app per route module) + `@elysiajs/static`
  for `public/`; websockets via Elysia's built-in `ws` (the terminal bridge only); SSE via a
  hand-rolled `ReadableStream` (`createLogStreamResponse` in `server/routes/jobs.ts`).
- Terminals: `bun-pty` (`spawn`/`IPty`), not `node-pty` directly, even though `node-pty` is still a
  listed dependency.
- No database. JSON / JSONL files under `~/.config/shikidan/` (see **Data**), mode 0700 for
  the directory, 0600 for files.
- No password, no session cookie. Access is gated by request origin (`server/local-access.ts`) plus
  an optional Bearer API token for a scoped subset of endpoints (see **Security model**).
- Frontend: one server-rendered shell (`server/views/shell.ts`) plus browser-side TypeScript islands
  under `client/*.ts`/`.tsx`, transpiled on request by `GET /js/:file` (`Bun.build`, in-memory,
  cached by a hash of every `client/*.{ts,tsx}` file's mtime+size — no `dist/` on disk, no `.js`
  files committed to the repo).
- Tests: `bun test` (68 files under `test/`, see **Tests**).

## Directory layout

```
shiki/
  server/
    index.ts              # Elysia bootstrap: route mounting, retired-page redirects, /js transpiler
    auth.ts                # requireLocal guard + allowToken (Bearer scope) + verifyBearerToken
    local-access.ts        # origin/host checks requireLocal and the terminal WS build on
    secrets.ts             # ~/.config/shikidan/{secrets,config}.json, API token
    workspace.ts           # validateWorkspaceCwd: must resolve under $HOME (+ optional git check)
    engines.ts             # claude/glm/codex definitions, env builders, binary resolution
    jobs.ts                # JobManager: spawn, persist (jobs.jsonl), log tail, worktree land
    jobs-engine-iface.ts   # EngineResolver contract + realEngineResolver (argv/env per engine)
    threads.ts             # job-thread chain assembly (a chat or a reply thread is a list of jobs)
    chat-queue.ts          # <configDir>/chat-queue.json: queued user messages, per chat
    chat-reports.ts        # createChatFlusher: folds queued messages + agent reports into chat turns
    chat-profile.ts        # CHAT_RULES system prompt text + the chat's slim Claude profile
    chat-home.ts           # derives/validates the one folder every chat runs in
    worker-profile.ts      # slim CLAUDE.md/settings.json profile headless jobs spawn under
    workflows.ts           # workflow graph schema (zod) + on-disk revisioned store
    workflow-runner.ts     # executes a workflow graph as a chain of jobs, one node at a time
    workflow-builder.ts    # "describe a workflow in English" designer, backed by a throwaway job
    terminals.ts           # bun-pty sessions + ring buffer + ws bridge for xterm.js
    plans.ts / plan-runner.ts / flow.ts / archive.ts   # the Flow side panel (see below)
    routes/*.ts            # one Elysia sub-app per concern, all mounted from index.ts
  server/views/shell.ts    # the one HTML shell; <script> tags name the client islands
  client/                  # browser islands, TypeScript (+ 2 .tsx files for Studio)
  public/                  # quiet.css, neumo-ui.css, vendor/ (xterm, textmode, anime), fonts, provider svgs
  skills/skd-dispatch/      # orchestration skill shipped with the repo, symlinked into ~/.claude/skills
  docs/
    SPEC.md
    decisions/system-chat.md   # product source of truth for the chat
  package.json
```

## Security model

With team mode off (the default) there is no password and no cookie session. Every request is judged
by where it came from (team mode, which adds sign-in, is described after this list):

- `server/local-access.ts` — `localRequestAllowed(request)`: the `Host` header must resolve to
  `127.0.0.1`, `localhost`, or `[::1]`; if an `Origin` header is present it must match that host; if
  `Sec-Fetch-Site` is present it must be `same-origin`/`none`, unless the request is a top-level page
  navigation (`GET`, `sec-fetch-mode: navigate`, `sec-fetch-dest: document`, and not under `/api/` or
  `/ws/`) — this is what lets a human open `http://127.0.0.1:7777/` directly.
- `server/auth.ts` — `requireLocal(ctx)`: the guard every `/api/*` Elysia sub-app registers via
  `.onBeforeHandle(requireLocal)`. It allows the request if `localRequestAllowed` passes, **or** if
  the path+method is in the Bearer-token allowlist (`allowToken`) and the request carries
  `Authorization: Bearer <token>` matching the token in `secrets.json` (`verifyBearerToken`, constant-time
  compare). Otherwise `403 { error: 'local access only' }`.
- `allowToken(pathname, method)` scopes what a script (the skd-dispatch skill, a chat agent's `curl`)
  may reach with only the token, no browser origin: GET or POST anywhere under `/api/jobs*` (not
  PATCH/DELETE — this is how a chat's own spawned agents and the chat itself call back into the
  cockpit for everything except renaming itself or deleting a queued message), GET-only on
  `/api/flow`, `/api/quota`, `/api/meta`, `/api/roles`, `/api/models`, `/api/providers`,
  `/api/studio/workflows` (and its `.../revisions`), and `/api/studio/policy` (but *not*
  `/api/studio/policy/revisions`, which the allowlist doesn't cover), GET+POST on `/api/studio/runs`
  and GET on `/api/studio/runs/:id`, POST on `/api/studio/runs/:id/(stop|retry)`, and POST/PATCH/GET on
  the `/api/flow/:label/plan`, `/run`, `/archive`, `/unarchive` family. Nothing else accepts a token —
  secrets, terminals, Studio connections/drafts, and history stay browser-origin only.
- **Turn tokens** (`server/turn-tokens.ts`). A chat turn's `SKD_TOKEN`, and the token an ask tool
  carries, is `skt_<job id>_<64 hex>`: HMAC-SHA256 keyed by the API token over `shikidan-turn:<job id>`.
  Nothing is stored, so it survives restarts and dies when the API token rotates. `turnPrincipal(request,
  getJob)` reads the turn's record on every request and returns `null` (no `Bearer skt_` header),
  `'invalid'` (bad HMAC, unknown job, a turn that isn't running, or one with no `chatRole`), or
  `TurnPrincipal = { via: 'turn', turn, chatId, userId, role }` (`chatId` = the turn's thread root,
  `userId` = its `owner ?? null`, `role` = its `chatRole`). The gate (`requireLocal`, `allowToken`) is
  unchanged; the routes refuse a turn token, `'invalid'` included: starting or replying to a chat, a
  `bot` field on `POST /api/jobs`, and test chats (403 `Bots reach other bots only through the ask_bot
  tool.`), any `POST /api/jobs` or `POST /api/studio/runs` from an ask turn (403 `A bot answering
  another bot can't start jobs.`), a `chat` on `POST /api/jobs` other than the turn's own chat (403
  `A bot can change only its own chat.`), every `/api/terminals` route (403 `Only a person can use
  terminals.`), permission answers (403 `Only a person can answer a permission request.`), secrets writes,
  reveal and rotate (403 `Bots can't read or change the cockpit's secrets.`), changing another chat
  (403 `A bot can change only its own chat.`), and widening any bot's access: changing its kind, Bots
  switch, Can ask list, roles, tools, projects, engine or limits, making a general bot, or `PUT
  /api/policy` (403 `Bots can't change who a bot shares with or what it can do. Ask the owner to
  change it in bot settings.`), and changing or removing a project: a `PUT /api/projects/:id` that adds or
  removes a repo (order and repeats don't count) and every `DELETE /api/projects/:id` (403 `Bots can't
  change which repos a project covers or remove a project. Ask the owner to change it in Projects.`),
  and `DELETE /api/bots/:id`, its own bot included (403 `Bots can't remove bots. Ask the owner to remove it
  in bot settings.`), because removing one destroys the owner's work unasked.
  Making a project stays open, since it grants nothing until the owner gives it to a bot or role;
  renaming one and changing its description stay open, since they don't change which repos it covers. A bot made with a turn token starts with no tools, no roles, no
  projects, an empty Can ask list, Bots off and the default limits (5 min, no daily cap, 3 asks); name, description, instructions, look and model stay editable. **The limit:** a request from 127.0.0.1 with no
  `Authorization` header still counts as the owner, and a Full access bot has a shell that can read
  `secrets.json`. Turn tokens stop the paths the chat rules teach and the path `shiki` takes (it sends
  `SKD_TOKEN` when set), not a bot that drops the header or reads the file.
- The terminal WebSocket (`WS /ws/terminal/:id`) has its own guard: `localRequestAllowed(request) &&
  sameOrigin(request)`, no token bypass at all.
- `GET /`, `GET /api/health`, and the retired-page redirects check `localRequestAllowed` directly
  (not `requireLocal`) and return the same `403 { error/text: 'local access only' }` shape. `GET
  /js/:file` and the `public/` static plugin (`@elysiajs/static`) carry **no** guard — they only ever
  serve compiled client bundles, CSS, fonts, and vendor JS, never secrets.
- `cwd` for any job, terminal, or chat project must resolve (via `realpath`) under `$HOME`
  (`server/workspace.ts` `validateWorkspaceCwd`); jobs additionally require a git repository unless
  `purpose === 'chat'`. Secrets are never passed as CLI argv (only via `env`); job logs are redacted
  on every read (`server/log-redaction.ts`) against the z.ai token and the API token.
- Server binds `127.0.0.1` only; the port is `SKD_PORT` or `7777`
  (`server/secrets.ts` `listenTarget`). Startup probes that port and refuses to run if something
  already answers `/api/health` (no double-bind).

### Team mode (`server/gate.ts`, `server/team.ts`, `server/routes/auth.ts`, `server/routes/users.ts`)

Team mode makes people sign in with an email and password, and gives each person a role: Admin, Biz,
PO or Dev. It stays off until the owner turns it on (`shiki auth on`).

- **Who keeps what.** The sign-in plugin (`skd-plugin-auth`, its own repo, isolated runtime, no
  permissions) keeps the user list in its own `users.json` and checks passwords (argon2id, 19 MiB).
  Core keeps team mode, sessions, the gate, ownership, the audit log and `shiki users`, and calls the
  plugin through `server/auth-plugin.ts`: 3 seconds for sign-in and gate reads, 30 seconds for
  writes, and a person read is cached for 30 seconds.
- **The gate.** `gate(context)` runs as `.onBeforeHandle(gate)` on every route file and in the
  terminal socket. It records a `Principal` (`{ via: 'open' | 'token' | 'turn' | 'session', role,
  userId, user, sessionId, turn, chatId }`) that handlers read with `principalOf(request)`. Team mode
  off: `requireLocal`, then principal `open` with role admin. Team mode on, in order: a turn token
  (below); any other `Authorization` header must be the API token (principal `token`, role admin,
  acting as the owner, reach as `requireLocal`); the host and Origin checks; then the session cookie
  (`skd_session`, `__Host-skd_session` behind Tailscale Serve). No cookie → 401 `Sign in first.` with
  `x-skd-auth: signin`. An unknown, expired or ended session → the same, plus a `Set-Cookie` that
  clears the cookie, except for the token Change password replaced in the last 60 seconds, so a
  request sent before the change can't drop the new cookie. `auth.json` unreadable, or the plugin
  off, failing or too slow → 503 `Sign-in is unavailable.` with `x-skd-auth: unavailable`, cookie
  kept. A member outside the allowlist → 403 `Admins only.` with `x-skd-auth: role`.
- **Sessions** (`server/sessions.ts`, `sessions.json`): 32 random bytes, of which only the SHA-256
  is stored; 7 days from sign-in, never extended; tied to the `tailscale-user-login` that signed in;
  a new token at every sign-in; at most 20 per person. Signing out ends that session. Change
  password, a reset and a removal end the person's other sessions (Change password gives the caller
  a new cookie); turning team mode off ends every session. A reset, a removal, a role change and
  team mode off also close the person's open streams and terminal sockets at once
  (`server/live-connections.ts`).
- **Sign-in** (`POST /api/auth/login`, open apart from the host and Origin checks): 5 failed tries
  per email and Tailscale user lock it for 60 seconds; unknown emails count the same and get the
  same answer; at most 2 password checks run at a time. Every sign-in, refusal, lock, sign-out, user
  change and team-mode switch is one line in `queue-audit/_auth.jsonl`, never with a password, hash
  or token.
- **Members** (Biz, PO, Dev) reach only an allowlist matched on Elysia's route template
  (`allowMember`): their own chats, bots shared with their role and their own personal bots, the
  project list and their own history to read, `/api/auth/me|logout|password`, and for Dev their own terminals while the Dev
  terminal switch is on, plus the screen, icon, calls and sockets of plugins that opt in with
  `members` (see Plugins). Everything else answers 403, other plugins, secrets, Studio, the queue and
  `/api/users*` included.
- **Only your own chats.** A chat is seen only by its owner, admins and the CLI token included; a
  group chat only by the people in it whose role still fits. Anything started from a chat (agents,
  reviews, flow runs, terminals opened on its session, outcome entries, pages, approvals) follows
  that chat. Any other id, and an id that doesn't exist, answers the same 404 `job not found`, on
  reads and writes. Admins may stop another person's turn by id and get a bare `{ok:true}`, and
  `POST /api/users/<id>/stop-turns` stops all of a person's running work and returns a count.
  Chats of removed people and deleted groups can't be opened by anyone. Admins still see every
  terminal row, but one opened from someone else's chat is a private row with no title or folder.
  Job streams re-check access before every chunk and close when it's gone. A run started from a
  chat can't be saved as a shared workflow, and the slow-job webhook pings only for work the server
  owner can read.
- **Turn tokens act as their chat's owner.** A turn token's principal has the chat owner's id (the
  server owner's for chats from before team mode) and that person's role as it is now. An Admin
  owner's turn gets the API token's reach, less the bot locks above; a member owner's turn gets only
  the ask routes for its own chat. No turn can add, change or remove people or switch team mode (403
  `PEOPLE_LOCKED`). A role change stops the person's running turns and bot asks, since they carry
  the old role's tool guard, and keeps their sessions. Member turns load no settings files.
- **Fail closed.** With team mode on, an unreadable `auth.json` reads as on and broken, and a turned
  off, removed, crashed or silent plugin shuts the browser out with 503. The CLI token keeps working,
  and `shiki auth off --yes` sets a broken file aside and turns team mode off. `POST
  /api/plugins/<id>/call` refuses the plugin `auth.json` names (403 `Manage people with shiki
  users.`), and while `auth.json` is unreadable it refuses every plugin call except from the CLI token
  (503), since no manifest field marks the sign-in plugin.
- **One server per config folder.** Startup takes `server.lock` in the config folder (taken over
  only from a pid that is gone) and exits with `another server (pid N) already uses <folder>` when a
  live server holds it. Sessions, sign-in limits and the replaced-cookie list live in that one
  server's memory.

**Accepted risks with team mode on:**

- The API token is a full admin key, and a Dev terminal or a Full access bot can read it from
  `secrets.json`.
- Every admin is in effect the server owner: an admin's Full access turn has a shell as the server's
  user, so it can turn team mode off, edit `auth.json` and the plugin's `users.json`, and act as the
  owner. "The owner stays admin" and "only your own chats" hold against members and in the app, not
  against another admin. A terminal or a Full access shell can still read chat files on disk.
- A crashed plugin keeps cached people signed in for up to 30 seconds.
- The two sandboxed-frame asset routes (plugin frames, card mockups) skip the session check, because
  a sandboxed frame never sends a `SameSite=Strict` cookie; in team mode the mockup one needs the
  exact card id.
- `tailscale serve --http` never gets the `Secure` cookie back, so sign-in fails closed there.
- Cookies ignore ports: any other app on `127.0.0.1`, and any other app served on the same Tailscale
  name, receives the session cookie. Don't serve other apps on that name.
- Request bodies are parsed before the gate runs (Elysia parses before `beforeHandle`), so an upload
  is read before it is refused.
- `_auth.jsonl` grows with failed sign-ins, and each append reads the whole file.
- Member turns don't read CLAUDE.md files.

## Plugins: bot tools, who is asking, sockets, member screens (`server/plugins/`, `server/routes/plugin-sockets.ts`)
Manifest fields below need `pluginApi: 3` (supported: 1, 2, 3).

- **`tools`** (at most 40, trusted plugins only): `{ name, description, inputSchema, readOnly, engines? }`. `name` is `/^[a-z][a-z0-9_]{0,39}$/`; `engines` is a list of `claude`/`glm`/`codex`, absent meaning every AI that can load tools. A bot sees a tool as `mcp__shiki_apps__p_<id>__<tool>` (a long id is shortened with a hash) and a call runs the plugin method `tool:<name>` with the tool input as params.
- **Which AIs get app tools**: every AI a bot can run on. Claude and GLM chats get them from the chat bridge in process. Codex chats start `server/apps-tool-server.ts`, a stdio MCP server named `shiki_apps` that calls `/api/apps/call` the same way, through `-c mcp_servers.shiki_apps.*` with a 900-second tool limit; the turn, its token, its apps key and its tools reach it in `SKD_APPS_TURN`. On Codex every `ask` tool becomes a server-held `approve`, and Shikidan writes the `app_approval` and `app_approval_done` lines into the turn log itself. Only admin turns run on Codex today, so in practice the cards it shows are connector writes; MCP and plugin tools run without one, as on an admin's Claude bot.
- **Grant rules.** Each plugin is one `plugin:<id>` row in the tools table, off for every member role until an admin turns it on, and the bot must tick the plugin too. Admins' bots get it allowed; a member row of `ask` makes every tool ask. An ask turn (bot to bot) gets only `readOnly` tools. A group chat gets none. With team mode on, a call with no person behind it is refused with "Ask again so Shikidan knows whose …" and the plugin is never called. Plugin text and errors are fenced as external text. A bot turn token can't call `POST /api/plugins/:id/call` for any plugin, and the screen and CLI can't call `tool:*` methods (403). An update that adds a tool, or makes one able to change things, asks for consent like new permissions.
- **Timeout.** `tool:` calls may wait up to 600 s (a person holding control, a queue); every other call keeps the 30 s limit.
- **`who`** reaches every plugin method as `ctx.who` and every socket handler: `{ userId: string | null, role, team: boolean, via: 'screen' | 'cli' | 'bot' }`. `userId` is null with team mode off and for the CLI token, which has no person. A caller that passes no `who` (the ClickUp caller, the queue, the sign-in plugin) gets the powerless one: no user, role `biz`, team on, via `cli`, so a missing `who` never reads as an admin.
- **`sockets`** (at most 20 names, `/^[a-z][a-z0-9-]{0,39}$/`, trusted plugins only): the browser opens `WS /ws/plugin/<id>/<name>` and Shikidan hands it to `default.sockets[name](peer, who, ctx)`, which returns `{ message(data), close() }`. `peer` is only `{ send, close }`; the handler never sees the request, URL or query. It is refused before the plugin sees it for a signed-out request (401), a turn token or another origin (403), and the sign-in plugin; 503 while sign-in is broken; a member needs a `members` plugin. Signing out, a role change or removal closes a person's open sockets with 4401.
- **Close codes.** 4404: unknown, disabled or isolated plugin, or a socket the manifest doesn't list; also when the plugin is turned off, uninstalled or updated while open. 4401: the person signed out. 1011: the handler or a message threw (logged; the server keeps running). Codes a plugin closes with pass through. A reason is cut to 123 bytes, the most a close frame holds.
- **Frames.** Send binary (`Uint8Array`): Elysia re-serializes a text frame that looks like JSON or a number before the plugin sees it, so text frames can arrive changed. Binary frames arrive as `Uint8Array`, byte for byte.
- **`members: true`** opens a trusted, enabled plugin's screen to team members (asked for on install and update): the plugin shows in their sidebar with its screen module and icon, they can call its methods (`who.role` is their role, `via` is `screen`) and open its sockets. They can't reach its settings, install, update, removal, context or `tool:*` methods, or any plugin without the flag. Without `members`, plugins stay admin-only.
- **Images in tool results.** A plugin or MCP tool may return `{ text, images: [{ data, mimeType }] }` beside text. Up to 4 images of 5 MB each (base64 decoded); over either cap the whole result becomes a text error and no image is passed on. An approved (card) call still returns text only.
- **Removal.** Uninstalling a plugin deletes its `plugin:<id>` rows and bot ticks, so a later plugin with the same id starts off.

- A trusted plugin method that throws an error with a `status` from 400 to 499 answers with that status (for example 403 for "only an admin can"); any other thrown error is a 500.

## Config and secrets (`server/secrets.ts`)

`~/.config/shikidan/secrets.json` (0600): `{ zaiAuthToken, zaiBaseUrl, apiToken }`. The API
token (`mct_<48 hex>`) is generated on first read (`readApiToken`) and never echoed except through
`POST /api/secrets/api-token/reveal`; API responses otherwise report only `configured: boolean`
flags (`publicView`).

`~/.config/shikidan/config.json`: `{ roles: EngineRoles, fallback: RoleAssignment | null,
autoReview: boolean, chatHome: string | null }`. `EngineRoles` is `{ plan, execute, review }` plus up
to 21 more named roles (identifiers, never `autoReview` or `fallback`), each `{ engine, model }`.
Studio's default workflow and auto-review read the three built-ins (`DEFAULT_ROLES`: plan → claude,
execute → glm, review → codex); a flow step may name any role. `fallback` is the AI a step uses when
its role is not defined or its own AI cannot start; absent means `{ engine: 'claude', model: null }`,
`null` turns it off. `GET/POST /api/roles` reads and writes roles, `autoReview` and `fallback`.

Team mode files, all mode 0600 in the config folder:

- `auth.json`: `{ on, plugin, firstAdmin, changedAt, changedBy }`. No file means off with plugin
  `auth`. A file that doesn't parse reads as on and broken. `firstAdmin` is the owner: records with
  no owner, and bots owned by `'owner'`, are theirs. It is its own file because `config.json` drops
  unknown keys and reads a corrupt file as empty, which would turn team mode off without a word.
- `sessions.json`: `{ sessions: { [sha256 of token]: { userId, epoch, login, createdAt, expiresAt,
  lastSeenAt } }, lastActive: { [userId]: ms } }`.
- `users-removed.json`: `{ [userId]: { name, email, role, removedAt, unconfirmed? } }`, so a removed
  person's chats keep their name. It is written with `unconfirmed: true` before the plugin is asked,
  loses the flag once the removal is confirmed, and is taken back if the plugin refuses. When the
  plugin can't be reached, it holds the last name core saw for them, or their id until a retry.
- `users-reset-unconfirmed.json`: `[userId]` of people whose reset wasn't confirmed (mode 0600), so the
  mark survives a restart. A confirmed reset or removal takes the id out.
- `server.lock`: `{ pid, startedAt }` of the running server.

## Engines (`server/engines.ts`)

`ENGINE_NAMES = ['claude', 'glm', 'codex']`. `claude` and `glm` both run the `claude` binary; `glm`
overlays `ANTHROPIC_BASE_URL`/`ANTHROPIC_AUTH_TOKEN` (from secrets) plus a pinned model
(`GLM_MODEL = 'glm-5.3[1m]'`) on `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` and a 1M-token compact
window; `codex` runs the `codex` binary with no overlay (its own OAuth on disk). `buildEnv(engine,
{worker})` starts from a copy of `process.env` with the parent's own Claude-session identity
variables stripped (`PARENT_CLAUDE_SESSION_VARS`, so a cockpit started from inside a Claude session
never leaks that session's identity to what it spawns), applies the engine overlay, and — for
`worker: true` (headless jobs only, not terminals) — layers in the isolated worker profile env
(`CLAUDE_CONFIG_DIR`/`CODEX_HOME`, see **Worker profiles**). `resolveBinary` falls back to
`mise`/homebrew/`~/.bun/bin`/`~/.local/bin` when the launching environment's `PATH` is thin
(launchd, cron). `SKD_FAKE_ENGINES=1` substitutes `/bin/echo`/`/bin/sh` stubs for tests and UI dev.

### Worker profiles (`server/worker-profile.ts`)

Headless jobs get a slim, isolated config under the config dir — `worker-claude/` (`CLAUDE.md`: the
worker contract — implement in-tree, never call the cockpit API, run only touched tests while
iterating, comments capped at one line, stop when acceptance criteria are met; `settings.json`:
`bypassPermissions`) and `worker-codex/` (`config.toml`: `approval_policy = "never"`, `sandbox_mode =
"danger-full-access"`, with `auth.json` symlinked to `~/.codex/auth.json` when present). Rewritten
from constants on every server start. `claude`-engine jobs keep the user's full personal profile (no
env change); `glm` jobs get `CLAUDE_CONFIG_DIR=worker-claude/`; `codex` jobs get
`CODEX_HOME=worker-codex/` and always pass `--dangerously-bypass-approvals-and-sandbox`. Terminals
never get this treatment — they always run with the user's own full profile.

### Engine asset parity (`server/engine-assets.ts`, `server/codex-translate.ts`)

Every server start best-effort syncs `~/.claude` → `~/.codex` so Codex sees an equivalent
`AGENTS.md` (translated from the handwritten portion of `CLAUDE.md`, minus Claude-only machinery),
translated `SKILL.md`/agent `.toml` files for anything not too Claude-specific (a 30% Claude-residual
threshold skips the rest), and moves aside anything it would overwrite under
`~/.codex/backup/*.pre-shikidan-<timestamp>`. Failures are logged, never thrown.

### Skill install (`server/skill-install.ts`)

Every server start also symlinks each directory under the repo's `skills/` (currently just
`skd-dispatch`) into `~/.claude/skills/`, so the orchestration skill updates with a plain `git pull` —
no separate install step. An existing non-symlink at the target is moved aside to
`~/.claude/skills-backup/<name>.pre-shikidan-<timestamp>` first, and an already-correct symlink
is left alone.

## Quota, models, and providers

- **Quota** (`server/quota.ts`, `GET /api/quota`): **Claude** reads `~/.cache/ccstatusline/usage.json`
  when it's under 12h old, else falls back to `npx ccusage@latest blocks --json --breakdown` (then
  `daily --json --breakdown`), memoized 15 minutes; **GLM** calls `{zaiBaseUrl origin}/api/monitor/
  usage/quota/limit` with the z.ai token to read a `TOKENS_LIMIT` percentage (five-hour) and a
  `TIME_LIMIT`/credit-row percentage (monthly); **Codex** runs `codex login status` for `authed` plus
  `server/codex-limits.ts` (`readCodexLimits`) for its own weekly-only usage window (no five-hour
  limit exists for Codex). `glmPeak(now)` flags GLM's Mon–Fri 14:00–18:00 UTC+8 peak-credit window and
  how many minutes until it changes. `GET /api/sessions/external` (`fetchExternalSessions`) scans
  `ps -axo pid,etime,command` for `claude`/`codex` processes this server didn't spawn, with a
  best-effort `lsof` cwd hint. Both are cached 60s server-side (`createQuotaCache`); `server/meta.ts`
  derives the toolbar's block-progress clock from Claude's `resetsAt` and a linear-regression
  tokens-per-minute estimate (`GET /api/meta`).
- **Models** (`server/models.ts`, `GET /api/models`, cached 5 min): `claude` = the fixed tier aliases
  (`fable|opus|sonnet|haiku`); `codex` = slugs read from `~/.codex/models_cache.json` (the Codex CLI
  refreshes this itself; a static list is the fallback); `glm` = `GET {zai origin}/api/anthropic/v1/
  models` with the z.ai token (5s timeout, `GLM_MODEL` pinned first, static fallback without a token or
  on failure); plus each custom connection's own configured model list.
- **Providers** (`server/providers.ts`, `GET /api/providers`): the three built-ins plus every custom
  connection, each `{id, name, builtin, models, resumable, family}` — `resumable` is true for every
  built-in and for a `cli` connection whose args include a `{{session}}` slot.

## Jobs (`server/jobs.ts`) — headless dispatch, the substrate everything else is built on

A `JobRecord` is the unit of work: an id, `engine`, `cwd`, `label`, `prompt`, `pid`, `status`
(`running|done|failed`), timestamps, `sessionId` (scraped from the CLI's own output as it runs),
`threadRoot` (itself, unless it's a reply — see **Threads**), and optional fields used by the
features layered on top: `worktree`/`baseRepo`/`baseBranch` (isolated git worktree), `workflowRunId`/
`workflowNodeId`/`workflowAttempt` (a Studio run step), `purpose` (`'workflow-design' | 'chat'`),
`chatId`/`chatTurn`/`reason` (an agent spawned by or reporting to a chat), `edit`/`source`
(`'user'|'agent'`, chat-only), `project`, `titleLocked`, `reviewOf` (a cross-family review job),
`stoppedAt`/`landedAt`, `reportedAt` (`number | null`, chat-linked jobs only — `null` until its
report has gone into a chat turn; see **The chat**). Chat records also carry `bot`, `owner` (the user
id of the person who owns the chat; absent until people sign in, which phase 3 reads as the first
admin) and `chatRole` (the owner's role the turn was spawned with, from
`JobManagerOptions.ownerRole`; phase 2 always answers `admin`). Turns copy `owner` from their thread
root. Bot-to-bot threads add `askChat`, `askedBy`, `askTurn`, `askDeadline` and `askEnded` (see **Bot
asks**).

- `createJob(params, resolver)` validates `cwd` (git required unless `purpose==='chat'`), enforces a
  **3-attempts-per-step retry cap** for chat-spawned work (`stepAttempts`: same `chatId`+`label`,
  not itself a review, counted only at thread-root — a 4th attempt is `409 'retry cap reached for
  this step'`), checks the `cwd`/worktree isn't owned by a different running workflow, optionally
  prepares a worktree (`server/job-worktrees.ts`: `.worktree/<sanitized-label>` on a branch off
  current `HEAD`), spawns via the `EngineResolver`, and persists a `JobRecord` (append to
  `jobs.jsonl`, compacted back to one line per id once the file passes 5000 lines).
- Every process gets `SKD_JOB_ID`; chat turns additionally get `SKD_URL`, `SKD_TOKEN` (a turn token
  for that turn, never the API token; see **Security model**), `SKD_CHAT_ID` (`threadRoot`) and
  `SKD_CONFIG_DIR`. Guarded bot turns that aren't web-only get only `SKD_CHAT_ID`, and ask turns get
  only `SKD_URL` and their own `SKD_TOKEN`.
- A non-chat `POST /api/jobs` prompt targeting the configured **execute** role's engine is checked by
  `server/spec-lint.ts` (`lintSpec`): it must have `## Decisions`/`## Preserve`/`## Steps` headings (or
  an `execute tasks N..M of <plan file>` line), an explicit "Done means all of these hold" acceptance
  line, no hedge words (`as appropriate`, `whichever`, …) in Decisions/Steps, and every step must name
  a file path — a miss is `422 { error, misses }`. The same check runs on each task of a
  `POST /api/flow/:label/run` before it starts.
- The manager tails each job's log file (not its stdio pipes, so state survives a server restart —
  `adoptOrphan` re-attaches to any `status: 'running'` record found on disk whose pid is still
  alive at startup, or settles it immediately if not) to derive `turns`, `lastTool`, a throttled
  `currentActivity` line, and the session id — all parsed from the engine's own JSON-lines output by
  `server/activity.ts`, the shared log-parsing vocabulary (`ActivityEvent`s: tool/text/thinking/
  result/error) that `threads.ts`, `chat-reports.ts` and `session-transcript.ts` all build on.
- `landJob(id)`: for a worktree job, commits any dirty worktree state, cherry-picks (never merges)
  the branch's commits oldest-first onto the base branch (which must still be the branch checked out
  at worktree-creation time), removes the worktree and branch, marks the job reviewed. A conflict
  aborts the cherry-pick and returns `409 { error: 'cherry-pick conflict', files }`, preserving the
  worktree for manual resolution.
- `killJob`: SIGTERM, SIGKILL after 5s if still alive.
- **Threads** (`server/threads.ts`): a reply (`POST /api/jobs/:id/reply`) is a new `JobRecord` with
  the same `threadRoot` as its parent. `threadChain` sorts every job sharing a root by start time,
  independent of `parentJobId` links, so the chain stays intact even if a parent record goes missing.
  `replySessionId` walks the chain backward for the newest known `sessionId` (what a reply resumes).
- **Auto-review** (`server/auto-review.ts`, opt-in via `config.autoReview`, default off): a finished,
  non-chat, non-workflow job on the configured `execute` engine with a non-empty diff and no existing
  review spawns one cross-family review job on the configured `review` engine, scoped to only the
  diff (forbids repo scans and test runs), first line `SHIP`/`NO-SHIP`.

## The chat

The chat is a job thread like any other (`purpose: 'chat'`), talking to whichever connected AI is
resumable. Product intent is in `docs/decisions/system-chat.md`; this section is the mechanics.

- **Starting one**: `POST /api/jobs` with `purpose: 'chat'` requires an engine that can resume a
  session (`engineSupportsResume`) and, if `project` is given, validates it under real `$HOME` (not
  yet under Chat home at creation — only the later `PATCH` enforces Chat-home containment). No
  `label` is required; it defaults to the first line of the prompt, truncated to 60 chars
  (`chatTitle`).
- **Chat home** (`server/chat-home.ts`): the folder that chats with Shiki (the built-in bot), and with bots that have no
  project of their own, run in and never leave. A bot with projects starts in "Auto": the shared
  parent folder of its projects' still-existing repos, or its one repo (`autoStart` in
  `server/tool-policy.ts`, used by `botChatFields` and Test chat), recorded as the chat's project;
  the client starts it without reading Chat home. When the bot has no projects or they share only
  `$HOME`, it starts in Chat home with no project: the body `cwd` if given, else the server works
  Chat home out itself (400 "Set your projects folder in Chat home first." when there is none). A
  bot chat start ignores `project`. The message box has no project picker; projects are set in bot
  settings only (owner, 2026-11-28 evening, reverses R1 B). `chatHome` prefers the
  configured path (`config.json.chatHome`) if it resolves under real `$HOME`. With team mode on,
  that is the only Chat home: it is never worked out, because job and terminal folders include
  other people's private work, so without a configured path it reports `{ ok: false, reason: 'none' }`
  and every start that needs it (private chat, bot ask, group turn) answers "Set your projects
  folder in Chat home first." (owner decision, 2026-12-03). With team mode off it otherwise derives
  the deepest shared ancestor (`sharedRoot`) of every known job/terminal directory under `$HOME`.
  If that ancestor would be `$HOME` itself, it groups the folders by their top folder under `$HOME`
  and takes the shared root of the biggest group, with ties going to the first name. The Settings
  field then reads "Worked out from your projects." With no known folder it reports
  `{ ok: false, reason: 'none' }`. In that case the client does not start the chat: the conversation
  shows "Set your projects folder in Chat home first." with an "Open Chat home" button that opens
  Settings at the field. There is no popup. Chat home is set only in Settings or with
  `shiki chat-home set` (`GET/PUT /api/chat/home`). Owner decision, 2026-11-28.
  Project inside a chat (`PATCH /api/jobs/:id` `{project}`) must resolve under Chat home
  (`projectInChatHome`), matching the model where the chat's own working tree never moves (Claude
  sessions are stored per-folder) but the project it discusses can be anywhere under Chat home; a
  chat-spawned agent is created with `worktree: true` under that project by whatever spawns it.
- **System prompt** (`server/chat-profile.ts`): `chatRules(context)` appends the chat's id, Chat
  home, current project (or "not chosen yet"), an edit-permission line, and — if a project is set —
  a `## Recent work in this project` memory block, onto the fixed `CHAT_RULES` text. `CHAT_RULES`
  states: no plan step unless asked; what needs no permission (read/search/answer, spawn/reply-to/
  stop its own agents, retry a failed step up to 3 attempts total, land reviewed work); what always
  needs the owner's click (push, deploy, anything touching production, deleting outside a worktree —
  and it is told never to push); the cockpit API surface it may call with `$SKD_URL`/`$SKD_TOKEN`/
  `$SKD_CHAT_ID`/`$SKD_JOB_ID` (all injected into its env, never invented); the fixed rule that any code
  change gets a cross-family review before landing; retry cap and title-renaming instructions. This
  is prompt text, not server-enforced logic, except where noted (the retry cap and the resume
  requirement ARE enforced server-side in `jobs.ts`).
- **Direct edits**: `editRule` in `chat-profile.ts` — Codex chats are always told every change goes
  through an agent (no direct-edit toggle exists for Codex); other engines get a rule permitting or
  forbidding direct file writes (including via shell) based on the chat's `edit` flag, scoped to the
  chosen project.
- **HTML previews** (`client/markdown.ts`): in a finished bot reply, an `html` fenced block shows as a live preview in the code card when the turn had web access (the prompt message's `web`, from the turn's effective web tool being Allowed; owner decision Q17). Otherwise the card shows the code with a Run preview button in its head, which renders that block's preview the same way, once. The preview is an `<iframe sandbox="allow-scripts">` (opaque origin, no top navigation, popups, forms or modals) with `referrerpolicy="no-referrer"`, whose `srcdoc` starts with `<!doctype html>` and a fixed CSP meta (`HTML_PREVIEW_CSP`: scripts only inline or from cdn.jsdelivr.net, cdnjs.cloudflare.com and unpkg.com, `connect-src 'none'`, no frames, forms or base), so it can't reach the local server. The head's Code toggle shows the highlighted source; the frame is 420px tall and drags taller. A reply that is still streaming keeps the plain code card. `CHAT_STYLE_RULES` tells every bot how to use it.
- **Compaction**: chat turns compact at 400k tokens (`BOT_CHAT_COMPACT_TOKENS` in `jobs-engine-iface.ts`): Claude and GLM turns get `CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000`, which Claude Code caps at the model's own window, and Codex turns get `-c model_auto_compact_token_limit=400000`, which Codex caps at 90% of the model's window (checked in Codex 0.172.0, `codex-rs/protocol/src/openai_models.rs`). Worker jobs, reviews and terminals keep the engine default.
- **Shared memory** (`projectMemory` in `server/chat-reports.ts`): up to 8 other chat roots and 8
  other non-chat jobs in the same project (excluding the current chat), each summarized to one line
  (title/relative day/last text, or agent label+status), fed into `coreRules` on job creation
  (`chatSpawnContext` in `jobs.ts`) and into report turns.
- **Message queue** (`server/chat-queue.ts`): queued **user** messages persist in
  `<configDir>/chat-queue.json` (`{ items: [{id, chatId, text, queuedAt}] }`, atomic write).
  `POST /api/jobs/:id/reply` on a chat thread that is already replying no longer rejects the
  message: it appends to the queue and returns `202 { queued: true, item }`. On an idle chat it
  still starts the turn immediately, but first pulls and prepends any items already queued for that
  chat (`queue.take`), so nothing sent while the chat was busy is lost or reordered; if the spawn
  fails the pulled items are put back (`queue.restore`). `GET /api/jobs/:id/queue` (resolves `:id` to
  its thread root) lists queued items; `DELETE /api/jobs/:id/queue/:itemId` removes one.
- **Messages into a running reply** (`server/chat-slip.ts`, `chat-bridge-core.ts`): when the
  running reply is a chat on the Claude bridge (claude or glm) and the message is the same person's
  (the reply's actor; the open chat with team mode off), asks no other AI and no other permission
  mode, and no update holds turns, the queued item is marked `live` and also written to the
  bridge's stdin as `{type:'message', id, text}`. The bridge passes it to the SDK with priority
  `next` and `uuid = id`, keeps its input open until the SDK reports `idle`
  (`CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS`), and on the SDK's echo (`replay-user-messages`) logs
  `skd_user_message {id, text}`. The job manager reports that line (`onUserMessageRead`) and the
  item leaves the queue; the thread shows it as a `slipped` user message of that turn. A message
  the SDK never read stays queued and drains as the next turn, as before. While the bot is working
  (state `running`, or an assistant message since the last result) the bridge calls `interrupt()`
  and passes the message with priority `now`: a running command is cut off and the bot answers the
  message at once (measured on the real SDK: about a second, against the rest of the step). The
  interrupted step's error result is not logged, so the turn doesn't read as failed. Priority
  alone (`next` or `now`) never cuts a running command. One job's log can hold several results.
  The chat draws the reply in parts split at each read message (`replyParts`): the work before it,
  the message as the user's bubble, then the rest; live text and the turn's state go to the last part. A message that arrives while a permission
  card waits cancels every waiting card (`skd_permission_resolved` decision `cancelled`, reason
  `message`) and tells the bot the user sent a new message instead, so the bot reads it at once.
  The reply route also declines every card still waiting in a bot this chat asked, so an answer the
  running reply waits on can't hold the message back. As Grok Bot puts it, a new message instead of
  an answer closes any open card in that chat.
- **Reports** (`createChatFlusher` in `server/chat-reports.ts`, replacing the earlier
  `createReportPoster`): whether a chat agent needs reporting is a property of the job record, not
  of in-memory state — `needsReport(job)` is true when it has a `chatId`, is settled
  (`status !== 'running'`), isn't a workflow step (`!workflowRunId`), and `reportedAt === null`
  (legacy jobs from before this field existed count as already reported, so an upgrade doesn't
  replay history). This is why reports survive a restart with no separate store. Each chat has one
  serial flush chain (`kick`); a flush builds **one turn** out of everything currently due — every
  queued user message (joined by a blank line) followed by every unreported agent's report
  (`agentReport`: `[agent <label> · <engine>] <outcome>` + last text + diff stat), and marks the
  included agents `reportedAt` once the turn is actually created. `source` is `'user'` if the turn
  carries any queued message, else `'agent'`. If the chat is mid-turn, the flush reschedules itself
  every `REPORT_RETRY_MS` (3s); queued user messages have no retry limit, and past
  `REPORT_RETRY_LIMIT` (400 tries, ~20 min) an agent-only retry just logs once and keeps waiting for
  the chat to go idle — reports are durable now, so nothing is dropped. A **breaker**
  (`AGENT_ROUNDS_MAX = 12`) holds agent reports unreported (rather than posting them) once 12
  consecutive turns have passed with no user message in between, so a runaway agent loop can't
  monopolize the conversation on its own; they go out folded into the next user turn instead. A
  report is `needsYou` (surfaced as **Needs you** in the UI, and a macOS notification via
  `server/notify.ts`) when the job failed or its last line ends in `?`; a chat with no session left
  to resume marks its due reports reported anyway (they could never be delivered) and still raises
  "Needs you".
- **Restart catch-up** (`recoverAll`, run once at startup, non-blocking): kicks every chat that has
  queued messages or unreported settled agents. The flusher only knows an agent "settled while this
  process was down" if it was never told about it via `onAgentSettled` — those reports are prefixed
  with `[Shikidan restarted — catching up]` in the turn they end up in.
- **Landing**: identical to any other job — the chat calls `POST /api/jobs/:id/land` on a reviewed,
  worktree-backed agent once review passes, and a `landedAt` on a job with a `chatId` triggers a
  "Landed" notification.
- **Naming a Studio workflow** (`CHAT_RULES` "## Studio workflows"): naming one is optional. When the
  owner names one, the chat looks it up with `GET /api/studio/workflows` (matched case-insensitively)
  and starts it with `POST /api/studio/runs {workflowId, revision, cwd, label, request, chat:
  $SKD_CHAT_ID, chatTurn: $SKD_JOB_ID, engine, model?}` instead of spawning agents itself.
  `chatDefaultFor`/`agentsFor` in `workflow-runner.ts` then resolve any node whose `agent.engine` is
  unset (a "Chat decides" step) to that `chat`/`model`, leaving explicitly pinned nodes untouched, and
  still refuses a run whose cross-family review would end up on the same model family as the
  implementation it reviews. Each step's job carries `chatId`/`chatTurn` and `reason: "Studio · <workflow
  name> · <step title>"` (so it shows individually on the chat's team card) but is never reported to
  the chat on its own — `workflowRunId` excludes it from `needsReport`. When the run reaches a final
  status, `onRunSettled` (wired in `server/index.ts`) hands it to `chatFlusher.onRunSettled`, which
  posts one `[workflow <name> · <status>]` turn (one line per attempt) the same durable way as an agent
  report (`WorkflowRun.reportedAt`, included in `recoverAll`). Without a named workflow, the chat keeps
  choosing and spawning agents itself as described above.
- **Bot asks** (`server/bot-asks.ts`, `server/ask-bot-tool.ts`, `server/routes/bot-asks.ts`). A bot
  asks another bot with the in-process `ask_bot` tool that the chat bridge registers
  (`mcp__shiki__ask_bot`, input `{ bot, question }`, description listing the bots it may ask). Codex
  bots, which skip the bridge, are told the `shiki bots ask` command line. The tool `POST`s
  `/api/bots/ask` with the turn's token, then polls `GET /api/bots/asks/:turn` every second, so the
  answer comes back as the tool's result in the same asking turn. Test chats and ask turns never get
  the tool.
  - **Who may be asked**, in order, first failure 403: the id names a bot; it isn't personal; it takes
    questions (`takesBotQuestions`: a general bot unless `botsCanAsk === false`, a preset only when
    `botsCanAsk === true`); it runs on an engine that can limit its tools (Claude, GLM), or it is a Full
    access bot on another engine and the owner is admin, the same rule as a direct chat with it; it is
    shared with the chat owner's role; it is on the asker's `canAsk`
    (Shiki: every bot passing the first four, except itself).
  - **One thread per owner chat and asked bot.** The ask is a hidden chat thread (`purpose: 'chat'`,
    `bot`, `askedBy`, `askChat`, `owner`, `chatRole`, label `Asked <name>`); asking the same bot from
    the same chat resumes it. `hiddenThread()` keeps it out of the job list, history, meta, the
    roster and project memory. People can't reply in it (409 `Only the bot that asked writes in this
    thread.`).
  - **The asked turn** runs with the owner's role and its own guarded tools, in the same permission mode as the owner's own chat with that bot (a bot with limited tools asks, a full-access bot follows Claude settings or never ask),
    `askRules` (no `CHAT_RULES`, no ask tool, no project memory), no `SKD_CHAT_ID`, and `neverAlways` on
    the bridge launch, so its permission cards offer only Allow once and Deny. Its permission
    requests point attention at the owner's chat (`chatOfJob` returns `askChat`).
  - **Limits:** the asker's `limits.generalAsks` caps asks per asking turn (429); the asked bot's
    `maxRunMinutes` sets `askDeadline` (the clock pauses while a permission card is open, measured
    from the `at` stamps on the bridge's permission lines, up to 30 minutes in all; at the limit
    `askEnded: 'limit'` and the turn is killed); a second ask to a bot still answering is 409; when
    the asking turn settles its running asks stop; editing, unsharing or deleting the asked bot ends
    asks it no longer passes (`askEnded: <refusal>`).
  - **Client:** a small card per asking turn and asked bot (`client/bot-asks.ts`), `Asked <name> · n
    messages`, a kind pill for general bots, a state line, Stop while running and a chevron once
    settled; asks made without a turn token show under the chat's newest turn. The card opens the
    thread read-only in the chat area. While an ask runs the header reads `Asking <name>…`, the turn
    `Waiting for <name>`, and the roster row `Asking <name>…`.
- **Scheduled tasks** (`server/tasks.ts`, `server/task-timetable.ts`, `server/routes/tasks.ts`,
  `client/chat-tasks.ts`). A task belongs to one one-bot chat and its owner: `{id, chatId, owner, name,
  prompt, timetable, on, nextAt, firedAt?, startError?}`, kept in `tasks.json` (20 per chat). The
  timetable is `daily|weekdays {time}`, `weekly {time, days 0-6}`, `monthly {time, day 1-31}` (clamped
  to the month's last day) or `once {time, date}`, in the computer's local time.
  - **Running.** A 30-second tick starts each due task that is on and whose chat is idle; `firedAt` is
    saved before the start, missed runs collapse into one, and a run more than 2 minutes late is
    marked `late`. A busy chat waits for the next tick. The run is its own chat turn (`task: {id,
    name, late?}` on the job, `source: 'user'`, the owner as actor), never merged with queued
    messages. A chat that is gone or deleted removes the task; a once task turns off after it runs.
    "Failed" means the turn failed, stopped or couldn't start (`startError`); a bot that answers it
    couldn't do the work is not detected.
  - **Routes** (members too, own chats only): `GET /api/tasks` (`{chats: {id: {count, failed}}}`),
    `GET|POST /api/jobs/:id/tasks`, `PATCH|DELETE /api/tasks/:id`, `POST /api/tasks/:id/run` (409 when
    the chat is busy). Turn tokens are refused there.
  - **From chat.** Claude and GLM chats get `mcp__shiki__schedule_task` (`{name, prompt, repeat, time,
    days?, day?, date?}`), which posts `/api/bots/tasks` with the turn token; the task's chat and owner
    come from the token. Group chats, ask threads and task runs never get it. Codex, Grok and custom
    bots have no tool; their tasks are made in the app.
  - **Client:** a clock button in the chat header with the chat's task count (red when one needs you)
    opens "Tasks in this chat" (list, task view with recent runs, New task dialog); a successful
    `schedule_task` call shows as a live task card; a run starts with a `<name> · <time>` divider; the
    bot's sidebar row shows a clock mark with the total across its chats.

## Terminals (`server/terminals.ts`, `server/routes/terminals.ts`) — live sessions

`POST /api/terminals` spawns an interactive `claude`/`claude`-with-GLM-env/`codex` process under
`bun-pty`, full user profile (never the worker profile), cols/rows from the client. Accepts
`resumeSessionId` (spawns `--resume <id>`, claude/glm only, validated as a UUID) or
`workflowId`+`revision` (bootstraps the terminal with that workflow's system prompt via
`--append-system-prompt`/Codex `developer_instructions`, so a human can run a Studio workflow's
first node by hand). Codex terminals always prepend
`--dangerously-bypass-approvals-and-sandbox`. Sessions persist across browser reconnects (a 64 KB
ring buffer replays on reattach) until the server exits or `DELETE /api/terminals/:id` kills the pty.
`WS /ws/terminal/:id` bridges pty ↔ xterm.js: binary/UTF-8 data frames, `{type:'resize',cols,rows}`
control frames. Dropping a file onto a pane (`POST /api/terminals/drops`, `server/drops.ts`) resolves
to the original path via a Spotlight match (name+size+mtime), or saves a copy under
`~/.config/shikidan/drops/` (a Dev's copy goes to their `drops/<person>/` and counts toward their
500 MB, see **Chat drops**), so the pty gets a shell-quoted real path. `GET
/api/terminals/sessions?cwd=` lists resumable Claude sessions found
under `~/.claude/projects/<slug>/`. `GET /api/terminals/:id/thread` renders a running terminal's own
transcript file (Claude JSONL or Codex rollout, `server/session-transcript.ts`) the same shape as a
job thread, cached by `(path, mtime, size)`, but with `canReply: false` — a terminal is driven by
keystrokes, not the reply API.

## Studio (`server/workflows.ts`, `server/workflow-runner.ts`, `server/workflow-builder.ts`)

A workflow is a validated (zod) directed graph of nodes (`task|plan|verify-plan|implement|review`,
each with an `agent` role/engine/model, optional `skills` (Markdown files), `mcpServers`, `checks`
(shell commands), `maxVisits`) and outcome-labelled edges (`pass|fail|blocked`). `validateWorkflow`
requires unique node ids, a reachable entry, at most one edge per node+outcome, and a reachable
"finished" endpoint. Revisions are content-hashed and stored immutably under
`~/.config/shikidan/workflows/<id>/<revision>.json`, with `latest.json` pointing at the
current one (`createWorkflowStore`); a policy template (shared preamble text) is versioned the same
way under `policies/`. The one built-in `default` workflow is plan → verify-plan → execute → review.

- **Running one** (`createWorkflowRunner`): resolves each unpinned node's engine/model to the
  matching `EngineRoles` entry (or, when started from a chat, to that chat's own engine/model — see
  **The chat** → "Naming a Studio workflow"), snapshots the node's skill files and the workspace's git
  state before each attempt, spawns a job per node (its own worktree, standard `createJob` path),
  waits for the job's final message to end in an `SKD_RESULT {"outcome",...}` line, runs the node's
  `checks`, and follows the matching outcome edge — visiting a node up to `maxVisits` times per sender
  (each step that routes to it has its own budget; a retry starts every budget afresh via `budgetFrom`), and blocking the run outright if a plan is unverified before an `implement` node or a review
  would share a model family with the implementation it's reviewing and no other family can take it. `POST /api/studio/runs` starts
  one from `{terminalId?, workflowId?, revision?, cwd, request, label, chat?, chatTurn?, engine?,
  model?}`; `GET /api/studio/runs` lists summaries, `GET .../:id` the full run (agents, attempts,
  checks, status); `.../:id/stop` and `.../:id/retry` control it.
- **When a step's AI cannot start** (`server/engine-availability.ts`): before a run starts, every
  agent step's AI is checked. It is unavailable when GLM has no z.ai token, its CLI is not installed,
  or `/api/quota` shows its 5-hour or weekly limit at 100% with a reset still ahead. An unavailable
  step moves to a replacement (`replacementFor`): the fallback AI first, then the built-ins and
  connections that can start, and the agent records `swappedFrom`. A review only moves to a family
  the implementation did not use; with none left it may run same-family (`sameFamily`) for at most
  two review attempts in the run. A pinned AI that is one of several parallel paths is never swapped.
  The same check runs before every step job. A step whose job cannot be created, or whose process
  exits without a result, is retried on the same AI up to three tries (`attempt.crashes`), then
  moves to the next replacement (`attempt.tried`). A pinned parallel path with nothing left passes
  as `Skipped: <engine> unavailable (<reason>)` so its join still runs. Otherwise the step settles
  blocked with `<engine> unavailable: <reason>`, the run records `unavailable: { engine, reason,
  until }` and blocks. A job the user stopped never retries. Retry re-resolves every step's AI from
  current Settings and clears `unavailable`.
- **One run per folder.** A run claims its folder; while it runs, other jobs in that folder are refused (409). Chat turns are exempt both ways: a chat turn neither blocks a run from starting nor is blocked by one, so a chat can run a workflow in its own project.
- **Designing one in English** (`createWorkflowBuilder`): `POST /api/studio/drafts` spawns a
  throwaway, read-only job (a separate temp git-free worktree under `~/.cache/shikidan/
  workflow-designer/`, killed after 180s) whose only job is to emit a JSON workflow draft; the
  server validates the draft the same way (`validateWorkflow`) and additionally rejects any node
  proposing a tool/skill/check the human hasn't already approved.
- **Connections** (`server/agent-connections.ts`): non-built-in AI connections (a custom API-
  compatible endpoint, an ACP agent, or a CLI with `{{prompt}}`/`{{model}}`/`{{session}}` slots),
  stored one JSON file per id under `connections/`; `env` values name a *real* environment variable to
  read at spawn time, never a literal secret in the file. `server/agent-bridge.ts` is the general
  bridge for these: `jobs-engine-iface.ts` spawns it as the actual process for any job whose engine
  isn't one of the three built-ins (it speaks ACP/OpenCode/raw-CLI to the connection, sandboxes every
  tool file path to the job's own workspace, and redacts the connection's own secret env values out of
  its JSON output), and `POST /api/studio/connections/:id/probe` spawns it in a `probe: true` mode to
  ask a protocol connection what it can do (`skd_capabilities`). Either way it enforces a 60-minute
  hard deadline (SIGTERM, then SIGKILL a second later).

## Flow, plans, and runs — the session side panel

Predates the chat and still backs the collapsible "Session flow" panel and the multi-step "run" a
human can attach to a dispatch-style job label (not the chat): `server/flow.ts` derives a 5-stage
pipeline (`spec → impl → codex → verify → merged`) per session label from job/terminal state;
`server/plans.ts` lets a plan (steps with an `assignee` and `status`) be attached to a label and its
steps patched; `server/plan-runner.ts` runs a preamble + ordered task list as a chain of jobs against
one label, appending to `runs.jsonl`; `server/archive.ts` auto-archives a finished, inactive session
past a Bangkok-midnight boundary. All read through `GET /api/flow` (`flowSnapshot`), which merges
live derived state with stored plans and filters out archived labels unless `includeArchived=1`.

## History (`server/history.ts`, `server/routes/history.ts`)

`GET /api/history` merges into one list: job threads (`buildHistory`), live terminals, resumable
transcript files under every known directory plus Chat home (`server/transcripts.ts`
`listSessions`, capped at 20 per folder, 10s-cached), and "outside" sessions — `claude`/`codex`
processes on the machine not owned by this server (`server/quota.ts`
`GET /api/sessions/external`, via a `ps` scan). `ownedPids` excludes anything Shikidan itself
spawned (jobs, terminals) from that outside-sessions list.

A chat item's `reply` is the newest settled turn's reply preview, built from that turn's log by
`createLatestReplies` (`server/reply-preview.ts`) and cached per secret-list revision. Previews are
not stored on job records; see `docs/decisions/2026-12-01-preview-secrets.md`.

## Frontend

`server/views/shell.ts` renders the one HTML shell (`GET /`): an SVG symbol sheet, the chat/history/
composer/Studio DOM, and `<script type="module" defer>` tags naming the client islands, each
transpiled on the fly by `GET /js/:file`:

| Script | Owns |
|---|---|
| `shell.js` (`client/shell.ts`) | Boot: routing between welcome/history/conversation/Studio panels, dialog wiring, the roster, the composer's bot chip and picker (`client/bot-picker.ts`), the Bots screen with its New bot and remove dialogs (`client/bots-screen.ts`), and the bot settings page (`client/bot-config.ts`, its field rules in `client/bot-fields.ts`) with its Test chat (`client/test-chat.ts`) and the Projects dialog (`client/projects-dialog.ts`) |
| `shell-composer.js` | The composer form: attachments, paste and drop |
| `chat.js` | `openChat`, sending messages, rendering a chat's turns, team cards, streaming activity |
| `studio.js` (from `client/studio.tsx` + `studio-settings.tsx`, React) | The Studio workflow graph editor, connections manager, run viewer |
| `terminals.js` | Terminal rail, panes, xterm.js wiring, drag-to-split, drops |
| `shell-activity.js` | The Agents drawer and Flow panel's live activity feed |
| `usage-card.js` | The scrolling provider-usage strip in the toolbar |
| `backdrop.js` | The ambient canvas background (textmode.js) |
| `access.js` | The Access dialog: host/token reveal-rotate, Chat home editor |

Supporting (imported, not `<script>`-mounted) modules: `chat-view.ts` (turn/team-row/signal
derivation from thread + job data), `thread-view.ts` (grouping jobs into threads generically,
shared by chat and terminals), `markdown.ts` (the chat's own Markdown renderer — no library),
`plan-view.ts` (Flow panel's plan parsing), `provider-usage.ts`/`work.ts`/`awareness.ts` (usage-card
and cross-session activity derivation), `shared.ts` (`getJson`/`postJson`/SSE log streaming
helpers), `shell-launch.ts` (terminal-launcher provider/model defaults), `terminal-state.ts`/
`terminal-panes.ts` (xterm pane lifecycle), `studio-api.ts`/`studio-graph.ts` (Studio's fetch
wrapper and graph-editing helpers). Styling is `public/quiet.css` plus `public/vendor/neumo-ui.css`
(neumorphic cards/buttons, deliberately flat inputs); provider identity uses SVG logos under
`public/providers/`, never emoji.

## Data

Everything lives under `~/.config/shikidan/` (override: `SKD_CONFIG_DIR`),
directory mode 0700, files mode 0600:

| Path | Owner | Contents |
|---|---|---|
| `secrets.json` | `secrets.ts` | `zaiAuthToken`, `zaiBaseUrl`, `apiToken` |
| `config.json` | `secrets.ts` | `roles` (plan/execute/review and named roles, engine+model), `fallback`, `autoReview`, `chatHome` |
| `jobs.jsonl` | `jobs.ts` | one line per `JobRecord`, latest wins on replay; compacted past 5000 lines |
| `logs/<jobId>.log` | `jobs.ts` | raw stdout+stderr of that job's process, tailed live, redacted on every read |
| `chat-queue.json` | `chat-queue.ts` | queued user messages per chat, drained into the next turn |
| `plans.jsonl` | `plans.ts` | Flow-panel plans keyed by session label |
| `runs.jsonl` | `plan-runner.ts` | Flow-panel multi-task runs |
| `archive.jsonl` | `archive.ts` | archived session labels |
| `workflows/<id>/<revision>.json` (+ `latest.json`) | `workflows.ts` | immutable, content-hashed workflow graphs |
| `policies/<revision>.json` (+ `latest.json`) | `workflows.ts` | shared Studio policy/preamble text |
| `workflow-runs/<runId>.json` | `workflow-runner.ts` | one file per Studio run: agents, attempts, checks, status |
| `connections/<id>.json` | `agent-connections.ts` | non-built-in AI connections |
| `worker-claude/`, `worker-codex/` | `worker-profile.ts` | isolated profile for `glm`/`codex` headless jobs |
| `chat-claude/` | `chat-profile.ts` | isolated profile for `glm`-engine chats (`CLAUDE_CONFIG_DIR`) |
| `drops/` | `drops.ts` | copies of files dropped onto a terminal pane when the original can't be found; `drops/<person>/` holds files attached in chat |

## Routes

Guard column: **gate** = `gate` (team mode off: the same as **local**; on: see Security model →
Team mode). Every route marked **local** runs through `gate` too. **local** = `requireLocal` (browser same-origin, or the Bearer-token allowlist —
marked **+token**); **local (manual)** = an inline `localRequestAllowed` check with the same 403
shape but no token bypass; **local+origin** = the terminal WebSocket's own guard; **none** = no guard
at all (never returns anything secret).

### Page, health, static

| Method | Path | Body | Response | Guard |
|---|---|---|---|---|
| GET | `/` | — | HTML shell | local (manual) |
| GET | `/js/:file` | — | transpiled `client/*.ts`/`.tsx` as JS, or its co-emitted CSS if `:file` ends `.css` | none |
| GET | `/lanes`, `/dispatch`, `/terminals`, `/review`, `/settings` | — | 302 → `/` | local (manual) |
| GET | `/studio` | — | 302 → `/?screen=studio` | local (manual) |
| GET | `/api/health` | — | `{ ok: true }` | none |
| GET | (static) `public/**` | — | file bytes, `cache-control: no-cache` | none |

### Sign-in and users (`server/routes/auth.ts`, `server/routes/users.ts`)

| Method | Path | Body | Response | Guard |
|---|---|---|---|---|
| POST | `/api/auth/login` | `{email, password}` | `{user}` and `Set-Cookie`, or `400`/`401`/`409`/`429`/`503` | local (manual) |
| GET | `/api/auth/me` | — | `{teamMode, via, role, user, userId, terminal}` | gate, members too |
| POST | `/api/auth/logout` | — | `{ok}`, clears the cookie | gate, members too |
| POST | `/api/auth/password` | `{current, next}` | `{user}` and a new cookie, or `400`/`401`/`403`/`429`/`503`; session only | gate, members too |
| GET | `/api/auth/status` | — | `{on, plugin, pluginState, users, admins, sessions, firstAdmin}` | gate |
| POST | `/api/auth/on` | `{email?, password?, name?, owner?}` | team mode on, or `401`/`409` | gate |
| POST | `/api/auth/off` | — | team mode off, every session ended, or `409` | gate |
| GET | `/api/users` | — | `{users: (PublicUser & {chats, lastActive, removalUnconfirmed?, resetUnconfirmed?})[], removed}` | gate |
| GET | `/api/users/password` | — | `{password}`, a generated one | gate |
| POST | `/api/users` | `{name, email, role, password}` | `{user}` or `400`/`409` with `field` | gate |
| GET | `/api/users/:id/impact` | query `role` | `{stops: {id, name, preset}[], chats}` | gate |
| PUT | `/api/users/:id/role` | `{role}` | `{user}` (the role they already have changes nothing), `400` for an unknown role, or `409` for the owner (any role) and the last admin | gate |
| POST | `/api/users/:id/reset` | `{password?}` | `{user, password?}`; signs the person out everywhere; a chosen password outside 10–200 characters answers 400 before anyone is signed out | gate |
| DELETE | `/api/users/:id` | — | `{ok, removedBots}`, or `409` for yourself, the owner and the last admin | gate |

Every `/api/users*` write, `GET /api/users/password` and `/api/auth/on|off` refuse a turn token (403
`PEOPLE_LOCKED`). While team
mode is off the users routes work once the plugin is installed and on, else 409 `Install and turn on
the sign-in plugin first.`. Once core's own checks pass (yourself, the owner, an unknown role, a role
the person already has, by the plugin's current `users.get` answer rather than the cache), access is
revoked before the plugin is asked to make the change: a removal signs the person
out, closes their streams and sockets, ends their terminals and kills their running turns; a reset
signs them out; a role change closes their streams, stops their running turns and asks, and applies
the new role's terminal rule. A change the plugin then refuses doesn't undo that: the person signs in
again and starts their turns again, and a removal that was never sent keeps blocking sign-in (see
below). A write the plugin may have applied without answering, or couldn't be
sent because the plugin is down or hung, gets 503 `The change may still have gone through. Check the
list.`, except a role change the plugin couldn't answer `users.get` for: it was never sent, so it gets
503 `Sign-in is unavailable.`. An unconfirmed removal keeps them in `users` with `removalUnconfirmed: true` (built from their
`users-removed.json` entry if the plugin no longer lists them), and their sign-in gets the
wrong-password answer and counts as a failed try whatever the password. The mark ends when a repeated
`DELETE` is confirmed, which then removes their personal bots, or when a confirmed reset takes it back,
since the admin is letting them in again. A plugin `not-found` on a role change or reset of that person,
or a recheck that no longer finds them, confirms the removal the same way only while the plugin's
`users.count` shows at least one admin, so an empty or wrong store keeps the mark; the route still
answers 404. The Users screen offers only Remove again on that row. An unconfirmed reset
sets `resetUnconfirmed: true` (kept in `users-reset-unconfirmed.json`) until a reset or removal is
confirmed.

### Jobs (`server/routes/jobs.ts`) — all **local**; GET and POST anywhere under `/api/jobs*` also accept the Bearer token (PATCH and DELETE do not — those two routes below are browser-origin only)

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/jobs` | `{engine, cwd, prompt, label?, worktree?, terminalId?, model?, purpose?:'chat', edit?, project?, chat?, chatTurn?, reason?, reviewOf?}` | `JobRecord` or `400/409/422 {error}` |
| GET | `/api/jobs` | query `chat?` | `{ jobs: (JobRecord & {currentActivity})[] }`, secrets redacted |
| PATCH | `/api/jobs/:id` | `{titleLocked?:true, label?, project?}` (chat roots only) | updated `JobRecord` or `400/404` |
| GET | `/api/jobs/:id/activity` | — | `{status, currentActivity, events: ActivityEvent[]}` (redacted, max 50) |
| GET | `/api/jobs/:id/log` | — | full redacted log, `text/plain` |
| GET | `/api/jobs/:id/stream` | — | SSE tail + live updates, 15s heartbeat, redacted |
| GET | `/api/jobs/:id/thread` | query `leaf?`, `have?` | `{rootId, engine, running, sessionId, canReply, messages, turns, from}`; `turns` is `{id, rev, settled}[]` in chain order, each `rev` covering that turn and every turn before it. With `have=<count>.<rev of turn count>` matching, `from` is that count and `messages` holds only later turns; otherwise `from` is 0 and `messages` is the whole chat |
| POST | `/api/jobs/:id/reply` | `{message}` | new `JobRecord`; chat thread already replying → `202 {queued:true, item}`; or `400/404/409` (see **The chat**) |
| GET | `/api/jobs/:id/queue` | — | `{items: ChatQueueItem[]}` for that thread's root, or `404` |
| DELETE | `/api/jobs/:id/queue/:itemId` | — | `{ok:true}` or `404` |
| POST | `/api/jobs/:id/land` | — | `{landed: string[], base}` or `400/404/409 {error, files?}` |
| POST | `/api/jobs/:id/reviewed` | — | `JobRecord` or `404` |
| POST | `/api/jobs/:id/kill` | — | `{ok:true}` or `404` |

### Chat drops

`POST /api/chat/drops` takes any kind of file, for admins and members alike, and saves a copy in
`drops/<person>/` (folder 0700, file 0600; the owner, the CLI token and solo mode use `drops/admin/`) under a cleaned name of at most
200 bytes behind a random 8-character prefix, so no copy ever takes a deleted copy's name and an old
chat never shows a newer file. Names people see (chips, captions, titles, errors) leave the prefix out.
Terminal drop copies get the same prefix. On macOS an admin's non-image file is answered with the original's path when Spotlight finds
exactly one match; members never get a path outside their folder. Limits:

- Images: 3.75 MB, for everyone.
- Admins: 100 MB a file, no total.
- Members: 25 MB a file (`413 That file is over 25 MB.`) and 500 MB in their folder. An upload that
  would pass 500 MB first deletes the person's oldest drops, by modified time, until it fits; the check,
  the deletions and the write run one at a time per person. A Dev's terminal drops keep their 100 MB a
  file, land in the same folder and count toward the same 500 MB.

A chat turn's guard lets the chat owner's read tools into `drops/<owner>/` and nowhere else in `drops/`.
A turn image whose file was deleted answers `404` on `/api/jobs/:id/images/:n`, and the chat shows the
attachment's name with "No longer stored". A new chat's title, and so its sidebar preview, shows an
attached file by its name, never by its drops path.

### Chat, history, terminals, secrets, roles, models, providers, quota, meta — **local** unless noted

| Method | Path | Body | Response | Token? |
|---|---|---|---|---|
| GET | `/api/chat/home` | — | `ChatHomeStatus` | no |
| PUT | `/api/chat/home` | `{path}` | `{ok, path}` or `400` | no |
| POST | `/api/chat/drops` | multipart `{file, lastModified?}` | `{path}`, or `413` (see **Chat drops**) | no |
| GET | `/api/projects` | — | `{projects}` each with `missing`, `bots`, `roles` | no |
| GET | `/api/projects/repos` | — | `{home, repos: {name, path}[], truncated}` | no |
| POST | `/api/projects` | `{name, description?, repos}` | `{project}` or `400` | no |
| PUT | `/api/projects/:id` | `{name?, description?, repos?}` | `{project}` or `400`/`403`/`404` | no |
| DELETE | `/api/projects/:id` | — | `{ok, removedFrom}` or `403`/`404` | no |
| GET | `/api/history` | — | `{items: HistoryItem[]}` | no |
| POST | `/api/terminals` | `{engine, cwd, cols?, rows?, model?, resumeSessionId?, title?, workflowId?, revision?}` | `TerminalRecord` or `400` | no |
| POST | `/api/terminals/drops` | multipart `{file, lastModified?}` | `{path, original}` or `413` | no |
| GET | `/api/terminals/sessions` | query `cwd` | `{sessions}` or `400` | no |
| GET | `/api/terminals` | — | `{sessions: TerminalRecord[]}` | no |
| GET | `/api/terminals/:id/thread` | — | `{engine, sessionId, running:true, canReply:false, bound, messages}` or `404` | no |
| PATCH | `/api/terminals/:id` | `{title}` | `TerminalRecord` or `400/404` | no |
| DELETE | `/api/terminals/:id` | — | `{ok:true}` or `404` | no |
| WS | `/ws/terminal/:id` | frames: resize / data | pty stream | local+origin only |
| GET | `/api/secrets` | — | `PublicSecretsView` | no |
| POST | `/api/secrets` | `{zaiAuthToken?, zaiBaseUrl?}` | `{ok, ...view}` or `400` | no |
| POST | `/api/secrets/api-token/reveal` | — | `{apiToken}` | no |
| POST | `/api/secrets/api-token/rotate` | — | `{apiToken}` | no |
| GET | `/api/roles` | — | `EngineRoles & {autoReview, fallback}` | yes |
| POST | `/api/roles` | `{plan, execute, review, ...namedRoles, autoReview?, fallback?}` | same, or `400` | no |
| GET | `/api/models` | — | `ModelLists` (per engine) | yes |
| GET | `/api/providers` | — | `{providers: Provider[]}` | yes |
| GET | `/api/quota` | — | `QuotaComposite` | yes |
| GET | `/api/sessions/external` | — | `{sessions: ExternalSession[]}` | no |
| GET | `/api/meta` | — | `{blockClock, tokPerMin, reviewCount}` | yes |

### Bot asks (`server/routes/bot-asks.ts`) — **local**; a turn token in `Authorization` names the asking turn

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/bots/ask` | `{bot, question, chat?}` (`chat` required without a turn token) | `{turn, thread}`, or `400` (`Send bot and question.`, `Send chat with the chat id.`), `403` (a refusal, or `This turn can't ask other bots.`), `409`, `429` |
| GET | `/api/bots/asks` | query `chat` | `{asks: AskTurnView[]}` (`thread`, `turn`, `askedIn`, `bot`, `question`, `status`, `permissions`, `cwd`), or `400` |
| GET | `/api/bots/asks/:turn` | — | `AskStatus` (`status`, `name`, `answer`, `error`, `limit`), or `404 {error: 'ask not found'}` |

`GET /api/jobs/:id/thread` adds `asks` for a visible chat root, and `askedBy {id, name}` and `askedIn {id, title}` for an ask thread. `GET /api/history` chat items carry `asking` (the asked bot's id) while an ask runs.

### Flow / plans / runs (`server/routes/flow.ts`, `runs.ts`) — **local+token** on the paths noted

| Method | Path | Body | Response | Token? |
|---|---|---|---|---|
| GET | `/api/flow` | query `includeArchived?` | `FlowResponse` | yes |
| POST | `/api/flow/:label/archive` | — | archive result | yes |
| POST | `/api/flow/:label/unarchive` | — | unarchive result | yes |
| POST | `/api/flow/:label/plan` | `PlanInput` | `Plan` or `400` | yes |
| PATCH | `/api/flow/:label/plan/:index` | `{status}` | `Plan` or `400/404` | yes |
| POST | `/api/flow/:label/run` | `RunInput` | `Run` or `400/422` | yes |
| GET | `/api/flow/:label/run` | — | `Run` or `404` | yes |
| POST | `/api/flow/:label/run/stop` | — | `{ok}` or error | yes |

### Studio (`server/routes/studio.ts`) — **local**, token-scoped subset noted

| Method | Path | Body | Response | Token? |
|---|---|---|---|---|
| GET | `/api/studio/drafts` | — | `{draft}` | no |
| POST | `/api/studio/drafts` | `{description, engine?, workflow?}` | `DraftJob` | no |
| GET | `/api/studio/drafts/:id` | — | `DraftJob` | no |
| POST | `/api/studio/drafts/:id/stop` | — | `DraftJob` | no |
| GET | `/api/studio/workflows` | — | `{workflows, selected}` | yes |
| POST | `/api/studio/workflows` | `{workflow, expectedRevision?}` | `WorkflowRevision` or `400` | no |
| GET | `/api/studio/workflows/:id/revisions` | — | `{revisions}` | yes |
| POST | `/api/studio/default` | `{id, revision}` | `{ok:true}` | no |
| GET | `/api/studio/policy` | — | `PolicyRevision` | yes |
| GET | `/api/studio/policy/revisions` | — | `{revisions}` | no |
| POST | `/api/studio/policy` | `{template}` | `PolicyRevision` | no |
| POST | `/api/studio/preview` | `{id, revision, nodeId, request}` | `{prompt}` | no |
| GET | `/api/studio/connections` | — | `{builtins, connections, presets, models, roles}` | no |
| POST | `/api/studio/connections` | `AgentConnection` | saved connection | no |
| DELETE | `/api/studio/connections/:id` | — | `{ok:true}`, or `409` while a role or the fallback uses it | no |
| POST | `/api/studio/connections/:id/probe` | — | `skd_capabilities` event or `400` | no |
| GET | `/api/studio/runs` | — | `{runs: summary[]}` | yes |
| POST | `/api/studio/runs` | `{terminalId?, workflowId?, revision?, cwd, request, label, chat?, chatTurn?, engine?, model?}` | `WorkflowRun` | yes |
| GET | `/api/studio/runs/:id` | — | `WorkflowRun` or `404` | yes |
| POST | `/api/studio/runs/:id/stop` | — | result | yes |
| POST | `/api/studio/runs/:id/retry` | — | result | yes |

## Tests

`bun test` across 68 files under `test/`, one file per server module plus one `*-routes.test.ts` per
route file, named and structured to match the module/route file it covers (e.g.
`test/chat-reports.test.ts` against `server/chat-reports.ts`, `test/jobs-routes.test.ts` against
`server/routes/jobs.ts`). `SKD_FAKE_ENGINES=1` (`server/engines.ts` `fakeEnginesEnabled`) substitutes
`/bin/echo`/`/bin/sh` stubs so the suite and local UI dev run without the real `claude`/`codex`
binaries. `test/setup.ts` and `test/fixtures`/`test/support` hold shared harness code.
