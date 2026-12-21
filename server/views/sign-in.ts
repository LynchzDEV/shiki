import { layoutClassScript } from '../../client/shared'
import { LEGACY_STORAGE_COPY } from './legacy-storage'
import { SYMBOLS } from './symbols'

export type SignInBanner = 'none' | 'ended' | 'unavailable' | 'removed'
export type SignInProps = { banner: SignInBanner; canReset?: boolean; googleDomain?: string }

const SPIRIT = '<span class="si-spirit" aria-hidden="true"><shiki-spirit kind="mochi" palette="sakura" size="76" track="1" shy="1" listen="down" label="Shikidan spirit"></shiki-spirit></span>'
const TITLE = '<h1 class="si-title">Sign in to <span class="si-accent">your team.</span></h1>'
const BANNER = '<div class="si-banner" role="status" hidden><svg aria-hidden="true"><use href="#alert-icon"></use></svg><span></span></div>'

const googleCard = (domain: string): string => `<div class="si-card">
      ${SPIRIT}
      <div class="si-head">${TITLE}<p class="si-lede">Use your ${domain} account.</p></div>
      ${BANNER}
      <a class="si-submit si-google" href="/oauth2/start?rd=%2F">Sign in with Google</a>
    </div>`

const passwordCard = (canReset: boolean): string => `<form class="si-card" method="post" novalidate>
      ${SPIRIT}
      <div class="si-head">${TITLE}<p class="si-lede">Ask your admin if you don’t have an account yet.</p></div>
      ${BANNER}
      <label class="si-field"><span class="si-label">Email</span><input name="email" type="email" autocomplete="email" placeholder="you@kumo.co" required></label>
      <div class="si-field"><label class="si-label" for="si-password">Password</label><span class="si-password"><input id="si-password" name="password" type="password" autocomplete="current-password" placeholder="••••••••" aria-describedby="si-error" required><button type="button" class="si-eye" title="Show password" aria-label="Show password" aria-pressed="false"><svg aria-hidden="true"><use href="#eye-icon"></use></svg></button></span><p class="si-error" id="si-error" role="alert" hidden></p></div>
      <button type="submit" class="si-submit" disabled>Sign in</button>
      <p class="si-note">You’ll stay signed in on this device for 7 days.</p>
    </form>
    ${canReset ? '<p class="si-forgot"><button type="button" class="text-button si-forgot-send">Forgot your password?</button> We’ll email you a link.</p>' : '<p class="si-forgot">Forgot your password? Your admin can reset it.</p>'}`

export function SignInPage(props: SignInProps): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · Shikidan</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <script>${LEGACY_STORAGE_COPY}</script>
  <script>try{if(localStorage.getItem('skd.theme')==='dark')document.documentElement.dataset.theme='dark'}catch{}</script>
  <script>${layoutClassScript()}</script>
  <link rel="stylesheet" href="/quiet.css">
  <script src="/js/sign-in.js" type="module" defer></script>
</head>
<body>
${SYMBOLS}
  <main id="sign-in" class="si" data-banner="${props.banner}"${props.googleDomain === undefined ? '' : ' data-gate="google"'}>
    <div class="si-logo" role="img" aria-label="Shikidan"></div>
    ${props.googleDomain === undefined ? passwordCard(props.canReset === true) : googleCard(props.googleDomain)}
  </main>
</body>
</html>`
}
