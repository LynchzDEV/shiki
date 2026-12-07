# Open Shikidan from another device

Shikidan normally answers only on the machine it runs on. You can let your own devices reach it over Tailscale (your private network), and nobody else.

## Set it up (inside Ubuntu on the Windows machine)

1. Share the app on your tailnet only:

   `tailscale serve --bg 7777`

   Never use `tailscale funnel`. Funnel puts the app on the public internet.
   Use only `tailscale serve --bg 7777` (HTTPS). Never `--tcp` or `--tls-terminated-tcp`: those pass raw traffic without the forwarding headers the app relies on to tell remote requests apart.

2. Find your machine name. `tailscale serve status` prints the address, for example `https://lynchzpc-wsl.tail1234.ts.net`.

3. Find your Tailscale login. Run `tailscale whois <the IP of the device you will browse from>` (look for `LoginName`), or read it in the Tailscale admin console under Users.

4. Tell Shikidan who may come in. Add these lines to `~/.profile` (or to the autostart task's environment):

   ```sh
   export SKD_ALLOWED_HOSTS=lynchzpc-wsl.<tailnet>.ts.net
   export SKD_ALLOWED_USERS=<your login>
   ```

   Both take a comma-separated list. Hosts must be full `*.ts.net` names; anything else (wildcards, IP addresses, ports, other domains) is ignored with a warning in the log.

5. Restart the Shikidan autostart task so it picks up the new settings.

6. Test it from another device on your tailnet:

   `curl -s -o /dev/null -w '%{http_code}\n' https://lynchzpc-wsl.<tailnet>.ts.net/api/roles`

   `200` means you are in. `403` means the host or login does not match what you set. Then run the check in "Check it after you turn it on" below.

The Settings dialog then says "This app answers on this machine and to the Tailscale users you allow."

## Lock the machine down in Tailscale

Anyone on your tailnet can reach `https://<machine>.<tailnet>.ts.net`. Shikidan refuses them unless their login is allowlisted, but limit who can reach it at all: in the Tailscale admin console, edit the access rules (ACLs or grants) so only your own login can reach port 443 of this machine. Shared or other users' devices should not reach it.

## Check it after you turn it on

From ANOTHER device on your tailnet (not this machine), run:

`curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: localhost' https://<machine>.<tailnet>.ts.net/api/roles`

It must print `403`. Anything else means requests through Tailscale are being treated as local: turn sharing off (below) and report it.

## What keeps it safe

- **Tailnet only.** `tailscale serve` is reachable only by devices signed in to your tailnet. The app itself still listens on this machine only. Never use `tailscale funnel`.
- **Shared requests are always remote.** Tailscale marks every request it passes on (it adds `X-Forwarded-For` and `Tailscale-*` headers that the sender cannot remove). Shikidan treats any such request as coming from another device, even if it claims to be for `localhost`. It never gets the local-machine pass, and the API token is refused for it.
- **User allowlist.** Tailscale tells the app who is asking (the `Tailscale-User-Login` header). A shared request gets in only when it names an allowed host in `SKD_ALLOWED_HOSTS` and its login is in `SKD_ALLOWED_USERS`. If the user list is empty, nobody gets in from outside.
- **Origin check.** Changes must come from the app's own page (the browser's `Origin` must match the address), so another website cannot act for you.
- **Local programs.** A program running on this machine already has full local access, so a local request that carries a forged `Tailscale-*` header gains nothing; it is simply treated as remote and refused unless it also passes the allowlist.

## Turn it off

1. `sudo tailscale serve --https=443 off`
2. Remove the two `export` lines and restart the autostart task.

## Your own domain through Cloudflare

For a team on a server, Shikidan can answer at your own address (for example `kbot.shikidan.com`) through a Cloudflare Tunnel, with Cloudflare Access in front. Access signs people in with their work email before any request reaches Shikidan; Shikidan then asks for its own sign-in as usual.

It answers there only while team mode is on, and only to requests that carry a token Access signed for this application. Everything else on that address gets `403`.

1. **Access application.** In Cloudflare Zero Trust → Access → Applications, add a self-hosted application for the address. Add a policy that allows only your team (their emails, or your email domain). Adding a person in Shikidan doesn't add them to this policy: when you add someone with another email domain, add their email here too, or their invite link stops at the Access login. Copy the application's **Audience (AUD) tag**, and note your team domain (`<team>.cloudflareaccess.com`).

2. **Tunnel.** On the server, create a tunnel with a public hostname for the address that points at `http://127.0.0.1:7777`. Run `cloudflared` on the same machine as Shikidan. Leave the HTTP Host header as the address; don't override it.

3. **Tell Shikidan.** Add these to the server's environment (the systemd unit or `~/.profile`), then restart Shikidan:

   ```sh
   export SKD_PUBLIC_HOST=kbot.shikidan.com
   export SKD_ACCESS_TEAM=<team>.cloudflareaccess.com
   export SKD_ACCESS_AUD=<the AUD tag>
   ```

   All three are needed; if one is missing or malformed, the address stays off and the log says why. `shiki auth status` shows the address when it is on.

4. **Check it.** From a browser outside the server, open the address: Access asks you to sign in, then Shikidan shows its sign-in page. From the server itself, `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: kbot.shikidan.com' -H 'X-Forwarded-For: 1.2.3.4' http://127.0.0.1:7777/` must print `403`, because it carries no Access token.

### What keeps it safe

- **No open port.** The server still listens on `127.0.0.1` only, and the VM needs no public IP; `cloudflared` connects out to Cloudflare.
- **Access first.** Only people your Access policy allows reach the address at all.
- **Only the sign-in page without a token.** Without a token, Shikidan answers only a `GET` of `/sign-in` and the page's own files listed above. Every other path, including every `/api/` and `/ws/` path, gets `403`. The button sends the browser's own path to Google and never reads a return address from the link, so it can't point at another site.
- **Signed token on every request.** Shikidan checks the `Cf-Access-Jwt-Assertion` token's signature against your team's public keys, and its issuer, audience and expiry. A program on the server that sends the address as its Host gets nothing without a real token.
- **Team mode only.** With team mode off the address is refused, so it never gets the open, sign-in-free access the machine itself has.
- **Sessions stay with the Access identity.** A Shikidan session made under one Access email stops working under another. The CLI token is refused through the address.

To turn it off, remove the three lines, restart Shikidan, and delete the tunnel's public hostname.

## Your own domain with Google sign-in

Use this when you can't put the address behind a tunnel in your own Cloudflare account (for example an A record in a DNS zone someone else manages, pointing at the server). Caddy serves HTTPS on the server, oauth2-proxy signs people in with Google, and only accounts in your Google Workspace domain get through.

Google sign-in is the only sign-in on this address: there is no password page. Shikidan finds the person by their Google email and signs them in. Someone new from the Workspace gets an account with the **Biz** role, and an admin changes the role in Users or with `shiki users role`. A person an admin removed is turned away and is not made again until an admin adds them back. Password sign-in is refused on this address; it still works on the machine itself and for the CLI. Signing out also signs out of the Google gate.

It answers there only while team mode is on, and only to requests that carry a Google ID token for your OAuth client and domain. The one exception is the sign-in page itself: a signed-out visitor sees Shikidan's sign-in page with one **Sign in with Google** button, which leads through Google and back to the page they asked for. For that, Shikidan answers a `GET` of `/sign-in` and of the page's own files (`/quiet.css`, `/vendor/neumo-ui.css`, `/fonts/JetBrainsMono-Regular.woff2`, `/logo-wide.png`, `/favicon.svg`, `/favicon-32.png`, `/apple-touch-icon.png` and `/js/sign-in.js`) without a token. Everything else on that address gets `403`.

1. **OAuth client.** In Google Cloud Console, in a project under your Workspace organisation, the consent screen's audience must be **Internal**. Create a **Web application** client with the redirect URI `https://<address>/oauth2/callback`.

2. **oauth2-proxy.** Run it on the server, listening on `127.0.0.1:4180`, with `--provider=google`, `--email-domain=<your domain>`, `--set-authorization-header`, `--reverse-proxy` and a cookie refresh shorter than an hour (Google ID tokens last an hour). Keep the client secret and cookie secret in a root-only file.

3. **Caddy.** Send `/oauth2/*` to oauth2-proxy. Send the sign-in page's files straight to Shikidan. Put `forward_auth` in front of everything else, and when it answers `401` (signed out), show Shikidan's sign-in page in place instead of redirecting. Strip any `X-Google-Id-Token` the browser sends, everywhere. Shikidan must not receive the token as `Authorization`, because that header is the CLI token's.

   ```
   kbot.example.com {
   	handle /oauth2/* {
   		reverse_proxy 127.0.0.1:4180 {
   			header_up X-Real-IP {remote_host}
   			header_up X-Forwarded-Uri {uri}
   		}
   	}
   	@sign_in_files path /quiet.css /vendor/neumo-ui.css /fonts/JetBrainsMono-Regular.woff2 /logo-wide.png /favicon.svg /favicon-32.png /apple-touch-icon.png /js/sign-in.js
   	handle @sign_in_files {
   		request_header -X-Google-Id-Token
   		reverse_proxy 127.0.0.1:7777
   	}
   	handle {
   		route {
   			request_header -X-Google-Id-Token
   			forward_auth 127.0.0.1:4180 {
   				uri /oauth2/auth
   				header_up X-Real-IP {remote_host}
   				copy_headers Authorization>X-Google-Id-Token
   				@signed_out status 401
   				handle_response @signed_out {
   					rewrite * /sign-in
   					reverse_proxy 127.0.0.1:7777
   				}
   			}
   			reverse_proxy 127.0.0.1:7777
   		}
   	}
   }
   ```

   The file list in Caddy and the one in Shikidan must match. If they drift, the sign-in page loses its styling; nothing else opens.

4. **Tell Shikidan.** Add these to the server's environment, then restart Shikidan:

   ```sh
   export SKD_PUBLIC_HOST=kbot.example.com
   export SKD_GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com
   export SKD_GOOGLE_DOMAIN=example.com
   ```

   Don't set the Cloudflare settings at the same time; with both, the address stays off and the log says why. `shiki auth status` shows the address with `(Google sign-in)`.

5. **Check it.** From outside, the address shows Shikidan's sign-in page with a **Sign in with Google** button; the button leads through Google and back into the app. From the server itself, `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: <address>' -H 'X-Forwarded-For: 1.2.3.4' http://127.0.0.1:7777/` must print `403`.

### What keeps it safe

- **Google first.** oauth2-proxy lets in only signed-in accounts from your Workspace domain.
- **Signed token on every request.** Shikidan checks the Google ID token's signature against Google's public keys, its issuer, its audience (your client ID), its expiry, its `hd` domain and `email_verified`. A program on the server that sends the address as its Host gets nothing without a real token.
- **Team mode only, sessions stay with the Google identity, CLI token refused**: the same as with Cloudflare Access.
- **New people start as Biz.** Check what Biz may do in Tools and access (`shiki access`) before you open the address to the whole Workspace.
- **Open ports.** Unlike the tunnel, the server has to accept ports 80 and 443 from the internet. Keep every other port closed.
