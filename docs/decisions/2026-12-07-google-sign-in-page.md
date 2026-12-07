# Shikidan's own sign-in page on the Google sign-in address

Date: 2026-12-07

## Context

On the Google sign-in address (see `2026-12-01-google-sign-in-gate.md`), a signed-out visitor was sent straight to Google's page. The owner wanted Shikidan's own sign-in page shown first, with its email and password boxes replaced by one button that signs in with Google.

## Decision

- **A Google version of the sign-in page.** It keeps the logo, spirit, card and title. It adds "Use your <domain> account." and one **Sign in with Google** button. It has no email or password box, no forgot line and no 7-day note; the Google gate's cookie, not Shikidan's session, decides how long a sign-in lasts there. The removed and unavailable messages use it too.
- **A tokenless allowlist, Google gate only.** Without a token, Shikidan answers only a `GET` of `/sign-in`, `/quiet.css`, `/vendor/neumo-ui.css`, `/fonts/JetBrainsMono-Regular.woff2`, `/logo-wide.png`, `/favicon.svg`, `/favicon-32.png`, `/apple-touch-icon.png` and `/js/sign-in.js`. Everything else still gets `403`, and the Cloudflare Access gate is unchanged. `/sign-in` answers `401` with `x-skd-auth: signin`, so a stray `fetch` from an open tab reads as signed out.
- **Caddy shows the page in place.** When `forward_auth` answers `401`, Caddy rewrites the request to `/sign-in` and proxies it to Shikidan instead of redirecting. The browser keeps the address it asked for, so the button sends that path to Google as `rd`. It never reads a return address from the link, so it can't point at another site. Paths that start with `//` or `/\`, and `/sign-in` itself, become `/`. This was checked on Caddy 2.6.2 on kbot on 2026-12-07: the app sees the original method and query on `/sign-in` with the token header stripped.

The other options were to restyle oauth2-proxy's own sign-in page to look like Shikidan's, or to keep the redirect straight to Google. The first is a copy that drifts from the real page, and the owner turned down the second.

## Consequences

- **More reachable without a login.** Before, nothing of Shikidan's was reachable from the internet without Google. Now the sign-in page and its eight files are. They carry no data.
- **Two lists to keep in step.** Caddy's file list and Shikidan's allowlist must change together. A drift shows as an unstyled sign-in page, not as an opening, because Shikidan's list is the one that decides.
- **Signed-out writes.** A signed-out `POST` is rewritten to `POST /sign-in` and gets `403`.
