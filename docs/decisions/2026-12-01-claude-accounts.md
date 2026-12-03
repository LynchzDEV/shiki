# Bots on named Claude accounts

See also [2026-12-03-active-claude-account.md](2026-12-03-active-claude-account.md): the "Main login" limit below no longer holds when an active account is picked.

Date: 2026-12-01. Decided with the owner while setting up the team server `kbot`.

## What we wanted

Each person's bot runs on that person's own Claude subscription, so one person's use doesn't eat another's limits. Accounts are not shared.

## What we chose

- An admin adds accounts by name, from the code `claude setup-token` prints while signed in to that account. Codes live in `claude-accounts.json` (0600) and are hidden from logs. No route returns them.
- Each account shows up as its own AI in a bot's AI picker: **Claude · name**, stored as the bot's engine `claude:<name>`. The owner chose this over a separate bot-to-account table because the choice sits where the AI is already picked. It also reuses the existing locks on a bot's AI:
  - a bot's own turn can't change another bot's AI;
  - personal bots take their preset's AI.
  
  One new rule closes the last gap: a bot's turn can't create a shared bot on a named account.
- A turn passes the account's code to Claude as `CLAUDE_CODE_OAUTH_TOKEN` and drops `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL`. Checked by hand on Claude Code 2.1.333:
  - a bogus code fails with "401 OAuth access token is invalid" instead of using the stored `/login`;
  - an API key in the environment wins over the code, which is why the other credentials are dropped.
- Jobs never see the account. When a bot turn resolves, the engine is split into `claude` plus the account name, and only the resolver gets the name. Resume, transcripts, usage, images and reply previews keep working unchanged, because they all key on `claude`. The Claude config folder stays shared, so skills and settings stay too.
- If an account is removed, its bots fail with "Claude account <name> was removed" and never fall back to the main login.

## Checked end to end

On a throwaway server running real Claude Code 2.1.333 in an empty home:
- a bot on a made-up account code failed with "401 OAuth access token is invalid";
- the same chat on a plain `claude` bot failed with "Not logged in".

So the code reaches Claude through the chat bridge. The made-up code appeared in no log.

## Limits

- **Main login.** Shiki, bots without an account, roles (plan, execute, review) and workflow steps all run on the main login. A job that isn't a bot chat refuses an account name with a 400; it doesn't quietly use the main login. If every person should be billed separately, give each person a bot on their account, and make the main login a Console API key.
- **Accounts follow bots, not people.** A bot is shared with roles, so everyone in those roles who chats with it uses its account. Personal bots take their preset's account. Owner-only use would need a new rule.
- **Who can read the codes.** Any process running as the server's OS user can read `claude-accounts.json`. That includes a bot with command tools and any Dev terminal, and it covers every account's code, not just the bot's own. Keep account bots without edit tools, and keep Dev terminals off.
- **Usage display.** The usage bars show the main login only.
- **Expiry.** Codes from `claude setup-token` last about a year. Adding the same name again replaces the code.
