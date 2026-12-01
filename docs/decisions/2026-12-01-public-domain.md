# Serving Shikidan on a public domain behind Cloudflare Access

Date: 2026-12-01. Owner decision: the team server is reached at `kbot.shikidan.com` through `cloudflared`, not Tailscale.

## Decision

- A request whose Host is `SKD_PUBLIC_HOST` is admitted only when team mode is on and its `Cf-Access-Jwt-Assertion` verifies (RS256, issuer `https://SKD_ACCESS_TEAM`, audience `SKD_ACCESS_AUD`, not expired, carries an email). Keys come from the team's `/cdn-cgi/access/certs` through `jose`'s remote key set.
- The check runs once in the app's root `onRequest` hook, because the host checks (`localRequestAllowed`, `trustedHostRequest`) are synchronous with about ten callers. The hook records the verified email per request in a `WeakMap`; `remoteRequestAllowed` reads it, so a missing entry means refused. The hook also covers the terminal socket upgrade (tested).
- The session identity (`loginOf`) is the verified Access email, never the plain `Cf-Access-Authenticated-User-Email` header or a `Tailscale-User-Login` header on the same request.
- `SKD_ALLOWED_HOSTS` stays Tailscale-only. The domain has its own three settings, all required.
- Sandboxed asset requests (plugin frames, mockup files) through the domain pass `trustedHostRequest` once Access verified them, the same as an allowed Tailscale login.
- `cf-connecting-ip` and `cf-access-jwt-assertion` now mark a request as proxied, so such requests never get the local-machine pass.

## Why not a plain reverse proxy

Shikidan gives full shell and credential access. Without Access, one password stands between the internet and the VM. Access keeps the address closed to everyone outside the policy; the token check keeps a misconfigured or bypassed Access from opening it.
