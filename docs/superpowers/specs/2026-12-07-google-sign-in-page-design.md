# Shikidan's own sign-in page on the Google sign-in address

Date: 2026-12-07. Approved by the owner in chat the same day.

## Intent

On the Google sign-in address (kbot.klangtech.com), a signed-out visitor is sent straight to Google's page. The owner wants Shikidan's own sign-in page shown first, the one the app already has, with its email and password boxes replaced by one button that signs in with Google.

## Goals

- A signed-out visitor to any page on the Google address sees Shikidan's sign-in page: the same logo, spirit, card and title.
- The card has no email box, no password box, no "Forgot your password?" and no "stay signed in for 7 days" note. That note isn't true here, because the Google gate's cookie lasts 24 hours.
- The card says to use the Workspace account (for example "Use your klangone.com account.", the domain taken from `SKD_GOOGLE_DOMAIN`) and has one button, "Sign in with Google".
- The button goes through Google and comes back to the page the visitor first asked for.
- The "removed" and "unavailable" messages show on this page too.

## Non-goals

- The password page on the machine itself, over Tailscale and behind Cloudflare Access stays as it is.
- Google's own consent screen after the button is out of scope. It comes from oauth2-proxy's `approval_prompt`.
- Moving kbot out of the `archemedez` project.

## Anti-goals

- Opening anything but the sign-in page and its own files to the internet without a Google login. That includes any `/api/` or `/ws/` route, any other client script and any other public file.
- A button that can send someone to another site (an open redirect).
- A copy of the page that drifts from the real one.

## Constraints

- Shikidan checks the Google ID token on every request to the public address (`admitPublicHost` in `server/cloudflare-access.ts`), and that check stays the real gate.
- Caddy on kbot is 2.6.2 (apt). It was checked there on 2026-12-07 with a throwaway copy on spare ports. Inside `forward_auth`, a `handle_response` for `401` can `rewrite * /sign-in` and then `reverse_proxy` to the app. The app sees the original method and query on `/sign-in`, without the stripped token header, while the browser's address bar keeps the original URL.
- Client scripts are bundled per entry by `Bun.build`, so `/js/sign-in.js` is one file.
- The banner text is chosen in `client/sign-in.ts` from the page's `data-banner`.

## Approaches

1. **Shikidan serves its real page on the Google address without a token (picked).** One page and one look. The allowlist is in Shikidan's code, with tests.
2. **Restyle oauth2-proxy's own sign-in page to look like Shikidan's.** No Shikidan surface opens before Google, but it is a copy that drifts. Its stylesheet and icons still need serving without a login, and the spirit and banners are hard to bring over.
3. **Keep the redirect straight to Google.** This is what we have now, and the owner turned it down.

The owner picked 1 because "we already have auth page".

## Design

### Shikidan

- **Tokenless allowlist.** In `admitPublicHost`, only for the Google gate: a `GET` with no valid token is let through, without being marked verified, when its path is exactly one of the sign-in page's files. That covers `/sign-in`, `/quiet.css`, `/vendor/neumo-ui.css`, `/fonts/JetBrainsMono-Regular.woff2` (the only file those two stylesheets load), `/logo-wide.png`, `/favicon.svg`, `/favicon-32.png`, `/apple-touch-icon.png` and `/js/sign-in.js`. Anything else, or any other method, still gets `403`. The Cloudflare Access gate is unchanged.
- **`GET /sign-in` on the Google address.** It serves the Google version of the sign-in page with status `401` and `x-skd-auth: signin`, so a stray `fetch` reads as signed out. Elsewhere it redirects to `/`.
- **The Google version of `SignInPage`.** It keeps the logo, spirit, card and title, and shows the domain line, the banner area and an `<a>` button styled like `.si-submit` to `/oauth2/start?rd=/`. It has no form fields, no forgot line and no 7-day note. The same version is used when `/` shows the sign-in page on the Google address, for the removed and unavailable banners.
- **Button target.** `client/sign-in.ts` sets the button's `rd` to the browser's current path and query, URL-encoded. Caddy shows the page in place, so that is the page the visitor asked for. It uses `/` instead when the path is `/sign-in` or starts with `//` or `/\`. It never reads an `rd` from the URL. The banner logic runs for both versions, and the password logic only when the form is there.

### kbot's Caddy

- The page's files (every allowlist path except `/sign-in`) get their own `handle` with `X-Google-Id-Token` stripped and no `forward_auth`. Otherwise a signed-out request for `/quiet.css` would be rewritten to the page.
- Inside `forward_auth`, `handle_response` for `401` does `rewrite * /sign-in` and `reverse_proxy 127.0.0.1:7777`, in place of the redirect to `/oauth2/sign_in`. A signed-out `POST` is rewritten too and gets `403` from the app.
- Undoing it means putting back the current Caddyfile, which is backed up.

### Docs

- `docs/remote-access.md`: the Caddy example and the description of what the address answers without a token.
- A decision record in `docs/decisions/`.

## Tests

- The allowlist: each listed file is reachable with no token. With no token, `POST /sign-in`, any `/api/` and `/ws/` path, other `/js/` files, other public files and `/` all get `403`. A forged `X-Google-Id-Token` changes nothing. The Cloudflare gate doesn't get the allowlist.
- The Google page: no `input[type=password]`, no email input, no forgot line and no 7-day note. It has the domain line and the button, the status is `401` and the auth header is `signin`.
- Button target: `/?chat=c1&pane=1` becomes `rd=%2F%3Fchat%3Dc1%26pane%3D1`. `/sign-in`, `/sign-in?rd=https://evil.example`, `//evil.example/x` and `/\evil` all become `rd=%2F`.
- The removed and unavailable banners render the Google version on the Google address and the password version elsewhere.
- A browser test: the page loads with its stylesheet and logo, and the button's `href` is right.

## Left to the builder

- Where the allowlist constant lives, and splitting `startSignIn` so the banner logic runs for both versions.
- The CSS for the button as a link, matching `.si-submit`.

## Rollout

1. Build with tests, then review.
2. Land on local `main`. The push to GitHub needs the owner's OK.
3. kbot updates with its Update button.
4. Change kbot's Caddy (back up first, `caddy validate`, then reload), and check signed-out, signed-in, sign-out and deep links.
