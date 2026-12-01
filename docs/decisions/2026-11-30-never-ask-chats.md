# Command prompts for admin chats

The server-wide **Command prompts** setting defaults to Claude's configured permission mode. **Never ask** bypasses command prompts for unguarded Claude and GLM turns owned by an admin, including when team mode is off. Explicit per-turn permission modes take precedence.

Guarded turns and bot asks still use ask mode. Connector writes still require a person's approval through the separate connector approval flow.

## How a turn's mode is resolved (2026-12-01)

One value, worked out in `createJob`, decides both the mode saved on the turn and the mode it launches with.

- **Settings (the default):** behavior is the same as before never-ask (commit 1791621e). A new chat ignores any `permissionMode` it is sent. Built-in Shiki replies use the mode they are sent and save it. Custom bots drop the sent mode and launch with Claude's settings.
- **Never ask, on an eligible turn:** an explicit `ask`, `acceptEdits` or `plan` wins. That mode is saved on the turn and launched, for custom bots too, so a later turn sent without a mode inherits it. With no explicit mode, `settings` or `bypass`, the turn launches in bypass. Bypass is never saved, so switching back to Settings takes effect on the next turn, even one resumed after a restart.
- **Never eligible, whatever the setting:** guarded turns (a bot with less than full tools), bot asks, turns whose role is not admin, and groups whose role is not admin. These run as they did before. Guarded turns and asks always run in ask mode.

The new-chat route passes a sent `permissionMode` through only under never-ask. Without it, an admin who picks `plan` or `ask` for a new chat would get bypass on the first turn. Under the default setting the route ignores the field, invalid values included, as it did before.

No turn runs less guarded than it did before this change.
