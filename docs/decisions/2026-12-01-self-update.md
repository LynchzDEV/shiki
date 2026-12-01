# Updating Shikidan from the app

Admins update a server from the account menu (**Update Shikidan**) or with `shiki update`. Nobody has to SSH in, and no running reply is cut off.

## What happens

1. **Check.** The server fetches the branch named by `SKD_UPDATE_REF` (for example `origin/main`) and lists the new commits. It refuses when the copy has uncommitted changes or commits of its own, and says it can't check when the remote is unreachable.
2. **Hold.** New turns stop starting: replies to existing chats go into that chat's queue (202, the same queue used while a reply runs), and these are refused with "Shikidan is updating. Try again in a minute.":
   - new chats and group chats
   - bot tests
   - replies to non-chat jobs
   - landing a job
   - workflow runs a person starts

   Work a running turn starts itself (bot asks, sub-agents, the next flow step) is not held. It is running progress, and the update waits for it. Background starters (queue cards, look maker, auto-review) are not held either; they only make the wait longer.
3. **Wait.** The dialog lists the running jobs, plus any job or land that is still starting. Nothing is forced, and **Stop waiting** releases the queue.
4. **Move.** Once nothing runs, `git merge --ff-only`. `bun install --frozen-lockfile` runs only when `package.json` or `bun.lock` changed, and a failed install puts the old commit back. The server copies the running version's `scripts/update-guard.ts` into the config folder, writes `update.json` (from, to) there, and exits. Before exiting it checks again that nothing started meanwhile. If anything after the merge fails, the copy goes back to the old commit and the held messages go out.
5. **Restart.** The service manager starts it again. The new server reads the marker, reports "Updated a → b" and sends the queued messages. It clears the marker only after running for a minute, so a version that dies shortly after starting still counts as failing. The admin's page reloads onto the new client. Other people's tabs reconnect and keep their typed text; they get the new client on their next reload.

Without a service manager (no `INVOCATION_ID`), step 5 is "Restart Shikidan to finish". The held messages go out right away, on the old server.

## Rollback

The copy of `update-guard.ts` in the config folder runs before every start. It uses only `node:` imports and lives outside the clone, so a broken update can't break it. It counts starts while the marker is present. On the third start it resets the copy to the old commit, reinstalling packages if they changed. Restarts 1 and 2 have already failed at that point. The app then says the update kept failing and the old version is back. It never touches a copy that someone moved or edited by hand since the update. In that case it drops the marker. A marker whose commits aren't 40-character shas is ignored.

## Off by default

With no `SKD_UPDATE_REF` the feature is off, so a laptop dev checkout never fetches or offers fast-forwards. Only admins and the CLI token can use it; members get 403 from the gate, and bot turns are refused.

## Service setup (systemd)

```
[Service]
Environment=SKD_UPDATE_REF=origin/main
ExecStartPre=-/path/to/bun /home/kbot/.config/shikidan/update-guard.ts /path/to/shiki
ExecStart=/path/to/bun /path/to/shiki/server/index.ts
Restart=always
RestartSec=2
```

The leading `-` lets the server start when no update has written the guard yet. The copy needs read access to its remote, for example a read-only deploy key. `SKD_UPDATE_REF` must be `remote/branch`.

## Proven

An end-to-end run used a throwaway server under a restart loop, a local bare remote and a 60-second reply:
- The update waited for the reply, which finished in full.
- A reply sent meanwhile was queued and went out right after the restart.
- A new chat was refused with 503.
- A commit that throws at boot failed twice and was rolled back on the third start.
- Headless Chromium pressed Update, the page reloaded by itself, and it showed "Updated".
