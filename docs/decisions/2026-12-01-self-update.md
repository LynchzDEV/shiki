# Updating Shikidan from the app

Admins update a server from the account menu (**Update Shikidan**) or with `shiki update`. Nobody has to SSH in, and no running reply is cut off.

## What happens

1. **Check.** The server fetches the branch named by `SKD_UPDATE_REF` (for example `origin/main`) and lists the new commits. It refuses when the copy has uncommitted changes or commits of its own, and says it can't check when the remote is unreachable.
2. **Hold.** New turns stop starting: replies to existing chats go into that chat's queue (202, the same queue used while a reply runs), and new chats, group chats and bot tests are refused with "Shikidan is updating. Try again in a minute." Work a running turn starts itself (bot asks, sub-agents, flow steps) is not held. It is running progress.
3. **Wait.** The dialog lists the running jobs. Nothing is forced, and **Stop waiting** releases the queue.
4. **Move.** Once nothing runs, `git merge --ff-only`. `bun install --frozen-lockfile` runs only when `package.json` or `bun.lock` changed, and a failed install puts the old commit back. The server writes `update.json` (from, to) in the config folder and exits. Before exiting it checks again that nothing started meanwhile.
5. **Restart.** The service manager starts it again. The new server reads the marker, reports "Updated a → b", clears the marker and sends the queued messages. The admin's page reloads onto the new client. Other people's tabs reconnect and keep their typed text; they get the new client on their next reload.

Without a service manager (no `INVOCATION_ID`), step 5 is "Restart Shikidan to finish".

## Rollback

`scripts/update-guard.ts` runs before every start. It counts starts while the marker is present. On the third start it resets the copy to the old commit, reinstalling packages if they changed. Restarts 1 and 2 have already failed at that point. The app then says the update kept failing and the old version is back. It never touches a copy that someone moved by hand since the update.

## Off by default

With no `SKD_UPDATE_REF` the feature is off, so a laptop dev checkout never fetches or offers fast-forwards. Only admins and the CLI token can use it; members get 403 from the gate, and bot turns are refused.

## Service setup (systemd)

```
[Service]
Environment=SKD_UPDATE_REF=origin/main
ExecStartPre=/path/to/bun /path/to/shiki/scripts/update-guard.ts
ExecStart=/path/to/bun /path/to/shiki/server/index.ts
Restart=always
RestartSec=2
```

The copy needs read access to its remote, for example a read-only deploy key.

## Proven

An end-to-end run used a throwaway server under a restart loop, a local bare remote and a 60-second reply:
- The update waited for the reply, which finished in full.
- A reply sent meanwhile was queued and went out right after the restart.
- A new chat was refused with 503.
- A commit that throws at boot failed twice and was rolled back on the third start.
- Headless Chromium pressed Update, the page reloaded by itself, and it showed "Updated".
