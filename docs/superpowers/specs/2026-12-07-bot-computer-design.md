# Bot computer: each person's bots get their own PC

Status: **design, waiting for the owner's approval**. Date: 2026-12-07.

- **Evidence:** `2026-12-07-bot-computer-spike/`. That folder holds the hands-on comparison (`RESULTS.md`), the throwaway desktop image (`minimal/`) and the runtime research (`RUNTIME-RESEARCH.md`).
- **Scheduled tasks** are a separate feature, noted at the end.

## Intent

The owner wants Shikidan bots to use a computer the way xAI's Grok Bot does: a full PC, not just a browser.

- The bot works on a desktop with mouse, keyboard and screenshots. It can do jobs on sites and apps that have no API or connector.
- People watch the bot live and can take over, for example to sign in to a site, then hand control back.
- Logins and files stay between tasks.

## Goals

- Each person has their own Linux desktop with Chromium. All of that person's bots share it, along with that person's logins.
- Bots drive it with mouse, keyboard and screenshots, and work on web pages through a structured page reader as well as through pixels.
- A live view in Shikidan, with **Take control** and **Give back**.
- An admin turns the computer on or off per person, in the app and with `shiki`.
- Everything runs on kbot's one machine. At most 2 desktops are awake at once by default. Idle desktops stop and wake on demand, and keep their files and logins.

## Non-goals (v1)

- A password vault, "teach by recording", per-site approval rules, triggers.
- Codex bots. Shikidan doesn't give attached tools to Codex today (`BRIDGE_ENGINES` is Claude and GLM).
- Windows or macOS desktops, and GPU.
- Scheduled tasks. They are the next feature.

## Anti-goals (a failure even if it works)

- A bot, or a desktop, gaining root on kbot.
- A desktop reaching Shikidan, oauth2-proxy, the GCE metadata server, private addresses or another person's desktop.
- Any new port open to the internet, or any viewer path that skips Shikidan's sign-in.
- One person's logged-in sites being usable by another person's bots.
- Any FSL or other non-open licence in the default path. Shikidan is MIT and open source.

## Constraints

- **kbot:** 2 vCPU and 7.7 GB on GCE, with no nested virtualization, in the production project `archemedez`. Only 80 and 443 are open, through Caddy and then Shikidan. Shikidan runs as the non-sudo user `kbot`, and admin bot turns run with no prompts.
- **Shikidan's rules:** every feature ships with a `shiki` command and a `man/shiki.1` line. `bun test` stays offline. New routes are member-denied in `server/gate.ts` until allowlisted.
- **Existing paths to reuse:**
  - Per-turn tools: `resolveBotTurn` → `appGrantFor` → the `shiki_apps` bridge → `POST /api/apps/call`.
  - The per-person actor: `actorAtCreation` and `turnActor` in `server/connectors/actor.ts`.
  - Per-person records: `connector-people.json`.
  - The pattern for an iframe pane: the terminals' split screen.

## Approaches considered

| | Licence | Live view through 443 only | Active RAM / CPU (capped 1 CPU, 2 GB) | Verdict |
|---|---|---|---|---|
| **cua** (desktop + cua-spacesd + viewer) | the daemon and viewer are FSL-1.1 | yes | not measured | Dropped: FSL in an MIT project. |
| **neko** (Apache-2.0, WebRTC) | ok | **no**: the video needs UDP or a non-HTTP TCP port; it failed with UDP blocked | 618 MiB, 38 % | Dropped: it would need a new open port that skips sign-in. |
| **linuxserver webtop** (Selkies, image GPL-3.0) | ok (runs in its own container) | yes, one WebSocket | 523 MiB, 9 % | Close second. Its 3.5 GB image resizes to the viewer's window, and a person's held keys corrupt the bot's input. |
| **Minimal noVNC desktop** (our own image: TigerVNC, XFCE, websockify, noVNC 1.7, Chromium) | GPL parts only inside the container; noVNC's viewer JS is MPL-2.0 | yes, one WebSocket | **451 MiB, 7.5 %** | **Picked.** |
| Bytebot | Apache-2.0 | yes | not measured | Dropped: archived 2025-09. |

The minimal stack is the same shape as Anthropic's own computer-use reference. It was the smallest and fastest in every row: cold start 1.7 s, restart 1.6 s, idle 127 MiB. It uses old, stable parts, and every piece is ours to pin and patch.

## Design

### The desktop image

- **Base image.** Ubuntu 24.04, with:
  - TigerVNC on display `:1`, fixed at 1280×800 and never resized by the viewer;
  - XFCE and a terminal;
  - Chromium (from the xtradeb PPA, because Ubuntu's own package is only a wrapper for the snap);
  - xdotool and scrot;
  - websockify, and noVNC 1.7.0.
- **User.** Runs as the non-root user `bot`. The start-up script is `minimal/start.sh`.
- **Where it lives.** Under `desktop/` in this repo. It is built and versioned with Shikidan, and published as an image for amd64 and arm64.
- **Persistent data.** One named volume per person, holding `/home/bot`: the Chromium profile, downloads and files.
- **Viewer endpoints.**
  - websockify serves VNC over one WebSocket on the container's port 6080.
  - VNC has two passwords. The view-only one is always usable. The full-control one is used only during **Take control**.
  - Both are random per desktop, held by Shikidan, and never shown to bots.

### The runtime on kbot

- **Rootless Podman** under a new OS user `kdesk`, which has no secrets and no sudo.
  - Shikidan, as `kbot`, drives it only through `kdesk`'s Podman API socket.
  - The worst a bot can reach that way is `kdesk`, not root.
- **Each desktop runs with:**
  - its own network namespace;
  - `--dns 1.1.1.1`, because GCE's DNS server is the metadata address, which is fenced;
  - `--cpus 1 --memory 1536m --pids-limit 512`;
  - no added capabilities;
  - the viewer port published on 127.0.0.1 only.
- **A one-time root install on kbot** (needs the owner's OK): an nftables rule matching `kdesk`'s user ID and subuid range. It drops traffic to:
  - 127/8, RFC1918, 169.254/16, 100.64/10;
  - ::1, fe80::/10, fc00::/7.

  It keeps replies to established connections and allows the rest of the internet.
- **The Chromium sandbox.** Docker or Podman's default seccomp profile blocks it, so v1 runs Chromium with `--no-sandbox`. That is a stated residual risk. Before rollout, try a custom seccomp profile that allows only what the Chromium sandbox needs; if it passes on kbot, use it.
- **No gVisor in v1.** It doesn't support rootless Podman with resource limits (gvisor#11543).
- **Other machines (open source).** Shikidan uses any Podman or Docker it finds under the user it runs as.
  - The fence is Linux-only and can't be set up from inside Shikidan. Settings shows "unfenced", and the docs explain.
  - With no runtime at all, the feature shows as unavailable.

### The desktop manager (`server/computers.ts`)

- **An interface with two implementations:** Podman-API, and a fake for `bun test`, which stays offline. It follows `createMcpPool`'s lazy start, idle stop and `stopAll` on shutdown.
- **What it does:** per person, `ensure` (create or start), `stop`, `remove` (container and volume) and `status`.
- **Awake limit.** Set by `computers.maxAwake`, default 2. A request beyond the limit waits in a FIFO queue, and the chat shows "waiting for a free computer".
- **Idle stop.** A desktop stops after `computers.idleMinutes` (default 15) with no bot use, no open viewer and no person in control.
- **One bot per desktop at a time.** A per-desktop lock, held for a bot turn's whole use of the computer. Split chats, `@everyone` and bot asks queue behind it.
- **Shikidan restart and self-update.** Desktops keep running. On start, the manager adopts running desktops by name and label, then applies idle stop again.
- **Removing a person** (`server/routes/users.ts`, next to `endTerminalsOf`): their desktop and volume are deleted, because they hold live logins. **Turning off a person's switch** stops the desktop but keeps the volume until an admin chooses **Delete computer**.

### What bots get

A built-in app `computer`. Like other apps it goes through `appGrantFor` and the `shiki_apps` bridge, and resolves to the **actor's** desktop, using the same actor rule as connectors. In v1 it is offered only in one-bot chats, so the actor is the chat owner (see "Where the computer is offered in v1"). If the actor has no computer, the tools aren't offered.

| Tool | What it does |
|---|---|
| `screenshot` | Returns an MCP `image` block (PNG, 1280×800). |
| `click`, `double_click`, `right_click`, `move`, `drag`, `scroll` | xdotool at x,y, with an optional screenshot after. |
| `type`, `key` | xdotool text and key combinations. |
| `wait` | Up to 10 s. |
| `browser_*` | Playwright MCP inside the desktop, attached to its Chromium over CDP on the container's loopback (never published). It gives structured page snapshots, navigation and form filling. |

**Images reach the bot unflattened.** Today `mcp-pool` `resultText`, the `/api/apps/call` response and `appsServer` turn non-text content into text. All three carry `{type:'image', data, mimeType}` through. This is the first build step, and it is useful on its own.

**A person in control blocks the bot.** While a person holds **Take control**, every computer tool call waits up to 2 minutes, then returns "the person is using the computer".

### Where the computer is offered in v1 (Claude's calls after the builder check)

- **One-bot chats only.** The actor there is the chat owner.
- **Not in group chats.** Every member reads a turn's screenshots, page snapshots and replies, and any member could ask the bot to act on the sender's logged-in sites. That breaks the anti-goal. Revisit with per-turn redaction later.
- **Not in bot asks.** This keeps the existing rule (`app-grant.ts`: non-read-only tools are dropped in ask turns, because no person can approve), so it also blocks prompt injection relayed between bots.
- **Claude bots only.** GLM's support for images in tool results is unverified, and a screenshot tool that can't see is worse than none. Add GLM after a test shows it reads the image.

### The image's lifecycle (Claude's call)

- There is no CI or registry, so each install builds the image locally from `desktop/` (`podman build`), tagged with a hash of that folder.
- When Shikidan starts or updates and the hash has changed, the manager builds the new image in the background. Each desktop switches to it at its next stop and wake; the volume is kept.
- `desktop/` is rebuilt with `--pull` and no cache at least every 7 days, so Chromium security fixes land: on wake, if the image is older than that, and with `shiki computers rebuild`.

### Access and roles

- **A new tool row, `computer`** (allowed, ask or off) per role in **Tools and access**. The default is off for members and on for admins.
  - **ask:** the person approves once per chat turn, not per click, using the existing permission prompt. This needs new per-turn state: one approval covers the rest of that turn's computer calls.
  - A bot also needs `computer` ticked in its settings, as with any other app.
- **The per-person switch is admin only.** It lives in Users ("Computer: on/off"), is stored per person next to their connector records, and is mirrored by `shiki users computer <user> on|off`.
- **Who can watch.** Only the desktop's owner can open its viewer. Admins can stop or delete anyone's computer and see its status, but cannot view it, matching the "own chats only" rule.

### With team mode off (owner requirement)

The feature works fully with team mode off, which is the default for single-user installs.

- **One computer.** There is one person, the owner slot (`OWNER_SLOT`), so there is one computer. Every one-bot chat uses it.
- **No Users screen.** The per-person switch becomes a single on/off in **Settings → Computer**, mirrored by `shiki computers on|off`. `shiki users computer` answers "team mode is off; use shiki computers on|off".
- **No role rows.** There are no roles, so the `computer` row doesn't apply. A bot uses the computer when it has `computer` ticked, as admins do in team mode.
- **Viewer.** It opens for whoever can reach Shikidan, like every other page with team mode off. Its websocket still goes only through Shikidan, and VNC passwords stay server-side.
- **Turning team mode on later.** The existing desktop becomes the owner's. Other people start with their switch off.
- **Tests.** Each step runs its tests with team mode both on and off: actor resolution, the switch, CLI output, the viewer route and the gate.

### The live view

- **Route.** `/computer` (the person's own) and `WS /ws/computer`, proxied by Shikidan to the desktop's websockify on 127.0.0.1.
  - It needs a member row plus an owner check in `gate.ts`.
  - Shikidan supplies the VNC password itself, so the browser never sees it.
  - The viewer page is noVNC, served from Shikidan's `public/vendor/novnc`, under noVNC's MPL-2.0 licence.
- **Panel.**
  - It opens from the chat header ("Computer") and from the account menu.
  - It can sit in a split-screen pane, like a terminal.
  - It shows the state: awake, waking, asleep, waiting for a free computer, bot working, you're in control.
- **Control.** It is view-only by default. **Take control** waits for the current bot action to finish, then switches to the full-control VNC password and pauses the bot's computer tools. **Give back** returns it.

### CLI (`cli/commands/computers.ts`, and `man/shiki.1`)

- `shiki computers`: who has one, and each desktop's state.
- `shiki computers wake|stop <user>`
- `shiki computers remove <user> --yes`
- `shiki users computer <user> on|off`
- `shiki computers config [--max-awake N] [--idle-minutes N]`

### Logs

- A line per bot computer action (tool, time, actor and bot) goes in the turn's activity, like other app calls.
- Screenshots are not stored beyond the turn.

## Build order (each step is useful and testable on its own)

1. **Images through the tool path.** pool, route and bridge.
2. **The computer app, access row, per-person switch, actor resolution and CLI,** against the fake manager.
3. **The real manager.** The Podman API, the queue, idle stop, the lock and the desktop image under `desktop/`.
4. **The live view.** The proxy, the gate rows, the panel, Take control and Give back.
5. **kbot rollout (owner's OK, root steps).** Create `kdesk`, install Podman and the nftables fence, then run the checks below.

## Checks on kbot before turning it on

1. From a desktop, these fail: `169.254.169.254`, `127.0.0.1:7777`, `127.0.0.1:4180`, kbot's VPC IP, another desktop. The internet works.
2. `kdesk`'s cgroup controllers include cpu, memory and pids. The limits hold.
3. Ubuntu 24.04's AppArmor rules on user namespaces allow rootless Podman.
4. Two desktops busy at once: kbot stays responsive, and memory stays under 6 GB in total.
5. The custom seccomp profile lets the Chromium sandbox run (`chrome://sandbox`). If it doesn't, keep `--no-sandbox` and record it.

## Residual risks (stated, accepted for v1 unless the owner says otherwise)

- **A Linux kernel bug could let a desktop escape to `kdesk`, then to the host.** One machine can't give each desktop its own virtual machine.
- **All desktops run as `kdesk`.** An escape from one reaches the others.
- **Chromium may have to run without its own sandbox** (check 5).
- **Admin bots and terminals run as `kbot`.** They can reach `kdesk`'s Podman socket, and so every desktop's files and logins. The same holds for chats today: admins can't open others' chats in the app, but the files are on the same machine.
- **Prompt injection.** A website can try to trick the bot. **ask** mode and watching live help; nothing removes it.

## Left to the builder

- File layout inside `server/` and `client/`, the exact names of the Podman calls, and how the queue is shown in the chat.
- The panel's look. It follows `quiet.css` and the existing terminal panes.
- Whether to use Quadlet units or plain Podman API calls for the containers.

## Next feature: scheduled tasks

Not started. Its open questions:
- Who can create schedules?
- Where do the results go?
- How does a schedule wait for a free computer?
- Are triggers in v1?
