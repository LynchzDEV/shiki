# Bots on named Claude accounts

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

## Not done

- **Roles:** plan, execute and review can't pick an account yet; they still use the main login.
- **Usage:** the usage bars show the main login only. They show nothing per account.
- **Reading the code:** a bot with command tools runs inside the same process environment, so it could print its own code. Keep account bots without edit tools.
