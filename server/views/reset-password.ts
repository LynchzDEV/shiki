import { layoutClassScript } from '../../client/shared'
import { LEGACY_STORAGE_COPY } from './legacy-storage'
import { SYMBOLS } from './symbols'

export function ResetPasswordPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Choose a password · Shikidan</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <script>${LEGACY_STORAGE_COPY}</script>
  <script>try{if(localStorage.getItem('skd.theme')==='dark')document.documentElement.dataset.theme='dark'}catch{}</script>
  <script>${layoutClassScript()}</script>
  <link rel="stylesheet" href="/quiet.css">
  <script src="/js/reset-password.js" type="module" defer></script>
</head>
<body>
${SYMBOLS}
  <main id="reset-password" class="si">
    <div class="si-logo" role="img" aria-label="Shikidan"></div>
    <form class="si-card" method="post" novalidate>
      <div class="si-head"><h1 class="si-title">Choose a password</h1><p class="si-lede">At least 10 characters. You’ll sign in with it next.</p></div>
      <div class="si-banner" role="status" hidden><svg aria-hidden="true"><use href="#alert-icon"></use></svg><span></span></div>
      <div class="si-field"><label class="si-label" for="rp-password">New password</label><span class="si-password"><input id="rp-password" name="password" type="password" autocomplete="new-password" minlength="10" maxlength="200" aria-describedby="rp-error" required></span><p class="si-error" id="rp-error" role="alert" hidden></p></div>
      <button type="submit" class="si-submit" disabled>Save password</button>
    </form>
  </main>
</body>
</html>`
}
