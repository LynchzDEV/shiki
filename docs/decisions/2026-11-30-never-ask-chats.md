# Command prompts for admin chats

The server-wide **Command prompts** setting defaults to Claude's configured permission mode. **Never ask** bypasses command prompts for unguarded Claude and GLM turns owned by an admin, including when team mode is off. Explicit per-turn permission modes take precedence.

Guarded turns and bot asks still use ask mode. Connector writes still require a person's approval through the separate connector approval flow.

## How a turn's mode is resolved (2026-12-01)

One value, worked out in `createJob`, decides both the mode saved on the turn and the mode it launches with.

- **Settings (the default):** behavior is the same as before never-ask (commit 1791621e). A new chat ignores any `permissionMode` it is sent. Built-in Shiki replies use the mode they are sent and save it. Custom bots drop the sent mode and launch with Claude's settings.
- **Never ask, on an eligible turn:** an explicit `ask`, `acceptEdits` or `plan` wins. That mode is saved on the turn and launched, for custom bots too, so a later turn sent without a mode inherits it. With no explicit mode, `settings` or `bypass`, the turn launches in bypass. Bypass is never saved, so switching back to Settings takes effect on the next turn, even one resumed after a restart.
- **Never eligible, whatever the setting:** guarded turns (a bot with less than full tools), bot asks, turns whose role is not admin, and groups whose role is not admin. These run as they did before. Guarded turns and asks always run in ask mode.

`createJob` reads the setting once per turn, and that one read decides both whether a sent mode counts and what the turn launches with. Routes and flushers never read the setting themselves. They hand `createJob` the mode a person sent as `askedMode`, which counts only under never-ask:

- **New chat:** a valid `permissionMode` is passed as `askedMode`. Invalid values are ignored under both settings, as they were before never-ask. Without it, an admin who picks `plan` or `ask` for a new chat would get bypass on the first turn.
- **Group chat start:** an admin's `plan`, `ask` or `acceptEdits` is kept on the group ask and passed as `askedMode` to every bot that answers it. Members' modes are never forwarded.
- **Queued reply** (sent while a turn runs, and every group reply): an admin's `plan`, `ask` or `acceptEdits` is saved with the queued item, and a group ask carries it to every bot that answers. Members' modes are never saved.
- **Folding:** when several messages fold into one turn (a flushed queue, or queued items folded into the next direct reply), the most guarded mode among them is passed as `askedMode`, in the fixed order `plan`, then `ask`, then `acceptEdits`. `settings`, `bypass` and no mode count as none. Only when no message carries one of the three does the turn resolve as an unfolded one: never-ask's default of the mode saved on the previous turn, or bypass when none was saved.

Only `plan`, `ask` and `acceptEdits` are ever stored by never-ask: on queue items, on group asks and on job records. `bypass` and `settings` are never written. A queue file holding any other mode keeps the message and drops the mode. Under Settings, explicit modes on built-in Shiki replies are still saved as in 1791621e, `bypass` included.

Under Settings, `askedMode` is ignored, so those turns launch as before never-ask.

No turn runs less guarded than it did before this change.

## Known gaps, accepted by the owner (2026-12-01)

The follow-up fixes landed after three review rounds with two gaps left open. Both only matter while **Never ask** is switched on; the default stays Settings.

- **Fold with `settings` after a saved `plan`:** a mode-less queued message folded into a direct reply sent with `settings` launches in bypass instead of the plan saved on the previous turn (`server/routes/jobs.ts`, `server/jobs.ts` fold path).
- **Shiki on Codex:** built-in Shiki replies in a chat whose engine is Codex still save `bypass` and `settings` on the job record, because the bridge-engine eligibility check skips the cleanup that strips them.

Fix both before recommending Never ask to anyone.
