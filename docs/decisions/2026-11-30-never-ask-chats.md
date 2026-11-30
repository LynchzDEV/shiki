# Command prompts for admin chats

The server-wide **Command prompts** setting defaults to Claude's configured permission mode. **Never ask** bypasses command prompts for unguarded Claude and GLM turns owned by an admin, including when team mode is off. Explicit per-turn permission modes take precedence.

Guarded turns and bot asks still use ask mode. Connector writes still require a person's approval through the separate connector approval flow.
