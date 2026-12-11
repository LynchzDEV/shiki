# Switch AI mid-chat and per terminal: design

Date: 2026-12-11. Status: draft, waiting for the owner's approval.

## Why

When a Claude subscription hits its usage limit in the middle of work, the owner wants to keep going on another Claude account or another AI from inside that chat or terminal. Today that means leaving the chat to change a bot's settings or the active account for everything.

## How it works today

- **Named Claude accounts** (`server/claude-accounts.ts`): codes from `claude setup-token`, used as `CLAUDE_CODE_OAUTH_TOKEN`. A bot pins one with engine `claude:<name>`; everything else on Claude uses the active account (`shiki claude-accounts use`). Only the token changes, so every account shares `~/.claude` and its session transcripts.
- **A bot has one AI**: `engine` plus `model` and `allowedModels` (`server/bots.ts:41-43`). A bot turn runs on `turn.overrides.engine`; Shiki runs on the engine the client sent when the chat was created (`server/jobs.ts`, `turnEngine`). Shiki chats already keep a per-chat model in `localStorage` (`client/chat.ts`, `replyChoices`).
- **Bot rules** (`server/bot-validation.ts`): named Claude accounts are admin-only (line 97); always-edit AIs (Codex and other non-bridged engines) need Full access (line 80) and are admin-only (line 98); members may run only bridged, non-named engines (`memberMayRun`, `server/bots.ts:209`).
- **Terminals** start Claude with the active account's token (`server/terminals.ts:260-270`) and can reopen a session with `--resume <id>` (`server/terminals.ts:148`).
- **Claude limits are not detected.** `server/engine-availability.ts` returns early for `claude`; a turn that hits the limit just fails with Claude Code's message.
- **Groups already move a conversation between AIs**: a speaker gets the messages it didn't see as text (`groupItems`, `groupPrompt` in `server/group-flush.ts`) and resumes its own session when it has one (`speakerSession`).
- On the owner's machine, `claude` resolves to Omarchy's dispatcher (`omarchy-agent-account-exec`), so "main" is whatever Omarchy account is selected. This design does not use that: Shikidan also runs on macOS and WSL.

## Goals

1. **Terminal account picker.** A Claude terminal shows which account it runs on (main or a named account) and can switch. Switching stops Claude and starts it again with `--resume <sessionId>` on the chosen account, so the conversation continues. Only that terminal changes; the active account does not.
2. **A bot lists several AIs.** In bot settings, "AI and model" becomes a multi-select. Each entry is an engine (`claude`, `claude:<name>`, `glm`, `codex`, a connection id). The first entry is the default.
3. **Switch inside a chat.** A one-bot chat shows a switcher with the bot's AIs. Picking one makes the next message and the ones after it run on that AI. Shiki's switcher lists every signed-in AI the person's role may use (named accounts for admins only).
4. **"Continue on …" after a limit.** When a Claude turn fails because of a usage limit, the failed reply shows a button "Continue on <next AI in the list>". Clicking it re-sends the same message on that AI and makes it the chat's AI from then on. Members see named accounts the bot lists too (see "Members and named accounts").
5. **CLI parity**: every new action has a `shiki` command and a line in `man/shiki.1` (repo rule).

## Non-goals

- Switching without a click, or a check before sending that predicts a limit.
- Group chats: each bot in a group keeps its default AI.
- Workflows, roles, the build queue and Codex terminals: unchanged, still on the active account.
- Reading Omarchy's account list.

## Anti-goals (a failure even if it works)

- Spending another account's limit without the person choosing it.
- Losing the conversation when switching.
- A member reaching an AI their role may not use through the switcher, a stale client, or a hand-made request.

## Decisions

### Bot data: `engines` list, `engine` kept as the default

Add `engines: string[]` to the bot schema (1 to 8 entries, no duplicates). `engines[0]` is the default and `engine` always equals it, so code that reads `engine` keeps working. A bot on disk without `engines` loads as `[engine]`. Personal bots made from a preset take the preset's list, as they take its engine today.

Validation runs every entry through today's single-engine rules: signed in, named accounts admin-only, always-edit AIs admin-only and Full access required. A bot whose list includes an always-edit AI therefore needs Full access.

The model stays one field and applies to the default AI only. A switched-to AI runs on its own default model. (Considered: a model per entry. Dropped: it doubles the settings form for a rare need.)

### Which AI a chat turn uses: from the turns, no new store

Each turn's job records its base engine, but not the Claude account: `server/jobs.ts:899` and `server/bot-turn.ts:37` store `claude` for `claude:personal`. So a turn also records the full engine it ran on (for example `claude:personal`) in a new field. A new message runs on the engine sent with it, when the client sends one; otherwise on the engine of the turn it continues; otherwise on the bot's default.

Chats are trees (`prevTurnId`, `versionOf`, `branchFrom`). "The turn it continues" is the parent turn on the branch being continued, not the newest turn by time. An edit or regenerate runs on the switcher's current pick, which is what the person sees selected. When the nearest session on that path belongs to another family, or can't be forked at the edited message (`resumeForPlacement`, `server/routes/jobs.ts:234-243`, only forks within Claude's own session files), the turn starts fresh with a text hand-over of the path from the root to that parent. Edits are never refused because of a switch. The server rejects an engine that is not in the bot's current list (or, for Shiki, not allowed for the person's role) with a 409 and a plain message. If the bot's list changed and the last turn's engine is gone, the chat falls back to the default.

(Considered: a `chatEngine` field on the chat's first job. Dropped: it is a second source of truth next to the turns, and the turns already show which AI answered each message.)

### Members and named accounts (owner's decision, 2026-12-11)

The bot's list decides. Everyone a bot is shared with sees every entry in its switcher and on the "Continue on …" button, named Claude accounts included: the admin opted in by listing the account. This matches today, where a member already runs on a shared preset's `claude:<name>` engine (`memberMayRun` only applies to bots made from Blank, `server/bots.ts:233`). Members still can't put a named account in a list themselves: a Blank bot's entries go through the same admin-only check as today. Shiki has no list an admin chose, so its switcher keeps named accounts for admins only. The server rejects any engine outside these rules with a 409.

### Carrying the conversation across

- **Same family, Claude account to Claude account**: resume the same session. Only the token changes, and the transcript stays in `~/.claude`.
- **Different family** (for example Claude to GLM or Codex), or a resume that fails: the new AI starts a fresh session whose prompt includes the earlier conversation of that branch as text. Later turns on that AI resume its own session and get only the messages it missed, as group speakers do.

The group packer is too small for this: it keeps final answers only, caps each at 4,000 characters and the whole history at 24,000 (`server/group-route.ts:8-10`). A chat long enough to hit a limit would arrive as a few final answers. So the one-bot hand-over is its own packer, reusing the group code that reads turns (`groupItems`) but not its caps:
- every message on the branch, oldest dropped first only past a budget of about 200,000 characters (roughly 50k tokens), with a line saying how many were left out;
- per assistant turn, a short list of the tools it ran with their file paths or commands (`Edit server/x.ts`, `Bash bun test`), so the new AI knows what was already done;
- for "Continue on …", the failed turn's partial output and its tool list, marked as cut off by the limit, with a plain instruction to check the files' current state before redoing an edit.

(Considered: reusing `groupPrompt` as is. Dropped: its caps lose most of a long chat. Considered: summarising with the compaction step. Dropped: slower, and it needs a model call on the very account that just ran out.)

### Detecting a Claude limit

One pure function reads a failed Claude turn's final output and returns `{ limited: true, resetsAt?: string }` or `{ limited: false }`. A limited failed turn is stored with a `limit` marker on the job record, which drives the button in goal 4. The exact wording must come from real Claude Code 2.1.x output: none was found in this machine's logs. The builder captures it (for example from a turn on a spent account, or Claude Code's own source and strings) and covers each known wording in unit tests. A wording the function does not know falls back to today's plain error, never to a wrong button.

### Terminal account switch

The terminal record gets `account: string | null` (null means main, or the active account when the terminal started). It applies only to Claude terminals, not Codex, GLM or connection terminals. `record.sessionId` is set once at start (`server/terminals.ts:287`, `:315`) and goes stale after `/clear` or `/resume` inside the terminal, so the terminal tracks its live session: the newest transcript in the terminal's project folder written by this pty since it started. A new route stops the pty and starts it again with `resumeSessionId` set to that live session and the chosen account's token. Named accounts are admin-only, as for bots. If resume fails, the terminal starts fresh and says so in the terminal. Command: `shiki terminal account <id> <name|main>`.

## Sketches

Chat header, a bot with three AIs:

```
[mochi] Dev helper        AI: Claude ▾          ← switcher
                              ✓ Claude (main)    default
                                Claude · personal
                                GLM
```

A failed turn after a limit:

```
Claude hit its usage limit. Resets 3pm.
[ Continue on Claude · personal ]   [ Pick another AI ▾ ]
```

Terminal header:

```
claude — ~/Work/api     Account: main ▾   (switching restarts and resumes this session)
```

Exact placement follows the existing chat header, composer and terminal header patterns; it is the builder's call.

## Constraints

- Team mode: `server/gate.ts` decides every request; a new route used by members needs adding to the member allowlist there. Server-side checks enforce the role rules, not the client.
- `bun test` runs offline with fake engines; real-browser tests need `CHROMIUM_PATH`. Never test against the real instance (port 7777, `~/.config/shikidan`).
- Never run `bun install` in a git worktree (its postinstall relinks `~/.claude/skills`).
- Server changes need a restart of the real instance; tell the owner.

## Order of work

Each step ships on its own and is testable:

1. Limit detection function and the job's `limit` marker, with tests.
2. Terminal account switch: server route, CLI, man line, terminal header picker.
3. Bot `engines`: schema, load fallback, validation, settings multi-select, `shiki bots add|edit --engines a,b,c`, man line.
4. Chat switcher: engine on a new message, server check, cross-family hand-over, Shiki's list, `shiki job reply <id> --engine <e>`, man line.
5. "Continue on …" button: re-send on the next AI in the list. CLI: `shiki job retry <id> --engine <e>` or the closest existing command.

## Left to the builder

UI placement and wording within existing patterns; exact route names; how the one-bot hand-over reuses the group item builder (shared helper or a small adapter); test layout following the repo's existing tests.
