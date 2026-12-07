# Google Sign-in Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Google sign-in address, a signed-out visitor sees Shikidan's own sign-in page, with one "Sign in with Google" button instead of the email and password boxes.

**Architecture:** `SignInPage` gets a Google version. `admitPublicHost` lets a tokenless `GET` through for the sign-in page and its own files only, on the Google gate only. A new `GET /sign-in` route serves the Google version. Caddy rewrites a signed-out request to `/sign-in` in place, so the button sends the browser's current path to Google as `rd`.

**Tech Stack:** Bun, Elysia, TypeScript, `bun:test`, jsdom (`test/sign-in.dom.ts`), Playwright with Chromium (`test/sign-in-browser.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-07-google-sign-in-page-design.md`

## Global Constraints

- Comments: max 1 line, only for a trap no refactor can express. Decision records / measurements / rationale → commit body or docs/decisions/*.md — NEVER comment blocks.
- Do NOT match the surrounding code's comment density — existing dense files are legacy, not license.
- Exact copy: button `Sign in with Google`; lede `Use your <domain> account.`; the title stays `Sign in to <span class="si-accent">your team.</span>`.
- The Google version has no email input, no password input, no `<form>`, no "Forgot your password?" line and no "7 days" note.
- The tokenless allowlist is exactly: `/sign-in`, `/quiet.css`, `/vendor/neumo-ui.css`, `/fonts/JetBrainsMono-Regular.woff2`, `/logo-wide.png`, `/favicon.svg`, `/favicon-32.png`, `/apple-touch-icon.png`, `/js/sign-in.js`. It applies only to `GET`, only on the Google gate and only while team mode is on.
- The button never reads `rd` from the URL.
- Nothing changes off the Google address: the password page on the machine, Tailscale and the Cloudflare Access gate stay the same.
- No new dependencies. Never run `bun install` in a worktree.
- Run tests with `bun test test/<file>`. The four typechecks are `bun run typecheck:server`, `bun run typecheck:cli`, `bun run typecheck:studio` and `bunx tsc -p tsconfig.shell.json`. Real-browser tests need `CHROMIUM_PATH=/usr/bin/chromium`.

## Review Focus

1. Path tricks on the allowlist (`/SIGN-IN`, `/sign-in/x`, `//quiet.css`, `/js/%73ign-in.js`) must still get `403` without a token. Pinned in Task 2.
2. A signed-out `POST` (Caddy rewrites it to `POST /sign-in`) must get `403`, not the page. Pinned in Task 2.
3. A signed-out `fetch` from an open app tab must read as signed out: `401` plus `x-skd-auth: signin`. Pinned in Task 2.
4. A deep link with `&` must come back intact after Google, and a `//host` path must not leave the site. Pinned in Task 1.
5. The Cloudflare Access address and team-mode-off must not open the files. Pinned in Task 2.

---

### Task 1: The Google version of the sign-in page

**Files:**
- Modify: `server/views/sign-in.ts`
- Modify: `client/sign-in.ts` (`startSignIn`, line 22; the banner code at about lines 50 and 184)
- Modify: `public/quiet.css` (next to `.si-submit`, line 2850)
- Test: `test/sign-in.test.ts`, `test/sign-in.dom.ts`, `test/sign-in-browser.test.ts`

**Interfaces:**
- Produces: `type SignInProps = { banner: SignInBanner; canReset?: boolean; googleDomain?: string }` in `server/views/sign-in.ts`. When `googleDomain` is set it renders the Google version, and `canReset` is ignored.
- Produces: `export function googleStartHref(where: { pathname: string; search: string }): string` in `client/sign-in.ts`.
- Google version markup, used by the tests:
  - `<main id="sign-in" class="si" data-banner="…" data-gate="google">`
  - a `<div class="si-card">` (not a form) with the same logo, spirit, title and banner element
  - lede `<p class="si-lede">Use your ${googleDomain} account.</p>`
  - `<a class="si-submit si-google" href="/oauth2/start?rd=%2F">Sign in with Google</a>`
  
  `googleDomain` comes from `accessConfig()`, which has already checked it is a plain host name, so it goes in unescaped.

- [ ] **Step 1: Write the failing server-string test in `test/sign-in.test.ts`**

```ts
test('the Google version has one button to Google and no email or password box', () => {
  const page = SignInPage({ banner: 'none', googleDomain: 'kumo.co' })
  expect(page).toContain('data-gate="google"')
  expect(page).toContain('Use your kumo.co account.')
  expect(page).toContain('<a class="si-submit si-google" href="/oauth2/start?rd=%2F">Sign in with Google</a>')
  expect(page).toContain('<script src="/js/sign-in.js" type="module" defer></script>')
  for (const gone of ['<form', 'type="password"', 'name="email"', 'Forgot your password', '7 days']) expect(page).not.toContain(gone)
})

test('without a Google domain the password page is unchanged', () => {
  const page = SignInPage({ banner: 'none' })
  expect(page).toContain('<form class="si-card" method="post" novalidate>')
  expect(page).not.toContain('data-gate="google"')
})
```

- [ ] **Step 2: Run and see it fail**

Run: `bun test test/sign-in.test.ts`
Expected: the Google test FAILS (no `data-gate`). The other tests pass.

- [ ] **Step 3: Add the `googleDomain` branch to `SignInPage`**

Keep the head, logo, spirit, title and banner markup shared between both versions. Only the card's fields, the note and the forgot line differ.

- [ ] **Step 4: Write the failing DOM tests in `test/sign-in.dom.ts`**

Import `googleStartHref` alongside `startSignIn` (line 70). Add `renderGoogle(banner)`, which works like `render` but uses `SignInPage({ banner, googleDomain: 'kumo.co' })`. Make the fetch stub (line 64) also record every requested URL in a `requested: string[]` that is cleared in `afterEach`.

```ts
test('googleStartHref sends the page that was asked for, and never another site', () => {
  expect(googleStartHref({ pathname: '/', search: '?chat=c1&pane=1' })).toBe('/oauth2/start?rd=%2F%3Fchat%3Dc1%26pane%3D1')
  for (const where of [{ pathname: '/sign-in', search: '' }, { pathname: '/sign-in', search: '?rd=https://evil.example' }, { pathname: '//evil.example/x', search: '' }, { pathname: '/\\evil', search: '' }]) {
    expect(googleStartHref(where)).toBe('/oauth2/start?rd=%2F')
  }
})

test('the Google version points its button back at the page that was asked for and asks the server nothing', async () => {
  await renderGoogle()
  expect($('.si-google').getAttribute('href')).toBe('/oauth2/start?rd=%2F%3Fchat%3Dc1')
  expect(doc.querySelector('input')).toBeNull()
  expect(requested.filter(url => url.startsWith('/api/'))).toEqual([])
})

test('the Google version shows the removed and unavailable messages', async () => {
  await renderGoogle('removed')
  expect(banner().hidden).toBe(false)
  expect(banner().textContent).toContain('You were removed from Shikidan.')
  await renderGoogle('unavailable')
  expect(banner().textContent).toContain('Sign-in isn’t available right now.')
})
```

- [ ] **Step 5: Run and see them fail**

Run: `bun test test/sign-in.test.ts`
Expected: the own-process DOM run reports failures for the three new tests.

- [ ] **Step 6: Implement `googleStartHref`, and have `startSignIn` branch on `main.dataset.gate === 'google'`**

On the Google version:
- show the banner from `data-banner`, reusing the existing `showBanner` and banner-choice code moved out of the password flow;
- set `.si-google`'s `href` from `googleStartHref(location)`;
- return before any password-form code or `/api/` call.

`googleStartHref` uses `/` when the path is `/sign-in`, starts with `//` or starts with `/\`. Otherwise it uses `pathname + search`. The result is `'/oauth2/start?rd=' + encodeURIComponent(target)`.

- [ ] **Step 7: Style the link**

In `public/quiet.css`, add a `.si-google` rule next to `.si-submit`, so the link centers its text like the button and has no underline (`display: flex; align-items: center; justify-content: center; text-decoration: none;`).

- [ ] **Step 8: Add the Chromium test in `test/sign-in-browser.test.ts`**

```ts
test('the Google version shows the button inside the card, button-sized, with no inputs', async () => {
  const google = SignInPage({ banner: 'none', googleDomain: 'kumo.co' })
    .replace('<link rel="stylesheet" href="/quiet.css">', () => `<style>${CSS}</style>`)
    .replace(/<script\b[^>]*src=[^>]*><\/script>/g, '')
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await tab.setContent(google)
  const result = await tab.evaluate(() => {
    const card = document.querySelector('.si-card')!.getBoundingClientRect()
    const button = document.querySelector('.si-google')!.getBoundingClientRect()
    return { inside: button.left >= card.left && button.right <= card.right && button.top >= card.top && button.bottom <= card.bottom, height: button.height, inputs: document.querySelectorAll('input').length, underline: getComputedStyle(document.querySelector('.si-google')!).textDecorationLine }
  })
  await tab.close()
  expect(result).toEqual({ inside: true, height: expect.any(Number), inputs: 0, underline: 'none' })
  expect(result.height).toBeGreaterThanOrEqual(42)
})
```

- [ ] **Step 9: Run everything in this task**

Run: `bun test test/sign-in.test.ts && CHROMIUM_PATH=/usr/bin/chromium bun test test/sign-in-browser.test.ts`, then the typechecks from Global Constraints.
Expected: all pass, `0 fail`.

- [ ] **Step 10: Commit**

```bash
git add server/views/sign-in.ts client/sign-in.ts public/quiet.css test/sign-in.test.ts test/sign-in.dom.ts test/sign-in-browser.test.ts
git commit -m "feat(sign-in): a Google version of the sign-in page with one button and no password box"
```

---

### Task 2: Serve the page on the Google address without a token, and document it

**Files:**
- Modify: `server/cloudflare-access.ts` (`admitPublicHost`, about line 105)
- Modify: `server/index.ts` (`signInPage`, line 193; the `/` route, about line 556)
- Test: `test/public-domain-routes.test.ts`
- Modify: `docs/remote-access.md` (section "Your own domain with Google sign-in", lines 94–126)
- Create: `docs/decisions/2026-12-07-google-sign-in-page.md`

**Interfaces:**
- Consumes: `SignInPage({ banner, googleDomain })` from Task 1.
- Produces: `export const GOOGLE_SIGN_IN_FILES: ReadonlySet<string>`, the nine allowlist paths from Global Constraints, in `server/cloudflare-access.ts`.
- Produces: `export function googleSignInDomain(request: Request): string | null` in `server/cloudflare-access.ts`. It returns `config.domain` when `accessConfig()` is the Google gate and `requestHostname(request) === config.host`, and `null` otherwise.

- [ ] **Step 1: Write the failing tests in `test/public-domain-routes.test.ts`**

In the Google describe block (it starts at line 200; use its `viaGate`, `visit`, `NAVIGATION`, `SAME_ORIGIN` and `teamApp`):

```ts
test('a signed-out visitor gets Shikidan’s own sign-in page with one Google button', async () => {
  team = await teamApp()
  server = listen(team)
  const page = await viaGate('/sign-in', null, { headers: NAVIGATION })
  expect(page.status).toBe(401)
  expect(page.headers.get('x-skd-auth')).toBe('signin')
  const text = await page.text()
  expect(text).toContain('Sign in with Google')
  expect(text).toContain('Use your kumo.co account.')
  expect(text).not.toContain('type="password"')
})

test('the sign-in page’s own files load without a Google token, and nothing else does', async () => {
  team = await teamApp()
  server = listen(team)
  for (const path of ['/quiet.css', '/vendor/neumo-ui.css', '/fonts/JetBrainsMono-Regular.woff2', '/logo-wide.png', '/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/js/sign-in.js']) {
    expect((await viaGate(path, null)).status, path).toBe(200)
  }
  for (const path of ['/', '/?chat=c1', '/api/auth/me', '/api/auth/status', '/api/bots', '/js/shell.js', '/sw.js', '/logo-s.png', '/plugins.css', '/sign-in/x', '/SIGN-IN', '//quiet.css', '/js/%73ign-in.js', '/ws/terminal/t1']) {
    expect((await viaGate(path, null, { headers: SAME_ORIGIN })).status, path).toBe(403)
  }
  expect((await viaGate('/sign-in', null, { method: 'POST', headers: SAME_ORIGIN, body: {} })).status).toBe(403)
})

test('the sign-in files stay closed while team mode is off', async () => {
  team = await teamApp({ on: false })
  server = listen(team)
  expect((await viaGate('/sign-in', null, { headers: NAVIGATION })).status).toBe(403)
  expect((await viaGate('/quiet.css', null)).status).toBe(403)
})

test('/sign-in on the machine itself goes to the app', async () => {
  team = await teamApp()
  server = listen(team)
  const local = await fetch(`http://127.0.0.1:${server.port}/sign-in`, { redirect: 'manual' })
  expect(local.status).toBe(302)
  expect(local.headers.get('location')).toBe('/')
})
```

Extend the existing removed test (line 287) and unavailable test (line 335) with:

```ts
expect(text).toContain('Sign in with Google')
expect(text).not.toContain('type="password"')
```

Read the body once into `text`, because both tests currently call `.text()` inline.

In the Cloudflare describe block (line 79):

```ts
test('the Cloudflare address does not open the sign-in page or its files without an Access token', async () => {
  team = await teamApp()
  server = listen(team)
  expect((await viaTunnel('/sign-in', { email: null, headers: NAVIGATION })).status).toBe(403)
  expect((await viaTunnel('/quiet.css', { email: null })).status).toBe(403)
})
```

- [ ] **Step 2: Run and see them fail**

Run: `bun test test/public-domain-routes.test.ts`
Expected: the new Google tests and the two extended tests FAIL, and the Cloudflare one passes already. Everything else passes.

- [ ] **Step 3: Implement the allowlist in `admitPublicHost`**

When `email === null`, the gate is Google, the method is `GET` and `new URL(request.url).pathname` is in `GOOGLE_SIGN_IN_FILES`, return `undefined` without calling `markAccessVerified`. The team-mode-off refusal stays first.

- [ ] **Step 4: Add the route and the Google version in `server/index.ts`**

- Change `signInPage(banner, canReset)` to `signInPage(banner: SignInBanner, canReset: boolean, googleDomain?: string, status = 200): Response`.
- The `/` route passes `googleSignInDomain(request) ?? undefined`.
- Add `.get('/sign-in', …)` next to `/`:
  - when `googleSignInDomain(request)` is `null`, answer `302` with `location: /`;
  - otherwise return `signInPage('none', false, domain, 401)` with the header `x-skd-auth: signin` added.

- [ ] **Step 5: Run the tests**

Run: `bun test test/public-domain-routes.test.ts test/cloudflare-access.test.ts test/sign-in.test.ts`, then the typechecks.
Expected: all pass, `0 fail`.

- [ ] **Step 6: Update `docs/remote-access.md`**

- In the paragraph that starts "It answers there only while team mode is on", add the exception: the sign-in page and its own files are answered without a token, so a signed-out visitor sees Shikidan's sign-in page with a "Sign in with Google" button. Name the files.
- Replace the Caddy instructions in step 3 with this example:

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

- Step 5 ("Check it"): from outside, the address shows Shikidan's sign-in page with a "Sign in with Google" button, and the button leads to Google and back into the app.
- Add a "What keeps it safe" bullet: without a token, only `GET` of those files is answered. Everything else, including every `/api/` and `/ws/` path, gets `403`.

- [ ] **Step 7: Write `docs/decisions/2026-12-07-google-sign-in-page.md`**

Keep it to Context / Decision / Consequences, in the style of `docs/decisions/2026-12-01-google-sign-in-gate.md`. Cover:
- the owner wanted the app's own page before Google;
- the tokenless allowlist, `GET` only and Google gate only;
- Caddy rewrites in place, verified on Caddy 2.6.2 on 2026-12-07, so the button sends the current path and never reads `rd` from the URL;
- the Caddy file list and the app's allowlist must change together, and a drift shows as an unstyled page, not an opening.

- [ ] **Step 8: Run the full suite**

Run: `bun test`, then all four typechecks.
Expected: `0 fail`. If a known flake fails (for example stop-turns under load), re-run that file alone and note it.

- [ ] **Step 9: Commit**

```bash
git add server/cloudflare-access.ts server/index.ts test/public-domain-routes.test.ts docs/remote-access.md docs/decisions/2026-12-07-google-sign-in-page.md
git commit -m "feat(public-address): show Shikidan's sign-in page before Google on the Google sign-in address"
```

---

## Rollout (main session, not the builder)

1. Review the branch, then land it on local `main`. The push to GitHub needs the owner's explicit OK.
2. On kbot, press Update Shikidan, or run `shiki update apply --yes`.
3. Back up `/etc/caddy/Caddyfile`, write the new one from the docs example, run `caddy validate` and reload Caddy.
4. Check from outside:
   - a signed-out deep link shows the page;
   - the button goes to Google and back to that link;
   - a signed-in visit works;
   - signing out shows the page;
   - a signed-out `POST` gets `403`.
5. Undo if needed: restore the backed-up Caddyfile and reload.
