# Google sign-in as a second public-address gate

Date: 2026-12-01

## Context

The kbot team server must move from `kbot.shikidan.com` (Cloudflare Tunnel + Access) to `kbot.klangone.com`. The `klangone.com` DNS is at GoDaddy, and moving it to Cloudflare isn't possible. Cloudflare only routes a tunnel for zones in the same Cloudflare account, so neither the tunnel nor Access can serve that name. Before this change, Shikidan refused every proxied request that didn't carry a Cloudflare Access token or come over Tailscale.

## Decision

Shikidan accepts a second kind of gate for `SKD_PUBLIC_HOST`: a Google ID token in `X-Google-Id-Token`, configured with `SKD_GOOGLE_CLIENT_ID` and `SKD_GOOGLE_DOMAIN`. On the server, Caddy terminates HTTPS and asks oauth2-proxy (Google provider, Workspace domain only) to authorize each request. It copies the ID token into `X-Google-Id-Token`.

Shikidan verifies the token itself, as it verifies the Cloudflare token: RS256 signature against Google's published keys, issuer `https://accounts.google.com` or `accounts.google.com`, audience equal to the client ID, expiry, `hd` equal to the domain, `email_verified` true and an email in that domain. A header alone is never trusted. Bots run as the server's OS user and can reach `127.0.0.1:7777`, so an unsigned header would be forgeable. The check also catches a proxy config that skips the gate.

Cloudflare Access stays supported. Setting both kinds at once turns the address off.

## Consequences

- **Open ports.** The server has to open ports 80 and 443 to the internet; the tunnel needed none.
- **Token lifetime.** Google ID tokens last an hour, so oauth2-proxy must refresh them before that (cookie refresh under an hour). Otherwise people get 403 after an hour.
- **Token header.** The token must not reach Shikidan as `Authorization`, which carries the CLI token. Caddy renames it.
- **Settings note and status.** The Settings note and `shiki auth status` name the gate in use.
