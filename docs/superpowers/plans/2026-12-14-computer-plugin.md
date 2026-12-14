# Computer plugin (`skd-plugin-computer`): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Shikidan plugin that gives each person a Linux desktop their Claude bots drive, a live view with Take control, and a login vault the bot can use without seeing passwords. Accepted on the owner's Mac before kbot.

**Architecture:** Three parts in one repo. `desktop/` is the container image (from the spike's `minimal/`). `helper/` is `desk-helper`, a Bun HTTP server on a Unix socket with a fixed verb list; it is the only thing that runs `docker`/`podman` and holds the vault key. `plugin/` is the trusted Shikidan plugin: bot tools, screen calls and the view socket, all translated into helper verbs.

**Tech Stack:** Bun, TypeScript, `node:crypto` (AES-256-GCM, HMAC-SHA1 for TOTP), Docker or Podman CLI, noVNC 1.7.0 (`@novnc/novnc`), `@playwright/mcp` inside the image, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-07-bot-computer-design.md` (Revision 2 wins). Needs `docs/superpowers/plans/2026-12-14-plugin-tools-and-sockets.md` landed first: it provides `Who`, plugin `tools`, `sockets` and tool images.

## Global Constraints

- Repo: `~/Desktop/kingpinggroup/skd-plugin-computer`, local only, licence MIT. Not pushed or published without the owner's go.
- Manifest `skd-plugin.json`: `id: "computer"`, `runtime: "trusted"`, `pluginApi: 3`, every tool `engines: ["claude"]`.
- Desktop: Ubuntu 24.04, TigerVNC `:1` fixed 1280×800, XFCE, Chromium from the xtradeb PPA, xdotool, scrot, noVNC served by the plugin (not the image), user `bot` uid 1000, no sudo. Chromium flags include `--restore-last-session` and the profile under `/home/bot/chrome-profile`; CDP on `127.0.0.1:9222` inside the container only.
- Container run flags: `--cpus 1 --memory 1536m --pids-limit 512 --shm-size 512m --init --dns 1.1.1.1 --cap-drop ALL`, label `skd.computer=<user slot>`, name `skd-desk-<slot>`, volume `skd-desk-<slot>` on `/home/bot`, **no published ports**.
- Defaults: `maxAwake` 2, `idleMinutes` 15, `controlWaitMs` 120000, `fillLockMs` 30000, `waitMaxMs` 10000, image rebuild when older than 7 days.
- The helper has exactly these verbs and no others: `ensure`, `stop`, `remove`, `status`, `input`, `screenshot`, `page`, `control`, `vault_list`, `vault_save`, `vault_delete`, `vault_fill`, and the stream `view`.
- Vault entries are never returned with their secret by any verb. Secrets never go in logs, command arguments or errors.
- `bun test` is offline: every test uses `FakeRuntime` (Task 2), never a real container. Real-container checks are the Task 8 acceptance script.
- Comments: max 1 line, only for a trap no refactor can express. Decision records / measurements / rationale → commit body or docs/decisions/*.md — NEVER comment blocks.
- Do NOT match the surrounding code's comment density — existing dense files are legacy, not license.
- No `Co-Authored-By` trailers. One commit per task.

## Review Focus

1. A saved login for `https://accounts.example.com` and a page at `https://accounts.example.com.evil.io` or `http://accounts.example.com`: `vault_fill` must refuse (exact origin match: scheme, host, port). Test in Task 5.
2. Two bot turns for the same person at once: the second waits on the per-desktop lock, it does not interleave input. Test in Task 3.
3. A third person's bot asking while 2 desktops are awake: it waits in FIFO order and the tool result says it waited, it does not start a third container. Test in Task 3.
4. The helper restarted while desktops run: it adopts them by label and idle stop still applies. Test in Task 3.
5. A vault file copied off the machine without its key, or with a flipped byte: reading fails closed with `vault can't be read`, never returns partial entries. Test in Task 5.
6. The bot focuses the address bar, a plain text field, or a cross-origin iframe, then calls `vault_fill`: the value must not land there. The fill goes through CDP into the focused element only if it is an `input[type=password]` (for `password`) or an `input` in a form that has one (for `username`), in a frame whose origin matches exactly. Test in Task 5.
7. `page` with a Playwright MCP tool outside the allowlist (`browser_evaluate`, `browser_run_code`, `browser_network_requests`, `browser_file_upload`, anything unknown): refused by the helper. Allowlist: `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_navigate_back`, `browser_wait_for`. Test in Task 4.

---

### Task 1: Repo, manifest and desktop image

**Files:**
- Create: `skd-plugin.json`, `package.json`, `LICENSE`, `README.md`
- Create: `desktop/Dockerfile`, `desktop/start.sh` (from the spike's `minimal/`, with the flags above, adding `socat` to the packages), `desktop/bin/active-origin.mjs`, `desktop/bin/fill.mjs`
- Test: `test/manifest.test.ts`

**Interfaces:**
- Produces: image tag `skd-desk:<first 12 hex of sha256 over desktop/ files, sorted by path>`, computed by `desktop/hash.ts` `export function imageTag(dir: string): Promise<string>`.
- Produces: inside the container, `node /opt/skd/active-origin.mjs` prints the focused tab's origin (e.g. `https://example.com`) or exits 1. It asks CDP `http://127.0.0.1:9222/json/list` and picks the first `type: "page"` target; Chromium lists the active tab first.

- [ ] **Step 1: Write the failing tests:** `manifest.test.ts` › `the manifest parses` (import Shikidan's `parseManifest` by path from `../shiki/server/plugins/manifest.ts`, expect `ok: true`) and › `imageTag changes when a desktop file changes`.
- [ ] **Step 2: Run `bun test`** — FAIL.
- [ ] **Step 3: Implement** the manifest (tools listed in Task 4, socket `view`, screen `plugin/screen.ts`, server `plugin/server.ts`), `imageTag`, and the image. Install Node 22 and `@playwright/mcp` pinned to one version in the image.
- [ ] **Step 4: Run `bun test`** — PASS. Then `colima start` and `docker build -t skd-desk:dev desktop/` on the Mac (arm64): the build succeeds, and `docker run --rm skd-desk:dev chromium --version` prints a version.
- [ ] **Step 5: Smoke-test one real container before building on fakes.** Record each in `scripts/accept-local.md`: Chromium starts (with `--no-sandbox` if the sandbox is refused, and say so); `vncconfig ... AcceptKeyEvents=0` blocks typing from a VNC client; `socat STDIO TCP:127.0.0.1:5901` carries RFB; `/json/list` lists the active tab first; a session cookie survives `docker stop` + `start` with `--restore-last-session`. If one fails, change the plan task that depends on it before going on.
- [ ] **Step 6: Commit** `feat: the plugin manifest and the desktop image`

### Task 2: The runtime seam

**Files:**
- Create: `helper/runtime.ts`, `helper/fake-runtime.ts`
- Test: `test/runtime.test.ts`

**Interfaces:**
- Produces: `export type Runtime = { start(slot: string, image: string): Promise<void>; stop(slot: string): Promise<void>; remove(slot: string): Promise<void>; running(): Promise<string[]>; exec(slot: string, argv: string[], stdin?: Uint8Array): Promise<{ code: number; stdout: Uint8Array }>; stream(slot: string, argv: string[]): { stdin: WritableStream<Uint8Array>; stdout: ReadableStream<Uint8Array>; kill(): void }; build(dir: string, tag: string): Promise<void>; imageAge(tag: string): Promise<number | null> }`.
- Produces: `createCliRuntime(binary: 'docker' | 'podman'): Runtime` (spawns the CLI with an argv array, never a shell) and `FakeRuntime` (in-memory, records calls, `exec` answers from a table the test sets).

- [ ] **Step 1: Write the failing test:** `runtime.test.ts` › `createCliRuntime builds the run argv from the constraints` (inject a fake spawner; assert the argv has every flag in Global Constraints, the label, name and volume, and no `-p`).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run `bun test`** — PASS.
- [ ] **Step 5: Commit** `feat(helper): one seam over docker and podman`

### Task 3: The desktop manager in the helper

**Files:**
- Create: `helper/desks.ts`
- Test: `test/desks.test.ts`

**Interfaces:**
- Consumes: `Runtime` (Task 2).
- Produces: `createDesks(runtime: Runtime, opts: { maxAwake: number; idleMinutes: number; image: () => Promise<string>; now?: () => number }): Desks` with `ensure(slot): Promise<{ waited: boolean }>`, `stop(slot)`, `remove(slot)`, `status(): Promise<Array<{ slot: string; state: 'awake' | 'waking' | 'asleep' | 'queued'; busy: boolean; control: boolean }>>`, `withLock<T>(slot, work: () => Promise<T>): Promise<T>`, `touch(slot)`, `setControl(slot, on: boolean)`, `adopt(): Promise<void>`, `stopAll(): Promise<void>`.

- [ ] **Step 1: Write the failing tests:** › `a third ensure waits until one desktop sleeps` (FIFO, `waited: true`); › `withLock serialises two turns for one slot`; › `idle stop skips a slot with an open view or a person in control`; › `adopt picks up running desktops and idle-stops them later`; › `remove deletes the container and the volume`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** with a timer per slot reset by `touch`. **Step 4: Run `bun test`** — PASS.
- [ ] **Step 5: Commit** `feat(helper): desktops wake, queue, lock and sleep`

### Task 4: The helper's verbs and the bot tools

**Files:**
- Create: `helper/server.ts` (Bun.serve on a Unix socket, path from `SKD_DESK_SOCKET`, mode 0660), `helper/client.ts`
- Create: `plugin/server.ts`, `plugin/tools.ts`, `plugin/people.ts`
- Test: `test/helper-server.test.ts`, `test/plugin-tools.test.ts`

**Interfaces:**
- Consumes: `Desks` (Task 3); `Who`, plugin `tools:` contract and tool images (core plan Tasks 1–2).
- Produces: helper HTTP `POST /<verb>` with JSON `{ slot, ...args }`. Any other path answers 404. `input` args: `{ action: 'click' | 'double_click' | 'right_click' | 'move' | 'drag' | 'scroll' | 'type' | 'key', x?, y?, to_x?, to_y?, dx?, dy?, text?, keys? }`. `screenshot` answers `{ png: <base64> }`. `page` args: `{ tool: string, input: object }`, forwarded to Playwright MCP over `runtime.stream(slot, ['npx','@playwright/mcp','--cdp-endpoint','http://127.0.0.1:9222'])`.
- Produces: `helper/client.ts` `export function helperClient(socketPath: string): HelperClient` with one method per verb.
- Produces: plugin tools `screenshot`, `click`, `double_click`, `right_click`, `move`, `drag`, `scroll`, `type`, `key`, `wait`, `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `vault_list`, `vault_fill`. Each tool method is `tool:<name>` in `plugin/server.ts`. Slot = `who.userId` when `who.team`, else `owner`. Input tools take `screenshot_after?: boolean`; when true the result is `{ text, images: [png] }`.
- Produces: `plugin/people.ts` keeps `{ [userId]: { on: boolean } }` in `ctx.data/people.json`. Methods `people:list`, `people:set` (both refuse unless `who.role === 'admin'` or `!who.team`), and a tool call for a person whose switch is off answers `Your computer is off. Ask an admin to turn it on.`.

- [ ] **Step 1: Write the failing tests:** helper › `unknown verb answers 404` (`/exec`, `/read_file`); › `page refuses a tool outside the allowlist`; › `input builds the xdotool argv` (no shell, `text` passed as one argv item). Plugin › `a tool for a person with the switch off is refused`; › `team off uses the owner slot`; › `screenshot returns an image`; › `wait caps at 10 s`; › `a call while the person is in control waits, then answers "the person is using the computer"` (with `controlWaitMs` set to 50 in the test).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run `bun test`** — PASS.
- [ ] **Step 5: Commit** `feat: bots drive their person's desktop through the helper`

### Task 5: The vault

**Files:**
- Create: `helper/vault.ts`, `helper/totp.ts`
- Modify: `helper/server.ts` (vault verbs, fill lock), `plugin/server.ts` (methods `vault:list`, `vault:save`, `vault:delete` for the screen and CLI; tools `vault_list`, `vault_fill`)
- Test: `test/vault.test.ts`, `test/totp.test.ts`, `test/vault-fill.test.ts`

**Interfaces:**
- Produces: `createVault(file: string, keyFile: string): Vault` with `list(slot): Promise<Array<{ id: string; origin: string; username: string; totp: boolean }>>`, `save(slot, { origin, username, password, totp? }): Promise<string>`, `remove(slot, id)`, `removeAll(slot)`, `secret(slot, id, field: 'username' | 'password' | 'totp'): Promise<string>` (helper-internal, never a verb). File: AES-256-GCM, a fresh 12-byte IV per write, key 32 random bytes in `keyFile` created with mode 0600. `origin` is stored as `new URL(input).origin`.
- Produces: `totp(secretBase32: string, at: number): string`, RFC 6238, 30 s step, 6 digits, SHA-1.
- Produces: helper `vault_fill { slot, id, field }` → runs `node /opt/skd/fill.mjs <field-kind>` in the container with the value on stdin. `fill.mjs` connects to CDP, finds the focused element across frames, and refuses unless the element and its frame meet Review Focus 6 and the frame's origin equals the saved origin (passed as argv). It sets the value with `Input.insertText`. Then the helper sets the fill lock. While the lock holds, `screenshot` and `page` answer `Paused for 30 s after signing in.`. The lock lifts after `fillLockMs` or when a later `active-origin` differs.
- Produces: CLI parity: `shiki plugin call computer vault:save` reads `{ origin, username, password, totp? }` as JSON from stdin.

- [ ] **Step 1: Write the failing tests:** totp › RFC 6238 SHA-1 vectors (`59` → `287082`, `1111111109` → `081804`, secret `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ`). Vault › `save then list never returns the password`; › `a flipped byte fails closed`; › `a missing key file fails closed`. Fill › `refuses a lookalike origin` (the three cases in Review Focus 1); › `refuses when focus is not a password field in a matching frame` (fill.mjs unit tests with a fake CDP target list); › `passes the password through stdin, not argv` (assert on `FakeRuntime` calls); › `screenshot is refused during the fill lock and works after it`; › `vault_list shows only the actor's own entries`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run `bun test`** — PASS.
- [ ] **Step 5: Commit** `feat: a login vault the bot can use without seeing the password`

### Task 6: The screen: computer panel, live view and vault

**Files:**
- Create: `plugin/screen.ts`, `plugin/view.ts` (the `view` socket handler), `plugin/novnc/` (noVNC 1.7.0 core, unmodified, with its licence)
- Modify: `helper/server.ts` (`view` stream, `control` verb)
- Test: `test/view.test.ts`, `test/screen.test.ts`

**Interfaces:**
- Consumes: plugin `sockets` contract (core plan Task 3). No approved mockup exists: match the nearest existing plugin screen and `public/quiet.css` tokens, and list the screen on the decide-later list in the report.
- Produces: socket `view`: opens a helper stream that runs `socat STDIO TCP:127.0.0.1:5901` inside the container and pipes raw RFB both ways. TigerVNC runs with `SecurityTypes None` and listens on the container's loopback only. View-only by default: the helper sets `vncconfig -display :1 -set AcceptPointerEvents=0 -set AcceptKeyEvents=0`; `control { on: true }` waits for the slot lock, then sets both to 1 and calls `desks.setControl(slot, true)`.
- Produces: screen states, exact copy: `Asleep`, `Waking…`, `Waiting for a free computer`, `Bot working`, `You're in control`, `Awake`. Buttons `Take control` / `Give back`, a `Logins` tab (list, add, delete), and an admin `People` tab (switch per person, `Stop`, `Delete computer`). Admins never get a view of another person's desktop.

- [ ] **Step 1: Write the failing tests:** view › `a person can only open their own slot's view` (team on, `who.userId` decides; no slot argument is accepted from the browser); › `bytes pass both ways`; › `take control waits for the bot's lock`. Screen › `the add-login form never echoes the password back` (after save, the list shows origin and username only).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run `bun test`** — PASS.
- [ ] **Step 5: Commit** `feat: watch the desktop live, take control and manage saved logins`

### Task 7: Image lifecycle and helper start-up

**Files:**
- Create: `helper/main.ts` (start, adopt, background rebuild, `stopAll` on SIGTERM), `scripts/run-helper.sh`
- Modify: `README.md` (Mac: `colima start`, then `scripts/run-helper.sh`; Linux: runs as `kdesk`, see Task 9)
- Test: `test/lifecycle.test.ts`

**Interfaces:**
- Consumes: `imageTag` (Task 1), `Runtime.build`, `imageAge`.
- Produces: on start, when the current tag is missing it builds in the background; each desktop switches at its next wake. When `imageAge` > 7 days, it rebuilds with `--pull --no-cache` at the next wake.

- [ ] **Step 1: Write the failing tests:** › `a new tag builds once and a sleeping desktop wakes on it`; › `an image older than 7 days rebuilds with --pull --no-cache`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run `bun test`** — PASS.
- [ ] **Step 5: Commit** `feat(helper): build the image in the background and keep Chromium fresh`

### Task 8: Local acceptance on the Mac

**Files:**
- Create: `scripts/accept-local.md` (the checklist, filled in with results)

- [ ] **Step 1:** `colima start`; start Shikidan from the core plan's branch with a throwaway HOME on port 7833 (probe it first) with the real Claude login; install this plugin with `shiki plugin add file://<repo> --yes`.
- [ ] **Step 2:** For team mode off and on, record each result:
  1. A Claude bot in a one-bot chat opens a site and takes a screenshot the bot describes correctly.
  2. Save a login for a test site in Logins; the bot signs in with `vault_fill`; `grep` the chat log and the job logs for the password: no match.
  3. A lookalike page (`http://127.0.0.1:<port>` served locally, saved login for another origin) is refused.
  4. Watch live, Take control, type, Give back; the bot carries on.
  5. Let it sleep (set `idleMinutes` to 1), wake it: still signed in.
  6. A member with the switch off gets the "Your computer is off" answer.
- [ ] **Step 3: Commit** `docs: local acceptance results`
- [ ] **Step 4:** Report to the owner. **Stop here.** The kbot rollout waits for their go.

### Task 9: kbot rollout (owner's explicit OK, root steps)

Not started until the owner says local is good. It follows the design's "Checks on kbot before turning it on", plus: `desk-helper` runs as `kdesk` under a systemd unit, its socket group lets `kbot` connect, and `kbot` is not in any group that reaches `kdesk`'s Podman socket or the vault key. Its own plan is written then.
