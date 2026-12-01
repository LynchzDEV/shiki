# Google sign-in as a second public-address gate

Date: 2026-12-01

## Context

The kbot team server moved from `kbot.shikidan.com` (Cloudflare Tunnel + Access) to `kbot.klangtech.com`. The `klangtech.com` zone is in a company Cloudflare account the server's owner can't use. Cloudflare only routes a tunnel for zones in the same account, so neither the tunnel nor Access can serve that name. The name is a plain A record pointing at the server. Before this change, Shikidan refused every proxied request that didn't carry a Cloudflare Access token or come over Tailscale.

## Decision

Shikidan accepts a second kind of gate for `SKD_PUBLIC_HOST`: a Google ID token in `X-Google-Id-Token`, configured with `SKD_GOOGLE_CLIENT_ID` and `SKD_GOOGLE_DOMAIN`. On the server, Caddy terminates HTTPS and asks oauth2-proxy (Google provider, Workspace domain only) to authorize each request. It copies the ID token into `X-Google-Id-Token`.

Shikidan verifies the token itself, as it verifies the Cloudflare token: RS256 signature against Google's published keys, issuer `https://accounts.google.com` or `accounts.google.com`, audience equal to the client ID, expiry, `hd` equal to the domain, `email_verified` true and an email in that domain. A header alone is never trusted. Bots run as the server's OS user and can reach `127.0.0.1:7777`, so an unsigned header would be forgeable. The check also catches a proxy config that skips the gate.

Cloudflare Access stays supported. Setting both kinds at once turns the address off.

## Consequences

- **Open ports.** The server has to open ports 80 and 443 to the internet; the tunnel needed none.
- **Token lifetime.** Google ID tokens last an hour, so oauth2-proxy must refresh them before that (cookie refresh under an hour). Otherwise people get 403 after an hour.
- **Token header.** The token must not reach Shikidan as `Authorization`, which carries the CLI token. Caddy renames it.
- **Settings note and status.** The Settings note and `shiki auth status` name the gate in use.

## Google is the only sign-in on that address

Signing in twice (Google, then a Shikidan password) added nothing: Shikidan already verifies the Google identity on every request. On the Google address, Shikidan now signs people in from the verified email, with no password page:

- **Known person.** Someone already in Shikidan keeps the role an admin gave them.
- **New person.** Someone new from the Workspace gets an account with the Biz role, named from their email, with a random password nobody sees. Biz has no edit, command, terminal or connector tools by default, and no projects.
- **Removed person.** A person an admin removed (matched by email) is turned away. They aren't made again until an admin adds them back. A removal that is still going through also turns them away.
- **Passwords.** Password sign-in is refused on the Google address. It still works on the machine itself and for the CLI.
- **Sign-out.** Signing out sends the browser to `/oauth2/sign_out`, so the Google gate signs out too.

This only applies to the Google gate, which checks the Workspace domain itself. Behind Cloudflare Access, Shikidan can't vouch for whoever the Access policy lets in, so it keeps its password sign-in there.
