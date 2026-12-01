# Shiki asks, you click: Approve cards for bot, project and group changes

Date: 2026-12-01. Owner approved the plan ("go") the same day.

## What changed

- When Shiki or a saved Full access bot (web-only Full access included), in an admin's own visible chat, makes a change the server used to refuse, the server answers `202` with a card instead. The changes covered:
  - bot powers, role sharing, Can ask list, time limits and AI;
  - removing a bot;
  - a project's repos, and removing a project;
  - making, changing and deleting groups.
- Bots in that chat can also list and read groups. Every other group route, group chats included, stays person-only.
- Approve runs the change as the person who clicked. Skip drops it.
- `cardEligible` in `server/card-eligible.ts` is the only check, and the live context uses it too. A turn qualifies only when all of these hold:
  - it runs in a persistent, visible chat root (not a Test chat, ask thread or group);
  - the chat's owner is an admin now;
  - the bot is Shiki or a saved bot whose tool guard is unguarded.
- Everyone else gets the refusal they got before.
- People, team mode, Tools and access, connectors, MCP, secrets and permission answers stay person-only. A bot can never answer a card.

## Owner decisions

- A bot edit that changes only the AI model needs a card (owner said yes in chat).
- Who counts as a person: any request that carries a turn token can't decide a card, including one from another chat. A person is a browser session (team mode), the owner's CLI token, or a local request with no token (open mode), as with `shiki apps approve`. The limit in `2026-11-29-apps-bridge-boundary.md` still stands: a Full access shell that reads `secrets.json` could act as the owner. Cards protect against honest bots, guarded bots and members, not against that shell.
- A bot making a bot with no powers saves it straight away. One with powers gets a card when the turn qualifies, and `BOT_ACCESS_LOCKED` otherwise. It is never silently stripped as before; this replaces ruling I2 in the team-bots spec. Powers are:
  - any tool, app, project or role;
  - being askable (the Bots switch);
  - a Can ask list.
  A general bot always counts as having powers.
- Limits other than the defaults also count as a power. This was the implementer's call, not an owner decision: a bot could otherwise give a new bot longer time limits without a card. Owner to confirm.
- A bot edit is free only when it changes nothing but name, description, look, instructions or starters. Any other field, including one added to the schema later, needs a card. `test/settings-approvals-routes.test.ts` fails when a new field is not classified.

## The settings lock

- Every write to bots, projects, groups and the Tools and access policy goes through `settingsWrite` (`server/settings-lock.ts`). The person routes, card Approve, MCP removal, user removal, connector setup and the startup migration hold `withSettingsLock` around their read-modify-write.
- The plan said a store write outside the lock throws. It throws only inside a request. Elysia's `wrap` marks request scope, so a server code path that forgets the lock fails loudly in tests and in use.
- Outside a request, the write takes the lock itself. This covers test fixtures and startup. It keeps the roughly 500 direct fixture writes in the suite as they are. The test for "outside the lock throws" therefore runs inside a request.
- The lock is re-entrant through AsyncLocalStorage.

## Applying and recovery

- Records are appended to `settings-approvals.jsonl` in the config folder; the last line per id wins.
- Each card waits 24 hours, and at most 5 wait per chat.
- Ids are fixed when the card is made, for bot ids and group ids alike. Every action's steps converge when re-run.
- Approve takes the lock and re-computes the card's preview. It fails with "changed since, ask again" when either fingerprint differs:
  - `before`: the target record;
  - `shown`: the resolved result, plus everyone whose access it changes.
- Approve then works in this order:
  1. persist `applying`;
  2. run the steps;
  3. append one audit line keyed by `approvalId`, naming who asked and who approved;
  4. persist `approved`.
- A failure is retried up to three times. After that the record stays `applying`.
- While any record is `applying`, settings writes in that config folder answer 503 and name `shiki approvals retry <id>`. Only that approval's own retry may write.
- Server start re-runs `applying` records before listening.
- Not covered by tests: the races between deleting a project and editing a bot, and between editing and deleting a group. The MCP-removal race test accepts either order.

## Live context

Turns that qualify get one more block in their rules:
- the projects with their repos;
- the bots with their kind and AI;
- Chat home and where the Shikidan clone lives;
- how changes post a card;
- the cards answered since the chat's last turn.

Each list stops at 40 rows.

## Left for later

The "Allow this tool?" pop-up (part B of the same request) was split off into its own flow on 2026-12-01.
