# Shikidan

**A simple cockpit for any AI coding agent, extensible with plugins.**

Website: [shikidan.com](https://shikidan.com)

Shikidan is a workspace that runs your AI coding agents from one chat. It isn't tied to one vendor: bring Claude Code, Codex, Grok, GLM (through any Anthropic-compatible endpoint), or any ACP, OpenCode or headless-CLI agent you add under **Studio → Manage AIs → Add an AI**. Extend it with plugin add-ons from a git marketplace, or write your own with the plugin SDK (see [Plugins](#plugins)).

You describe the work in a chat. The chat answers directly, or spins up agents in isolated git worktrees, has a *different* AI family review each code change it makes, and lands it on your branch. (Jobs you start outside the chat, for example with `shiki job new`, skip that automatic review.) Live terminals, a workflow Studio and your whole history sit in the same window.

**What you get:**
- **A CLI for people and agents.** `shiki` drives a running Shikidan from a shell: `shiki status`, `shiki job new "…" --follow`, `shiki attention`, `shiki runs`, `shiki plugin add <git url>`. See [Command line](#command-line).
- **Describe a workflow, get a draft.** In Studio, type what you want into **Describe your workflow** and an AI drafts the steps on an editable canvas. Or start from the default, **pstack Feature** (explore → design → verify the plan → build → cross-family review, with a three-AI design contest when the design is unclear), a template, or scratch. Seven read-only panel flows (pstack Arena, Interrogate, Swarm, How, Why, Reflect, Thermos) are listed beside it.
- **Skills set up for you.** On start, Shikidan links its `skd-dispatch` skill into `~/.claude/skills`, loads the agents, skills and flows that installed plugins contribute, and mirrors Claude's global instructions, skills and agents to Codex so both follow the same rules.

**Example default setup:** Claude Code leads the chat, GLM via z.ai handles cheaper fan-out work, and Codex CLI reviews from the outside. Swap any of them for the agents you already use.

State lives in plain JSON files. No database, no build step.

![Shikidan: one sentence in the chat, a team of AI agents does the work, and a different AI reviews it before it lands](docs/images/demo.gif)

Video (MP4): [docs/images/demo.mp4](docs/images/demo.mp4)

## Quickstart

Paste this in Terminal on a Mac or Linux. It installs Bun if needed, downloads Shikidan into `~/shiki`, starts it and opens it in your browser. Run it again later to update.

```sh
curl -fsSL https://shikidan.com/install.sh | bash
```

Options go after `bash -s --`: `--demo` tries it with stand-in AIs, `--no-start` only installs, and `--dir ~/somewhere` picks another folder under your home directory. For example: `curl -fsSL https://shikidan.com/install.sh | bash -s -- --demo`.

**You need:**
- git (on a Mac, `xcode-select --install`). The installer gets [Bun](https://bun.sh) 1.2+ for you.
- At least one agent CLI installed and signed in (e.g. Claude Code). Chat uses **Claude Code** by default:
  - Claude Code: install it (https://docs.anthropic.com/en/docs/claude-code), then run `claude` once to sign in
  - Codex (optional, the cross-family reviewer): install the Codex CLI, then `codex login`
  - GLM (optional): a z.ai API key, see below
- macOS or Linux. On Windows, use WSL2: see [Install on Windows](docs/install-windows.md).

Rather do it by hand:

```sh
git clone https://github.com/LynchzDEV/shiki.git
cd shiki
bun install
bun start            # port taken? SKD_PORT=7778 bun start
```

Open http://127.0.0.1:7777. Chats run in **Chat home**, the folder that holds your projects. Shikidan works it out from your projects. On a fresh install, set it in Settings → Chat home, or run `shiki chat-home set ~/code`. It must be a folder under your home directory.

### Connect your AIs
| AI | Setup |
|---|---|
| Claude Code | Nothing more to do once `claude` is installed and signed in. It's the default chat AI. |
| GLM | **Studio** (top right) → Manage AIs → GLM: paste the z.ai base URL `https://api.z.ai/api/anthropic` and your API key |
| Codex | `codex login` once in any terminal |
| Grok (Grok Build) | Install the `grok` CLI and sign in, then **Studio** → Manage AIs → **Add an AI** → **Grok Build** (preset: ACP agent · `grok`) → **Save connection**, then **Check connection**. Shikidan reads its model list and weekly usage. |
| Others | Studio → Manage AIs → Add an AI (ACP agent, OpenCode, or a headless CLI) |

Check what's connected: `bun cli/shiki.ts status` (or `shiki status` after `bun link`, with `~/.bun/bin` on your PATH).

> If the first reply fails with `Claude Code native binary not found`, Claude Code isn't installed or isn't on PATH. Install it, or pick a bot that uses another AI.

### Just looking? Try it with no accounts
```sh
SKD_FAKE_ENGINES=1 SKD_CONFIG_DIR=$(mktemp -d) bun start
```
This swaps every AI for harmless stand-ins so you can click through chat, agents, Flow and Studio.

> Heads-up: Shikidan links a Claude Code skill into `~/.claude/skills/` and mirrors your Claude instructions into `~/.codex/` (backing up anything it replaces). State lives in `~/.config/shikidan`.

## A tour

### Chat

Every chat is with a bot. New chat opens with your last bot picked and the cursor in the message box, so you can just type. The bot chip in the composer opens the list of bots you can start, grouped into Recent, My bots, Presets and General bots, with a search box once there are 8 or more. Each row shows what the bot can do: Talk only, Reads files, or Full access (red). Hover or arrow onto a row to see its AI, projects and instructions. Your recent bots also sit under the New chat tagline for one-click picks. Inside a chat the bot is fixed; start a new chat to use another.

- **Replies stream in** as they are written. While the AI works you see a live `Thinking · 4s` / `Writing · 12s` line and a single fading line with the step it is on (`Reading client/chat.ts`, `Running bun test`). When it finishes, the steps fold under `Worked 39s · used 4 tools`.
- **Full markdown**: links, tables, code blocks, lists. Model output is sanitized before it reaches the page.
- **Agents**: when the work is bigger than a reply, the chat spawns agents. The reply grows a team card with one row per agent (AI, model, why it was picked, and its state: Running, In review, Landed, Needs you). Agents report back into the chat on their own; their reports show as a compact row with a **Show report** toggle.
- **Write while it replies**: a message you send while a Claude or GLM bot is replying goes straight into that reply: the bot stops what it is doing (a running command is cut off) and reads your message right away. Otherwise (another AI, another mode, a group chat, someone else's reply) it waits under the conversation and sends when the reply is done.
- **Scheduled tasks**: ask a bot "every Monday at 9, send me the page stats", or use the clock button at the top of the chat, and the bot does it on its own at that time. Results arrive in the same chat. Tasks run while Shikidan is on; one that was missed runs once when Shikidan starts.
- **Safety net**: every code change is reviewed by a different AI family before it lands, a failed step is retried up to three times on different AIs, and the chat never pushes or deploys.

### Agents and Flow

The **Agents** button (top right) opens a drawer that follows the chat you are in. Each agent is one row with its AI, running time and status, plus one grey line showing what it is doing right now. Click an agent to open its live log, send it a message, or stop it.

The **Flow** button shows the same work as a graph: nodes for each step and agent, lines that draw in, a flowing dash toward the step that is running, and a pulse on the active node.

### Sidebar and terminals

The sidebar on the left is your bot list. Each bot you have chatted with has one row with its spirit, its name, how long since your last chat and that chat's last line. Click a row to open that chat. Bots you pin come first, in your order. Drag a row in among them to pin it there (with none pinned yet, drop it at the top), drag a pinned row below them to unpin it, or use its menu: right-click, long-press on a phone, or hover and click ⋯. The menu offers Pin to top, Unpin, Move up and Move down. The other bots follow, newest chat first. A deleted bot's old chats keep its name, shown asleep and marked No longer available. Under the bots are your live and recent Terminals. Pin and reorder them the same way as bots. A pin follows the Claude session, and a pinned terminal stays in the list after it ends on its own or gets old, for as long as it is in your history. Closing it yourself unpins it. A pin stays saved even while its row is missing from the history, and comes back with it. The footer opens Bots, Connectors and Marketplace, then your account. Every past chat and session is under the search button. From 900px wide the list starts open at 264px, and the toggle folds it to a slim strip of bot spirits. On a phone the list is the first screen.

**New terminal** opens Claude Code, GLM, Codex or any connected agent in a real terminal, in any folder under your home. Terminals live in the sidebar next to your chats:

- double-click a name to rename it, hover for the × to end it
- drag a terminal onto the screen to open it beside or below the current one
- each terminal has a small bar in its corner with its name, a Live indicator and Find (⌘F)
- links are clickable, and dropping files types their paths at the prompt

### Studio

**Studio** (top right) is where you shape how your AI team works:

- **Workflows**: describe one and an AI drafts it, or start from the default (**pstack Feature**: explore → design → verify → build → cross-family review), a template, or scratch. Steps sit on a canvas with success, failure and needs-help branches. Each step shows what it does and which AI does it (a role from **Manage AIs → Roles**, **In Session**, or a pinned AI and model), and can carry skills, tools and acceptance checks. While a workflow runs, the canvas shows which steps passed, which one is running, and where it failed.
- **Manage AIs**: the **Roles** section (which AI and model plays plan, execute, review and any role you add, plus the **Fallback AI** that takes over when a step's AI cannot start), then every connected AI with its usage, the roles it plays, its models and its settings.
- **Runs**: every run with its attempts, evidence and checks.
- **Rules**: the core rules every step follows.

### Plugins

**Marketplace** (sidebar footer) adds plugins from git. Add a marketplace link (for example `https://github.com/LynchzDEV/skd-marketplace`), pick a plugin and install it; it then shows under **Plugins** at the top of the sidebar. The first plugin, **ClickUp board**, shows a ClickUp board and starts a chat or terminal on any task, with a dossier of the task (description, subtasks, comments, linked tasks, fields) attached for the AI to read first.

- **Isolated** plugins run under the macOS sandbox: they reach only the hosts they declared, read only their own bundle and data folder, never see your other secrets, and draw their screen in a locked frame. Isolated plugins that use the network need Bun 1.2.23 or newer (`bun upgrade`).
- **Trusted** plugins load straight into Shikidan and get full access, so installing one asks you to confirm you trust it.
- A plugin that runs card-queue flows can offer an **Auto-pick the recommended design** switch (`autoPick`, off by default). On, the queue takes the variant the mockup step recommends and keeps building instead of waiting for you to pick.
- With `pluginApi: 3` a plugin can also offer **bot tools** (off for everyone until an admin ticks them), learn **who is asking** on every call, hold a **live connection** (`sockets`) for its screen, and open its screen to **team members** (`members`). Details: `docs/SPEC.md`, Plugins.
- A plugin can open the launcher for a chat or terminal, never start one on its own. Its task context is saved in the session folder under `.shikidan/` (kept out of git through `.git/info/exclude`).

Write your own: start from [skd-plugin-template](https://github.com/LynchzDEV/skd-plugin-template) and the [skd-plugin-sdk](https://github.com/LynchzDEV/skd-plugin-sdk) guide. Design: `docs/superpowers/specs/2026-10-04-plugins-marketplace-design.md`.

### History

The **search** button at the top of the sidebar opens one searchable list of your history: chats, live terminals, earlier Claude Code sessions (resume one in a terminal), and Claude or Codex sessions you started outside Shikidan. Only real sessions are listed: Shikidan's own agents, background helpers, MCP servers and non-interactive runs are left out.

### Usage

The top bar shows each provider's usage in the same place:

| Provider | What you see | Source |
|---|---|---|
| Claude Code | 5-hour window, weekly underneath | `ccstatusline` cache when under 12 hours old, otherwise a labelled `ccusage` estimate |
| GLM | 5-hour window | z.ai monitor API |
| Codex | Weekly window | Codex CLI account API |

Reset times appear on hover.

## Configuration

Shikidan needs no config file. These environment variables change its behaviour:

| Variable | Default | What it does |
|---|---|---|
| `SKD_PORT` | `7777` | Port to listen on (always on `127.0.0.1`) |
| `SKD_CONFIG_DIR` | `~/.config/shikidan` | Where state, logs and credentials live |
| `SKD_LOG` | quiet | `verbose` logs every request, not just changes and errors |
| `SKD_FAKE_ENGINES` | off | `1` swaps the AI CLIs for harmless stand-ins, for development and tests |

### Server log

`bun start` prints one line per event, prefixed with the local time:

```
12:04:31  job started  say-hi html · glm/glm-5.3 · 56c345dc
12:04:31  POST /api/jobs 200 17ms
12:05:43  job done  say-hi html · 1m12s · 56c345dc
12:06:02  GET /api/nope 404 1ms
```

By default it logs jobs starting and finishing, requests that change something, and every failed request. The chat and sidebar poll in the background every few seconds, so ordinary reads stay quiet unless you run `SKD_LOG=verbose bun start`. Request bodies and query strings are never printed.

## Upgrading from Mission Control

Pull and restart; nothing has to be moved by hand.

- **Settings and data**: on its first start Shikidan moves `~/.config/mission-control` to `~/.config/shikidan` and leaves a link at the old path. If `~/.config/shikidan` already exists it is used and the old folder is left alone.
- **Environment**: the old `MISSION_CONTROL_*` and `MC_*` names still work, and `SKD_*` wins when both are set. Jobs, terminals and plugins are given both names.
- **History**: browser settings (theme, layout, last project) carry over once, and job logs, runs and repo session folders (`.mission-control/`) from before the rename still read.
- **Skill**: the skill is now `skd-dispatch`. The next start links it and removes the stale `mc-dispatch` link; rename `mc-dispatch` in your own notes, such as `~/.claude/CLAUDE.md`.
- **CLI**: the command is now `shiki`. Run `bun link` again; an old `mctl` link points at a file that no longer exists.
- **Windows**: re-run `install-autostart.ps1`. It replaces the `Mission Control` task with `Shikidan`, and keeps using `~/mission-control` when that is where your clone is.

## Command line

`shiki` drives a running Shikidan from a shell, for people and for AI agents. Install it once with `bun link` in the repo, then run `shiki` (banner, version and every command) or `shiki <group> --help`, e.g. `shiki job --help`. `shiki --version` prints the version. For the manual page, link it once with `mkdir -p ~/.local/share/man/man1 && ln -sfn "$PWD/man/shiki.1" ~/.local/share/man/man1/shiki.1`, then `man shiki`.

```sh
shiki status                          # up/down, usage per provider, role -> engine
shiki jobs --limit 10                 # newest jobs
shiki job new "Fix the flaky test" --cwd ~/code/app --follow
shiki attention                       # what is waiting on you
shiki runs                            # workflow runs
shiki plugin add https://github.com/LynchzDEV/skd-plugin-clickup --yes
shiki clickup board main              # the board, saved filters applied
shiki clickup filter add main Assignee "is any of" --value Me
shiki clickup start 86d4ccpu2 --board main   # chat with the task dossier attached
shiki queue add clickup-board 86d4ccpu2 --repo ~/code/app   # build it when its turn comes
shiki queue add clickup-board 86d4ccpu2 --repo ~/klangtech   # a folder of repos: the plan picks which (or pass --repos api,backoffice)
shiki queue parallel 2                # build up to 2 cards at once (1 to 4, default 1)
shiki queue requeue <id>              # a failed card resumes the run it failed in; --fresh starts a new run
```

**At once** on the Queue screen, or `shiki queue parallel <n>`, lets up to four cards build at the same time (default 1), but keep it at 1 for projects whose worktrees share one test database, because two cards running tests at once deadlock there.

**When a card hits a problem**, the queue tries to fix it before it stops and asks for you:

- An automatic ship stage whose command fails (could not start, timed out, non-zero exit) starts one Recover agent (Claude Opus) in the card's worktree. It reads the log, repairs the environment and tooling, and the stage runs again, up to 3 attempts. The card stays Shipping, its row says `Recovering, attempt 1 of 3`, and Watch shows the agent. Retry stage starts the count again. A production stage behind a button is never recovered, and neither is a stage you stopped, a restart, a bad `<stage>.json` or a failed post.
- A build run that ends with no questions gets the same agent, up to 2 attempts, and then resumes.
- If the agent finds the card's own code is wrong, the card is rebuilt once with that finding, and fails with it the second time.
- If the engine itself is down (a usage limit, say), no attempt is spent: the card fails with the outage, and Retry stage or Resume picks it up later. A restart never starts a Recover agent for work it interrupted; a stage that starts after the restart and then fails is recovered like any other.

The Recover agent's Claude session starts with a deny list covering `kamal`, `git push`, the ship scripts and the land start route, and Shikidan will not move it to another engine or add steps to its run. This is a guard on command text, not a sandbox: a script that calls one of them under another name is only stopped by the agent's rules, and an ordinary command whose text matches, such as `git stash push` or a path like `.github/workflows/push.yml`, is refused too. The agent also holds no lock while it works, so where worktrees share a test database, tests it runs can still clash with another card's. It is not allowed to drop that database.

**Questions go to the right person.** An agent tags each question. `biz:` is a product or business decision, written in plain Thai, and goes on the card. Everything else, tagged `tech:` or untagged, stays in Shikidan: the row says **Needs your answer** with a box to reply in, nothing is posted on the card, and you send the answer from there (`POST /api/queue/<id>/answer` with `{ "text": "..." }`). Your answer never rebuilds the card: a build run resumes where it stopped with your answer, and a ship stage gets its next recovery attempt with it (that counts toward the 3, and if those are used up your answer buys one more). When a run asks both, the technical questions come first; the business ones go into your answer's file and into the resumed run, and the agent asks them again if it still needs them.

- `--json` prints the server's JSON as one document (NDJSON for `job follow` and `job new --follow`); every command supports it.
- `--url` > `SKD_URL` > `http://127.0.0.1:7777`. Local URLs need no token. For other URLs set `SKD_TOKEN`; otherwise `apiToken` from `secrets.json` is used when present.
- Exit codes: `0` ok, `1` API error (message on stderr), `2` usage error, `3` Shikidan isn't running.

## The Claude Code skill

`bun install` (and every server start) links each folder under `skills/` into `~/.claude/skills/`, so `git pull` keeps the skills current:

- **`shikidan`** teaches any Claude Code or Codex session to set up, check and run Shikidan: install and first start, connecting AIs and roles, the `shiki` commands for jobs, runs, the queue and plugins, and troubleshooting.
- **`skd-dispatch`** lets a Claude Code session hand work to Shikidan: it plans, dispatches jobs to the right AI, and reviews them, while you watch the jobs in the Agents drawer and the Flow graph.

An existing hand-written skill at one of those paths is moved to `~/.claude/skills-backup/` first, never overwritten. Before anything is installed, an agent working in a fresh clone reads `AGENTS.md` (Claude Code reaches it through `CLAUDE.md`), which walks it through setup step by step.

On the same occasions, Shikidan translates Claude's global instructions, skills and agents for Codex, so both AIs follow the same rules. Codex-incompatible pieces are skipped, and any personal Codex files it replaces are kept under `~/.codex/backup/`.

## Remote access

Shikidan runs on any machine or server you can install Bun on: a laptop, a home server, a cloud VM, or WSL2 on Windows (for example, `bun start` inside WSL on port 7777). The server always binds `127.0.0.1`, so nothing is reachable from outside until you put something in front of it.

The supported way in is [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve), which keeps it inside your private tailnet over HTTPS:

```sh
# on the machine running Shikidan
tailscale serve --bg 7777

# tell Shikidan which Tailscale name and users to accept
SKD_ALLOWED_HOSTS=my-box.your-tailnet.ts.net \
SKD_ALLOWED_USERS=you@example.com \
bun start
```

Then open `https://my-box.your-tailnet.ts.net` from any device on your tailnet. Proxied requests are accepted only when the host is a `*.ts.net` name listed in `SKD_ALLOWED_HOSTS`, the connection comes from loopback (Tailscale on the same machine), and the Tailscale login is listed in `SKD_ALLOWED_USERS`. Anything else that arrives through a proxy is refused, so a generic reverse proxy (nginx, Caddy, etc.) won't work, even with auth in front of it. Turn sharing off with `tailscale serve --https=443 off`.

For a team, you can also serve it on your own domain through a Cloudflare Tunnel with Cloudflare Access in front. It works only while team mode is on, and every request must carry a token Access signed. See [docs/remote-access.md](docs/remote-access.md#your-own-domain-through-cloudflare).

> [!WARNING]
> Shikidan gives **full terminal and agent access** to the machine it runs on: shells, your repos, and every credential the AIs use. Never expose it to the public internet without Cloudflare Access in front (above), and never use `tailscale funnel` for it. Keep it on a private network, behind authentication you control, for users you trust.

## Security

- **Network binding.** The server binds `127.0.0.1` by default. A Host / Origin / Fetch-Metadata guard stops web pages from other origins from reading or driving it. Anyone who can open a local connection on this machine has full control, including other OS user accounts and the agent jobs Shikidan spawns.
- **Credentials** live in the config directory (`0700` folders, `0600` files) and reach the AIs only through their environment. The API token, for scripts and the skill, can be revealed or rotated from the lock button; it grants nothing extra to local callers.
- **Folders.** Jobs and terminals only run in directories that resolve, after symlinks, under your home folder.
- **Plugins.** Plugin routes accept loopback callers only and never accept the API token. Isolated plugins are confined by the OS sandbox and a per-plugin network proxy; trusted plugins have full access and install only after you confirm.
- **Model output** shown in the chat is sanitized: no scripts, styles, forms, embedded images or element ids from a reply reach the page.

## How it is built

```
Bun + Elysia, TypeScript end to end
├── one server-rendered page; Studio is a React island (React Flow canvas)
├── client files bundled on demand by Bun.build, no separate build step
├── bun-pty ↔ xterm.js over WebSocket for terminals
├── the AI CLIs' own JSON streams for live chat, activity and transcripts
└── JSON state in the config directory, no database
```

Transcripts come straight from each engine's own session logs (`~/.claude/projects` and `~/.codex/sessions`). The look is one stylesheet, `public/quiet.css`: a soft neumorphic surface with an Apple-style corner scale (`--r-xs` … `--r-lg`, continuous corners). JetBrains Mono ships with the app under the OFL.

## Development

```sh
bun test                    # full suite, offline, no AI CLIs needed
bun test test/chat-view.test.ts
bun run typecheck:studio    # Studio's React code
SKD_CONFIG_DIR=$(mktemp -d) SKD_PORT=7790 SKD_FAKE_ENGINES=1 bun server/index.ts
```

The last line runs a throwaway copy on another port with an empty config and fake AIs, which leaves your real instance and data alone.

## Docs

- [`docs/SPEC.md`](docs/SPEC.md): the full engineering contract
- [`docs/decisions/`](docs/decisions/): recorded decisions (why bun-pty, how the chat works, the markdown renderer, …)
- [`docs/design/redesign-2-1/`](docs/design/redesign-2-1/): the current design: mockups and [`DECISION.md`](docs/design/redesign-2-1/DECISION.md) for the sidebar, Agents, Flow, Studio, terminal bar and corner scale
- [`docs/design/`](docs/design/): earlier design studies
- [`docs/superpowers/plans/`](docs/superpowers/plans/): implementation plans

## Contributing

Issues and pull requests are welcome. Keep `bun test` green, write TypeScript, add a note in `docs/decisions/` for any new runtime dependency, and use conventional commits (`feat:`, `fix:`, `docs:` …).

## License

[MIT](LICENSE)
