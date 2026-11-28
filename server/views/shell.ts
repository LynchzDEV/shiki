import { LEGACY_STORAGE_COPY } from './legacy-storage'
import { remoteAccessEnabled } from '../local-access'
import { SCREEN_LINK } from './screen-link'

export type ShellProps = { workspaceDir: string }

const LOCAL_ONLY_NOTE = 'This app answers only on this machine.'
const ROSTER_CLOSED_FOR_LINKS = `<script>if(matchMedia('(max-width: 899px), (orientation: landscape) and (max-height: 500px) and (pointer: coarse)').matches&&new RegExp(${JSON.stringify(SCREEN_LINK)}).test(location.search+location.hash))document.getElementById('sb-shell').classList.add('collapsed')</script>`
const TAILSCALE_NOTE = 'This app answers on this machine and to the Tailscale users you allow.'

const BOT_CHARACTERS = [['kitsune', 'peach'], ['mochi', 'sakura'], ['kumo', 'sky'], ['ofuda', 'paper'], ['hoshi', 'lilac'], ['tama', 'lilac']]
const BOT_COLOURS = ['sakura', 'lilac', 'sky', 'mint', 'peach', 'paper']
const capital = (word: string): string => word[0]!.toUpperCase() + word.slice(1)
const BOT_DIALOGS = `
  <dialog id="bot-new" class="bot-new" aria-labelledby="bot-new-title">
    <form id="bot-new-form" class="bot-new-form">
      <header class="bot-new-head"><strong id="bot-new-title" class="bot-new-title">New bot</strong><span class="bot-new-from"></span><button type="button" id="bot-new-close" class="bot-new-close" aria-label="Close"><svg aria-hidden="true"><use href="#close-icon"/></svg></button></header>
      <div class="bot-new-body">
        <div id="bot-new-banner" class="bot-new-banner" role="alert" hidden><span>Couldn’t save. Your changes are kept.</span><button type="button">Try again</button></div>
        <div id="bot-new-start" class="bot-new-start" hidden><span class="bot-new-label">Start from</span><div class="bot-new-starts"></div></div>
        <div class="bot-new-look">
          <span class="bot-new-face"><shiki-spirit id="bot-new-preview" kind="kitsune" palette="peach" size="84" state="listening" track="1" listen="" aria-hidden="true"></shiki-spirit></span>
          <div class="bot-new-picks">
            <span class="bot-new-label">Character</span>
            <div class="bot-new-kinds" role="group" aria-label="Character">${BOT_CHARACTERS.map(([kind, palette]) => `<button type="button" class="bot-new-kind" data-value="${kind}" data-palette="${palette}" aria-pressed="false" aria-label="${capital(kind)}" title="${capital(kind)}"><shiki-spirit kind="${kind}" palette="${palette}" size="32" still="" aria-hidden="true"></shiki-spirit></button>`).join('')}</div>
            <div class="bot-new-swatches" role="group" aria-label="Colour"><span class="bot-new-label">Colour</span>${BOT_COLOURS.map(palette => `<button type="button" class="bot-new-swatch" data-value="${palette}" aria-pressed="false" aria-label="${capital(palette)}" title="${palette}"></button>`).join('')}</div>
          </div>
        </div>
        <label class="bot-new-field"><span class="bot-new-label">Name</span><input id="bot-new-name" maxlength="40" autocomplete="off" spellcheck="false" aria-describedby="bot-new-name-error"><span id="bot-new-name-error" class="bot-new-error" hidden></span></label>
        <label class="bot-new-field"><span class="bot-new-label bot-new-label-row"><span>Instructions</span><span id="bot-new-count" class="bot-new-hint">Starts from the preset. Yours to change.</span></span><textarea id="bot-new-instructions" rows="3"></textarea></label>
        <div class="bot-new-pair">
          <label class="bot-new-field"><span class="bot-new-label">Model</span><span class="bot-new-model"><img id="bot-new-engine" alt=""><select id="bot-new-model"></select><span id="bot-new-model-fixed" class="bot-new-model-fixed" hidden></span><svg class="bot-new-chevron" aria-hidden="true"><use href="#chevron-icon"/></svg><svg class="bot-new-model-lock" aria-hidden="true"><use href="#lock-icon"/></svg></span></label>
          <div class="bot-new-field bot-new-asks"><span class="bot-new-label">Can ask</span><span id="bot-new-ask" class="bot-new-ask"></span></div>
        </div>
        <div id="bot-new-locked" class="bot-new-locked"><p><svg aria-hidden="true"><use href="#lock-icon"/></svg><span><span class="bot-new-why"></span><span class="bot-new-why-more">. You can turn tools off later in the bot’s settings.</span></span></p><dl></dl><p class="bot-new-summary"></p></div>
      </div>
      <footer class="bot-new-foot"><span>You can edit or remove it later in Bots.</span><button type="button" id="bot-new-cancel" class="bot-new-cancel">Cancel</button><button type="button" id="bot-new-create" class="bot-new-create">Create bot</button></footer>
    </form>
  </dialog>
  <dialog id="bot-remove" class="bot-remove" aria-labelledby="bot-remove-head" aria-describedby="bot-remove-body">
    <div class="bot-remove-top"><span class="bot-remove-face"></span><div><strong id="bot-remove-head" class="bot-remove-head"></strong><span id="bot-remove-body" class="bot-remove-body"></span></div></div>
    <span id="bot-remove-error" class="bot-remove-error" role="alert" hidden>Couldn’t remove. Try again.</span>
    <div class="bot-remove-actions"><button type="button" id="bot-remove-cancel" class="bot-remove-cancel">Cancel</button><button type="button" id="bot-remove-confirm" class="bot-remove-confirm">Remove bot</button></div>
  </dialog>
  <dialog id="cfg-save-confirm" class="cfg-confirm" aria-labelledby="cfg-save-head">
    <strong id="cfg-save-head" class="cfg-confirm-head"></strong>
    <p class="cfg-confirm-body">These bots made from it use the new tools from their next message. Their past chats don’t change.</p>
    <div class="cfg-confirm-list"></div>
    <div class="cfg-confirm-actions"><button type="button" id="cfg-save-cancel">Cancel</button><button type="button" id="cfg-save-go" class="cfg-confirm-primary">Save preset</button></div>
  </dialog>
  <dialog id="ta-confirm" class="cfg-confirm ta-confirm" aria-labelledby="ta-confirm-head" aria-describedby="ta-confirm-body">
    <div class="ta-confirm-top"><span class="ta-confirm-tile"></span><strong id="ta-confirm-head" class="cfg-confirm-head"></strong></div>
    <p id="ta-confirm-body" class="cfg-confirm-body"></p>
    <div class="cfg-confirm-list"></div>
    <div class="cfg-confirm-actions"><button type="button" id="ta-confirm-cancel">Cancel</button><button type="button" id="ta-confirm-go" class="cfg-confirm-danger"></button></div>
  </dialog>
  <dialog id="cfg-leave" class="cfg-confirm" aria-labelledby="cfg-leave-head" aria-describedby="cfg-leave-body">
    <strong id="cfg-leave-head" class="cfg-confirm-head">Leave without saving?</strong>
    <p id="cfg-leave-body" class="cfg-confirm-body"></p>
    <div class="cfg-confirm-actions"><button type="button" id="cfg-leave-stay">Stay</button><button type="button" id="cfg-leave-discard" class="cfg-confirm-danger">Discard changes</button></div>
  </dialog>
  <dialog id="projects" class="bot-new projects" aria-labelledby="projects-title">
    <form id="projects-form-shell" class="bot-new-form">
      <header class="bot-new-head"><button type="button" id="projects-back" class="bot-new-close" aria-label="Back to Projects" hidden><svg aria-hidden="true"><use href="#back-icon"/></svg></button><strong id="projects-title" class="bot-new-title">Projects</strong><span class="bot-new-from"></span><button type="button" id="projects-close" class="bot-new-close" aria-label="Close"><svg aria-hidden="true"><use href="#close-icon"/></svg></button></header>
      <div id="projects-list" class="bot-new-body"></div>
      <div id="projects-form" class="bot-new-body" hidden>
        <div id="projects-banner" class="bot-new-banner" role="alert" hidden></div>
        <label class="bot-new-field"><span class="bot-new-label">Name</span><input id="project-name" maxlength="40" autocomplete="off" spellcheck="false" aria-describedby="project-name-error"><span id="project-name-error" class="bot-new-error" hidden></span></label>
        <label class="bot-new-field"><span class="bot-new-label bot-new-label-row"><span>Description</span><span id="project-description-count" class="bot-new-hint" data-count=""></span></span><textarea id="project-description" rows="2" maxlength="200"></textarea></label>
        <div class="bot-new-field"><span class="bot-new-label">Repos in Chat home</span><div id="project-repos" class="cfg-projects"></div><span id="project-repos-note" class="cfg-hint"></span></div>
      </div>
      <footer class="bot-new-foot"><span>Every bot that ticks a project can read its repos.</span><button type="button" id="projects-cancel" class="bot-new-cancel">Cancel</button><button type="button" id="projects-save" class="bot-new-create">New project</button></footer>
    </form>
  </dialog>
  <dialog id="project-confirm" class="cfg-confirm" aria-labelledby="project-confirm-head" aria-describedby="project-confirm-body">
    <strong id="project-confirm-head" class="cfg-confirm-head"></strong>
    <p id="project-confirm-body" class="cfg-confirm-body"></p>
    <div class="cfg-confirm-list"></div>
    <div class="cfg-confirm-actions"><button type="button" id="project-confirm-cancel">Cancel</button><button type="button" id="project-confirm-go" class="cfg-confirm-primary"></button></div>
  </dialog>`

const BODY = `
  <svg class="symbols" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <symbol id="search-icon" viewBox="0 0 20 20"><circle cx="8.5" cy="8.5" r="5.7"/><path d="m13 13 4 4"/></symbol>
    <symbol id="plus-icon" viewBox="0 0 20 20"><path d="M10 4v12M4 10h12"/></symbol>
    <symbol id="sidebar-icon" viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M8 4v12"/></symbol>
    <symbol id="history-icon" viewBox="0 0 20 20"><path d="M3 7a7 7 0 1 1-1 5M3 3v4h4M10 6v4l3 2"/></symbol>
    <symbol id="arrow-icon" viewBox="0 0 20 20"><path d="M10 16V4M5 9l5-5 5 5"/></symbol>
    <symbol id="pause-icon" viewBox="0 0 20 20"><path d="M7.5 5v10M12.5 5v10"/></symbol>
    <symbol id="play-icon" viewBox="0 0 20 20"><path d="M7 5.2v9.6a.6.6 0 0 0 .9.5l7.4-4.8a.6.6 0 0 0 0-1L7.9 4.7a.6.6 0 0 0-.9.5Z"/></symbol>
    <symbol id="stop-icon" viewBox="0 0 20 20"><rect x="5.5" y="5.5" width="9" height="9" rx="1.5" fill="currentColor" stroke="none"/></symbol>
    <symbol id="stop-outline-icon" viewBox="0 0 20 20"><rect x="6" y="6" width="8" height="8" rx="1.5"/></symbol>
    <symbol id="bell-icon" viewBox="0 0 20 20"><path d="M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5h-12z"/><path d="M8.5 17a1.6 1.6 0 0 0 3 0"/></symbol>
    <symbol id="agents-icon" viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M11 4v12M6 8h2M6 11h2"/></symbol>
    <symbol id="flow-icon" viewBox="0 0 20 20"><rect x="2" y="7" width="5" height="6" rx="1.5"/><rect x="13" y="2" width="5" height="6" rx="1.5"/><rect x="13" y="12" width="5" height="6" rx="1.5"/><path d="M7 10h3V5h3M10 10v5h3"/></symbol>
    <symbol id="close-icon" viewBox="0 0 20 20"><path d="m5 5 10 10M15 5 5 15"/></symbol>
    <symbol id="expand-icon" viewBox="0 0 20 20"><path d="M3 8V3h5M17 8V3h-5M3 12v5h5M17 12v5h-5"/></symbol>
    <symbol id="rec-icon" viewBox="0 0 20 20"><path d="M10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3M4.7 4.7l2.1 2.1M13.2 13.2l2.1 2.1M4.7 15.3l2.1-2.1M13.2 6.8l2.1-2.1"/></symbol>
    <symbol id="spark-icon" viewBox="0 0 24 24"><path d="m14 3 2.4 6.6L23 12l-6.6 2.4L14 21l-2.4-6.6L5 12l6.6-2.4L14 3ZM5 3l1 3 3 1-3 1-1 3-1-3-3-1 3-1 1-3Z"/></symbol>
    <symbol id="key-icon" viewBox="0 0 20 20"><circle cx="7" cy="12" r="3.5"/><path d="m9.5 9.5 6-6M13 6l2 2M11.5 7.5l1.5 1.5"/></symbol>
    <symbol id="alert-icon" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M10 6.5v4.2M10 13.4v.1"/></symbol>
    <symbol id="lock-icon" viewBox="0 0 20 20"><rect x="4" y="8" width="12" height="9" rx="2"/><path d="M7 8V6a3 3 0 0 1 6 0v2M10 11v3"/></symbol>
    <symbol id="back-icon" viewBox="0 0 20 20"><path d="M16 10H4m5-5-5 5 5 5"/></symbol>
    <symbol id="folder-icon" viewBox="0 0 20 20"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H8l1.5 2h6A1.5 1.5 0 0 1 17 8.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5Z"/></symbol>
    <symbol id="check-icon" viewBox="0 0 20 20"><path d="m5 10.5 3.2 3L15 6.5"/></symbol>
    <symbol id="pencil-icon" viewBox="0 0 20 20"><path d="M12.5 4.5 15.5 7.5 7.5 15.5H4.5v-3Z"/></symbol>
    <symbol id="plan-icon" viewBox="0 0 20 20"><path d="M6 3h8l3 3v11H6z"/><path d="M9 9h5M9 12h5M9 15h3"/></symbol>
    <symbol id="check-circle-icon" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="m7 10 2 2 4-4"/></symbol>
    <symbol id="code-icon" viewBox="0 0 20 20"><path d="m7 6-4 4 4 4M13 6l4 4-4 4"/></symbol>
    <symbol id="eye-icon" viewBox="0 0 20 20"><path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5z"/><circle cx="10" cy="10" r="2.5"/></symbol>
    <symbol id="session-icon" viewBox="0 0 20 20"><path d="M4 4h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 14h-7l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4z"/></symbol>
    <symbol id="auto-icon" viewBox="0 0 20 20"><circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.5 1.5"/></symbol>
    <symbol id="terminal-icon" viewBox="0 0 20 20"><rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="m6 8 2.5 2L6 12M10.5 12H14"/></symbol>
    <symbol id="keyboard-icon" viewBox="0 0 20 20"><rect x="2" y="5" width="16" height="10" rx="2"/><path d="M5 8h1M8 8h1M11 8h1M14 8h1M6 12h8"/></symbol>
    <symbol id="file-icon" viewBox="0 0 20 20"><path d="M5 2.5h6.5L15 6v11.5H5Z"/><path d="M11.5 2.5V6H15"/></symbol>
    <symbol id="clip-icon" viewBox="0 0 20 20"><path d="M15.5 9.5 9.8 15.2a3.7 3.7 0 0 1-5.2-5.2l6.2-6.2a2.5 2.5 0 0 1 3.5 3.5l-6.1 6.1a1.2 1.2 0 0 1-1.7-1.7l5.5-5.5"/></symbol>
    <symbol id="up-icon" viewBox="0 0 20 20"><path d="m5 12 5-5 5 5"/></symbol>
    <symbol id="down-icon" viewBox="0 0 20 20"><path d="m5 8 5 5 5-5"/></symbol>
    <symbol id="settings-icon" viewBox="0 0 20 20"><circle cx="10" cy="10" r="2.5"/><circle cx="10" cy="10" r="5.5"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/></symbol>
    <symbol id="chevron-icon" viewBox="0 0 20 20"><path d="m6 8 4 4 4-4"/></symbol>
    <symbol id="more-icon" viewBox="0 0 20 20"><circle cx="5" cy="10" r="1.3" fill="currentColor" stroke="none"/><circle cx="10" cy="10" r="1.3" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1.3" fill="currentColor" stroke="none"/></symbol>
    <symbol id="pin-icon" viewBox="0 0 20 20"><path d="M8 3h4l-.5 4.5L14 10v1.5H6V10l2.5-2.5z"/><path d="M10 11.5V17"/></symbol>
    <symbol id="export-icon" viewBox="0 0 20 20"><path d="M10 3v10M6 9l4 4 4-4M4 16h12"/></symbol>
    <symbol id="trash-icon" viewBox="0 0 20 20"><path d="M4 6h12M8 6V4h4v2M6 6l.8 10h6.4L14 6M8.5 9v4.5M11.5 9v4.5"/></symbol>
    <symbol id="duplicate-icon" viewBox="0 0 20 20"><rect x="7" y="7" width="9" height="9" rx="2"/><path d="M4 13V5.5A1.5 1.5 0 0 1 5.5 4H13"/></symbol>
    <symbol id="users-icon" viewBox="0 0 20 20"><circle cx="8" cy="7" r="2.8"/><path d="M3 16c.6-2.8 2.6-4.3 5-4.3s4.4 1.5 5 4.3"/><path d="M13.2 4.5a2.6 2.6 0 0 1 0 5M14.6 11.9c1.3.5 2.1 1.8 2.4 4.1"/></symbol>
    <symbol id="branch-icon" viewBox="0 0 20 20"><circle cx="6" cy="4.5" r="1.8"/><circle cx="6" cy="15.5" r="1.8"/><circle cx="14" cy="7" r="1.8"/><path d="M6 6.3v7.4M14 8.8c0 3-2.5 3.7-8 4.9"/></symbol>
    <symbol id="copy-icon" viewBox="0 0 20 20"><rect x="7" y="7" width="9.5" height="9.5" rx="2"/><path d="M13 7V5a1.5 1.5 0 0 0-1.5-1.5h-6A1.5 1.5 0 0 0 4 5v6a1.5 1.5 0 0 0 1.5 1.5H7"/></symbol>
    <symbol id="open-icon" viewBox="0 0 20 20"><path d="M11 4h5v5M16 4l-7 7M14 12v3.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9a.5.5 0 0 1 .5-.5H8"/></symbol>
    <symbol id="store-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8 5 3.5h10L16.5 8"/><path d="M3.5 8a2.2 2.2 0 0 0 4.3 0 2.2 2.2 0 0 0 4.4 0 2.2 2.2 0 0 0 4.3 0"/><path d="M4.5 10v6.5h11V10"/><path d="M8.5 16.5v-3.5h3v3.5"/></symbol>
    <symbol id="mk-globe" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="6.5"/><path d="M3.5 10h13M10 3.5c2 2 2.8 4.2 2.8 6.5S12 14.5 10 16.5C8 14.5 7.2 12.3 7.2 10S8 5.5 10 3.5z"/></symbol>
    <symbol id="mk-shield" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M10 3 4.5 5v4.6c0 3.4 2.3 5.9 5.5 7.4 3.2-1.5 5.5-4 5.5-7.4V5z"/></symbol>
    <symbol id="mk-key" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="7" cy="12.5" r="3.2"/><path d="m9.3 10.2 6.2-6.2M13.2 6.3l1.8 1.8"/></symbol>
    <symbol id="mk-warn" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.5 17 16H3z"/><path d="M10 8.5v3.5M10 14.2v.1"/></symbol>
    <symbol id="mk-chat" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3h0A1.5 1.5 0 0 1 4 11.5z"/></symbol>
    <symbol id="mk-link" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1"/><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1"/></symbol>
    <symbol id="mk-refresh" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 9A5.5 5.5 0 0 0 5.4 6.5M4.5 11a5.5 5.5 0 0 0 10.1 2.5"/><path d="M5 3.5v3h3M15 16.5v-3h-3"/></symbol>
    <symbol id="q-grip" viewBox="0 0 20 20" fill="currentColor" stroke="none"><circle cx="7.5" cy="5" r="1.3"/><circle cx="12.5" cy="5" r="1.3"/><circle cx="7.5" cy="10" r="1.3"/><circle cx="12.5" cy="10" r="1.3"/><circle cx="7.5" cy="15" r="1.3"/><circle cx="12.5" cy="15" r="1.3"/></symbol>
    <symbol id="q-queue" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="13" height="4" rx="1.3"/><path d="M3.5 11h13M3.5 14.5h9"/></symbol>
    <symbol id="roster-bell" viewBox="0 0 20 20"><path d="M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.5 1.5h-12z"/><path d="M8.5 17h3"/></symbol>
    <symbol id="roster-queue" viewBox="0 0 20 20"><path d="M4 5.5h12M4 10h12M4 14.5h8"/></symbol>
    <symbol id="roster-flow" viewBox="0 0 20 20"><circle cx="5" cy="5" r="2"/><circle cx="15" cy="10" r="2"/><circle cx="5" cy="15" r="2"/><path d="M7 5h3a3 3 0 0 1 3 3M7 15h3a3 3 0 0 0 3-3"/></symbol>
    <symbol id="roster-agents" viewBox="0 0 20 20"><circle cx="7" cy="7" r="2.5"/><circle cx="14" cy="8" r="2"/><path d="M2.5 16c.5-2.7 2.3-4 4.5-4s4 1.3 4.5 4M12 12.2c2.4-.4 4.6.6 5.3 3.3"/></symbol>
    <symbol id="roster-studio" viewBox="0 0 20 20"><path d="M11 3.5 12.4 8l4.1 1.5-4.1 1.5L11 15.5 9.6 11 5.5 9.5 9.6 8z"/><path d="M5 3v3M3.5 4.5h3"/></symbol>
    <symbol id="bot-icon" viewBox="0 0 20 20"><rect x="3.5" y="6.5" width="13" height="10" rx="3"/><path d="M10 6.5V3.8M8 3.5h4"/><circle cx="7.6" cy="11.5" r=".9" fill="currentColor" stroke="none"/><circle cx="12.4" cy="11.5" r=".9" fill="currentColor" stroke="none"/></symbol>
    <symbol id="link-icon" viewBox="0 0 20 20"><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1"/></symbol>
    <symbol id="q-clock" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="10" r="6.5"/><path d="M10 6.5V10l2.3 1.4"/></symbol>
  </svg>
  <canvas id="backdrop" class="backdrop" aria-hidden="true"></canvas>
  <div class="sb-shell" id="sb-shell">${ROSTER_CLOSED_FOR_LINKS}
  <aside id="sidebar" class="sb" aria-label="Bots and terminals">
    <div class="sb-open">
      <div class="sb-top"><button type="button" class="sb-icon" data-sidebar-toggle aria-expanded="true" aria-controls="sidebar" aria-label="Hide sidebar" title="Hide sidebar"><svg><use href="#sidebar-icon"/></svg></button><span class="sp"></span><img class="sb-logo" src="/logo-stacked.png" alt="Shikidan"><span class="sp"></span><button type="button" id="search" class="sb-icon" aria-pressed="false" aria-label="Search chats" title="Search chats"><svg><use href="#search-icon"/></svg></button></div>
      <nav class="sb-destinations" aria-label="Go to"><button type="button" class="sb-link" data-proxy="open-attention"><svg><use href="#roster-bell"/></svg>Waiting on you<span class="count" data-waiting-count hidden></span></button><button type="button" class="sb-link" data-show="queue"><svg><use href="#roster-queue"/></svg>Queue</button><button type="button" class="sb-link" data-proxy="toggle-flow"><svg><use href="#roster-flow"/></svg>Flow</button><button type="button" class="sb-link" data-proxy="open-agents"><svg><use href="#roster-agents"/></svg>Agents</button><button type="button" class="sb-link" data-proxy="open-studio"><svg><use href="#roster-studio"/></svg>Studio</button></nav>
      <button type="button" id="new-chat" class="sb-new"><svg><use href="#plus-icon"/></svg>New chat<span class="sb-new-hint">bot or group</span></button>
      <button type="button" class="sb-new" data-live><svg><use href="#terminal-icon"/></svg>New terminal</button>
      <nav id="sidebar-list" class="sb-list" aria-label="Bots and terminals"></nav>
      <div class="sb-foot"><button type="button" id="open-bots" class="sb-link" data-show="bots"><svg><use href="#bot-icon"/></svg>Bots</button><button type="button" id="open-connectors" class="sb-link"><svg><use href="#link-icon"/></svg>Connectors</button><button type="button" id="open-marketplace" class="sb-link"><svg><use href="#store-icon"/></svg>Marketplace</button><button type="button" id="open-account" class="sb-acct" aria-haspopup="menu" aria-expanded="false" aria-label="Account" title="Account"><span class="sb-ini" aria-hidden="true">Y</span><span class="sb-who"><strong>You</strong><small>Admin</small></span><span class="sb-more"><svg aria-hidden="true"><use href="#more-icon"/></svg></span></button></div>
    </div>
    <div class="sb-strip">
      <img class="sb-strip-logo" src="/logo-stacked.png" alt="Shikidan">
      <button type="button" class="sb-icon" data-sidebar-toggle aria-expanded="false" aria-controls="sidebar" aria-label="Show sidebar" title="Show sidebar"><svg><use href="#sidebar-icon"/></svg></button>
      <button type="button" class="sb-icon accent" data-click="new-chat" aria-label="New chat" title="New chat"><svg><use href="#plus-icon"/></svg></button>
      <button type="button" class="sb-icon" data-click="search" aria-label="Search chats" title="Search chats"><svg><use href="#search-icon"/></svg></button>
      <span class="sb-sep"></span>
      <nav id="sidebar-mini" class="sb-mini-list" aria-label="Bots"></nav>
      <span class="sp"></span>
      <button type="button" class="sb-icon" data-click="open-bots" aria-label="Bots" title="Bots"><svg><use href="#bot-icon"/></svg></button>
      <button type="button" class="sb-icon" data-click="open-connectors" aria-label="Connectors" title="Connectors"><svg><use href="#link-icon"/></svg></button>
      <button type="button" class="sb-icon" data-click="open-marketplace" aria-label="Marketplace" title="Marketplace"><svg><use href="#store-icon"/></svg></button>
      <button type="button" class="sb-icon sb-ini" data-account aria-haspopup="menu" aria-expanded="false" aria-label="Account" title="Account">Y</button>
    </div>
  </aside>
  <main class="canvas">
    <header class="toolbar">
      <button type="button" id="phone-sessions" class="round phone-nav" data-sidebar-toggle aria-label="Sessions" aria-controls="sidebar" aria-expanded="false" title="Sessions"><svg><use href="#sidebar-icon"/></svg><span class="count" data-waiting-count hidden></span></button><img class="phone-logo" src="/logo-stacked.png" alt="Shikidan">
      <nav aria-label="Session activity">
        <section class="usage-card" aria-label="Provider usage">
          <div class="usage-track" id="usage-track"></div>
        </section>
        <button id="open-studio" class="pill" type="button" aria-pressed="false">Studio</button>
        <button id="toggle-flow" class="round quiet-control" aria-label="Flow" title="Flow" aria-expanded="false" aria-controls="flow"><svg><use href="#flow-icon"/></svg></button>
        <button id="open-agents" class="round quiet-control" aria-expanded="false" aria-controls="agents" aria-label="Agents" title="Agents"><svg><use href="#agents-icon"/></svg><span id="agents-count" class="count" hidden></span></button>
        <button id="open-attention" class="round quiet-control nt-bell" type="button" aria-expanded="false" aria-controls="attention" aria-label="Waiting on you" title="Waiting on you"><svg><use href="#bell-icon"/></svg><span id="attention-count" class="count" hidden></span></button>
      </nav>
      <button type="button" id="screen-actions" class="round phone-nav" aria-label="More" aria-haspopup="menu" aria-expanded="false" title="More"><svg><use href="#more-icon"/></svg></button>
    </header>

    <div class="workspace">
    <div class="chat-container">
    <section id="flow" class="inline-flow" aria-labelledby="flow-title" aria-hidden="true" inert>
      <div class="flow-inner"><div class="flow-card">
        <header class="flow-head">
          <div class="flow-title"><h2 id="flow-title">Session flow</h2><button id="flow-back" class="text-button flow-back" type="button" hidden><svg aria-hidden="true"><use href="#back-icon"/></svg>All flows</button><select id="flow-runs" class="flow-runs" aria-label="Flows in this session" hidden></select><small id="flow-meta" class="flow-meta"></small></div>
          <div id="flow-pills" class="flow-pills"></div>
          <div class="flow-actions"><button id="flow-save" class="pill flow-sm" type="button" hidden>Save as workflow</button><button id="flow-pause" class="round flow-icon-button" type="button" aria-label="Pause" title="Pause" hidden><svg aria-hidden="true"><use href="#pause-icon"/></svg></button><button id="flow-stop" class="round flow-icon-button flow-stop flow-confirm" type="button" aria-label="Stop" title="Stop" hidden><svg aria-hidden="true"><use href="#stop-icon"/></svg></button><span class="term-bar-sep flow-sep" hidden></span><button id="close-flow" class="round" aria-label="Collapse flow"><svg><use href="#close-icon"/></svg></button></div>
        </header>
        <div id="flow-banner" class="flow-banner" role="status" hidden><span class="flow-mark"></span><p></p><div class="flow-banner-actions"></div></div>
        <ol id="flow-rows" class="flow-rows" hidden></ol>
        <div id="flow-stage" class="flow-stage" role="group" tabindex="0" aria-label="Flow graph. Arrow keys pan, plus and minus zoom, 0 fits" hidden><div id="flow-canvas" class="flow-canvas"></div><div class="flow-zoom" hidden><button class="flow-zoom-button" type="button" data-zoom="out" aria-label="Zoom out">&minus;</button><button class="flow-zoom-button" type="button" data-zoom="in" aria-label="Zoom in">+</button><button class="flow-zoom-button" type="button" data-zoom="fit">Fit</button><button class="flow-zoom-button" type="button" data-zoom="follow" aria-pressed="true">Follow</button></div></div>
        <div id="flow-term" class="term-host flow-term" role="region" aria-label="Step output" hidden></div>
        <div id="flow-quick" class="flow-quick" hidden><p class="muted">No flow for this work. The agents run directly.</p><ol id="flow-quick-list"></ol></div>
        <p id="flow-empty" class="flow-empty muted">Your session’s flow will appear here.</p>
      </div></div>
    </section>

    <div class="toast" id="toast" role="status" hidden></div>
    <section id="live" class="live-workspace" aria-label="Live terminals" hidden>
      <div class="live-main" id="live-main">
        <template id="term-bar"><div class="term-bar"><button type="button" class="sb-icon term-bar-mobile" data-sidebar-sheet aria-label="Sessions" title="Sessions"><svg><use href="#sidebar-icon"/></svg></button><span class="term-bar-logo"><img alt=""></span><span class="term-bar-name"></span><button class="term-bar-status" type="button" data-kind="muted" disabled><i></i><span>Connecting…</span></button><span class="term-bar-sep"></span><button class="term-bar-find" type="button" aria-label="Find in this terminal"><svg aria-hidden="true"><use href="#search-icon"/></svg></button><button type="button" class="sb-icon term-bar-mobile" data-click="toggle-flow" aria-label="Flow" title="Flow"><svg><use href="#flow-icon"/></svg></button><button type="button" class="sb-icon term-bar-mobile" data-click="open-attention" aria-label="Waiting on you" title="Waiting on you"><svg><use href="#bell-icon"/></svg></button><button type="button" class="sb-icon term-bar-mobile" data-keyboard aria-label="Keyboard" aria-pressed="false" title="Keyboard"><svg><use href="#keyboard-icon"/></svg></button><button type="button" class="sb-icon term-bar-mobile" data-attach aria-label="Attach files" title="Attach files"><svg><use href="#clip-icon"/></svg></button><button type="button" class="sb-icon term-bar-mobile" data-term-menu aria-label="Terminal actions" aria-haspopup="menu" aria-expanded="false" title="Terminal actions"><svg><use href="#more-icon"/></svg></button><div class="find" id="find" hidden><input id="find-input" type="text" placeholder="Find" aria-label="Find in this terminal" autocomplete="off"><span id="find-count" role="status"></span><button class="round" id="find-prev" type="button" aria-label="Previous match"><svg><use href="#up-icon"/></svg></button><button class="round" id="find-next" type="button" aria-label="Next match"><svg><use href="#down-icon"/></svg></button><button class="round" id="find-close" type="button" aria-label="Close find"><svg><use href="#close-icon"/></svg></button></div></div></template>
        <div class="drop-stage" id="drop-stage" data-dragging="false"><div id="live-stage" class="live-stage"></div><div class="drop-zone right" id="drop-right" data-hot="false">Drop to open beside</div><div class="drop-zone bottom" id="drop-bottom" data-hot="false">Drop to open below</div><div class="drop-over" id="drop-over" hidden><svg class="drop-over-icon"><use href="#file-icon"/></svg><strong id="drop-over-title">Drop to add files</strong><small>Their paths are typed at the prompt · up to 100 MB each</small></div><button type="button" id="live-jump" class="live-jump" hidden></button></div>
        <div id="key-row" class="key-row" role="toolbar" aria-label="Terminal keys"><button type="button" data-key="esc">Esc</button><button type="button" data-key="tab">Tab</button><button type="button" data-key="ctrl" aria-pressed="false">Ctrl</button><button type="button" data-key="ctrl-c" aria-label="Control C">^C</button><button type="button" data-key="scroll-up" class="key-scroll" aria-label="Scroll up"><svg aria-hidden="true"><use href="#up-icon"/></svg><small>scroll</small></button><button type="button" data-key="scroll-down" class="key-scroll" aria-label="Scroll down"><svg aria-hidden="true"><use href="#down-icon"/></svg><small>scroll</small></button><button type="button" data-key="left" aria-label="Left">&larr;</button><button type="button" data-key="right" aria-label="Right">&rarr;</button><button type="button" data-key="enter" aria-label="Enter">&#9166;</button><button type="button" data-key="paste">Paste</button></div>
        <div id="term-park" hidden></div>
        <input type="file" multiple id="term-attach-input" hidden>
      </div>
    </section>

    <header id="chat-head" class="chat-head" hidden>
      <button type="button" class="round chat-head-nav" data-sidebar-toggle aria-controls="sidebar" aria-expanded="false" aria-label="Sessions" title="Sessions"><svg><use href="#sidebar-icon"/></svg><span class="count" data-waiting-count hidden></span></button>
      <span class="chat-head-tile" id="chat-head-tile"></span>
      <span class="chat-head-text"><span class="chat-head-l1"><strong id="chat-head-name"></strong><span id="chat-head-status"></span></span><span class="chat-head-l2" id="chat-head-about"></span></span>
      <span class="chat-chats"><button type="button" class="chat-chats-button" id="chat-chats" aria-haspopup="menu" aria-expanded="false" hidden></button></span>
      <button type="button" class="round chat-head-more" data-screen-actions aria-label="More" aria-haspopup="menu" aria-expanded="false" title="More"><svg><use href="#more-icon"/></svg></button>
    </header>
    <div class="stage">
      <section id="welcome" class="welcome" aria-labelledby="welcome-title">
        <h1 id="welcome-title" class="welcome-logo"><img src="/logo-wide.png" alt="Shikidan" width="440" height="165"></h1>
        <p>What should your team build today?</p>
        <div class="recent-bots" id="recent-bots" hidden></div>
      </section>

      <section id="history" class="history content-width" aria-labelledby="history-title" hidden>
        <header class="history-heading"><h1 id="history-title">History <span id="history-count"></span></h1><label class="search-field"><svg aria-hidden="true"><use href="#search-icon"/></svg><input id="chat-search" type="search" placeholder="Search history" aria-label="Search history"></label></header>
        <div class="history-list" id="history-list"></div>
        <p id="no-results" class="muted" hidden>Nothing matches. Try another search.</p>
      </section>

      <section id="conversation" class="conversation content-width" aria-label="Conversation" hidden>
        <div id="messages" class="chat" role="log" aria-live="polite"></div>
        <div id="queued" class="queued" aria-label="Queued messages"></div>
      </section>
      <section id="studio" class="studio" aria-label="Workflow Studio" hidden>
        <header class="studio-heading"><div><h1>Studio</h1><p class="muted">Give your AI team a way to work.</p></div><nav id="studio-nav" aria-label="Studio sections"></nav></header>
        <div id="studio-root"></div>
      </section>
      <section id="plugin" class="studio" aria-label="Plugin" hidden></section>
      <section id="marketplace" class="studio" aria-label="Marketplace" hidden></section>
      <section id="queue" class="studio" aria-label="Queue" hidden></section>
      <section id="bots" class="studio bots" aria-label="Bots" hidden>
        <header class="bots-head"><h1>Bots</h1><span class="bots-count"></span><label class="bots-search"><svg aria-hidden="true"><use href="#search-icon"/></svg><input id="bots-search" type="search" placeholder="Find a bot" aria-label="Find a bot" autocomplete="off" spellcheck="false"></label><button type="button" id="bots-new" class="bots-new"><svg aria-hidden="true"><use href="#plus-icon"/></svg>New bot</button></header>
        <div class="bots-filter" role="group" aria-label="Show bots a role can start"></div>
        <div class="bots-sections"></div>
      </section>
      <section id="bot-config" class="bot-config" aria-label="Bot settings" data-pane="settings" hidden>
        <header class="cfg-head">
          <button type="button" id="cfg-back" class="cfg-back" aria-label="Back to Bots" title="Back to Bots"><svg aria-hidden="true"><use href="#chevron-icon"/></svg></button>
          <span id="cfg-face" class="cfg-face"></span>
          <div class="cfg-titles">
            <span class="cfg-title-row"><h1 id="cfg-title"></h1><span id="cfg-chips" class="cfg-chips"></span></span>
            <span id="cfg-used" class="cfg-used"></span>
            <span id="cfg-phone-sub" class="cfg-phone-sub"></span>
          </div>
        </header>
        <div class="cfg-actions"><span id="cfg-unsaved" class="cfg-unsaved" hidden></span><button type="button" id="cfg-discard" class="cfg-discard">Discard</button><button type="button" id="cfg-save" class="cfg-save">Save</button></div>
        <div class="cfg-phone-tabs" role="tablist" aria-label="Bot settings"><button type="button" role="tab" data-pane="settings" aria-selected="true">Settings</button><button type="button" role="tab" data-pane="test" aria-selected="false">Test chat<i class="cfg-dot" hidden></i></button></div>
        <div class="cfg-body">
          <div class="cfg-left">
            <div id="cfg-banner" class="bot-new-banner cfg-banner" role="alert" hidden><span>Couldn’t save. Your changes are kept.</span><button type="button">Try again</button></div>
            <nav id="cfg-tabs" class="cfg-tabs" aria-label="Sections"></nav>
            <div id="cfg-scroll" class="cfg-scroll"><fieldset id="cfg-form" class="cfg-form"></fieldset></div>
          </div>
          <div class="cfg-test"><div id="test-chat" class="tc"></div></div>
        </div>
        <div id="cfg-toast" class="toast cfg-toast" role="status" hidden><span></span><button type="button">Undo</button></div>
      </section>
      <section id="tools-access" class="studio ta" aria-label="Tools and access" hidden><div class="ta-page"></div><div id="ta-toast" class="toast cfg-toast" role="status" hidden><span></span><button type="button">Undo</button></div><dialog id="ta-sheet" class="ta-sheet"></dialog></section>
      <section id="queue-review" class="studio q-review" aria-label="Pick a design" hidden></section>
    </div>

    <div class="composer-area content-width">
      <div class="popover bot-menu" id="bot-menu" hidden>
        <div class="bot-search" id="bot-search-field" hidden><svg aria-hidden="true"><use href="#search-icon"/></svg><input id="bot-search" type="text" placeholder="Find a bot" aria-label="Find a bot" autocomplete="off" spellcheck="false"><small id="bot-count"></small><button type="button" class="bot-clear" id="bot-clear" aria-label="Clear the search" hidden><svg aria-hidden="true"><use href="#close-icon"/></svg></button></div>
        <div class="bot-list" id="bot-list" aria-label="Bots"></div>
        <div class="divider"></div>
        <button type="button" class="bot-foot" id="bot-manage"><svg aria-hidden="true"><use href="#bot-icon"/></svg><span>Manage bots</span><small id="bot-all"></small></button>
        <button type="button" class="bot-foot" id="bot-terminal"><svg aria-hidden="true"><use href="#terminal-icon"/></svg><span>New terminal instead</span><small id="bot-terminal-ais"></small></button>
      </div>
      <div class="bot-card" id="bot-card" hidden></div>
      <form id="composer" class="composer nui-neuromorphic-inset">
        <div class="composer-banner" id="composer-banner" hidden><span id="composer-banner-text"></span><button type="button" class="text-button" id="composer-banner-cancel">Cancel</button></div>
        <div id="attach-tray" class="attach-tray" hidden></div>
        <button type="button" class="chip bot-chip" id="bot-chip" data-kind="pending"></button>
        <textarea id="message" rows="1" placeholder="Write a message here…" aria-label="Message" required></textarea>
        <span class="ctx-meter" id="ctx-meter" hidden title="Excludes stopped replies"><svg viewBox="0 0 20 20" aria-hidden="true"><circle class="track" cx="10" cy="10" r="7.5"></circle><circle class="fill" cx="10" cy="10" r="7.5"></circle></svg><span id="ctx-text"></span></span>
        <button type="button" id="attach-files" class="round touch-only" aria-label="Attach files" title="Attach files"><svg><use href="#clip-icon"/></svg></button><input type="file" multiple id="attach-input" hidden>
        <button type="submit" class="round send" aria-label="Send message" title="Send message"><svg><use href="#arrow-icon"/></svg></button>
      </form>
      <div class="chat-notice" id="chat-notice" role="status" hidden><span class="chat-notice-spirit" id="chat-notice-spirit"></span><span class="chat-notice-text"><strong>This bot is no longer available</strong><span>Its preset was removed or is no longer shared with your role. You can read this chat but not continue it.</span></span><button type="button" class="chat-notice-new" id="chat-notice-new"><svg><use href="#plus-icon"/></svg>New chat</button></div>
    </div>
    </div>

  <dialog id="agents" class="drawer" aria-labelledby="agents-title">
    <header class="ag-header"><h2 id="agents-title">Agents</h2><span id="agents-summary" class="ag-count"></span><form method="dialog"><button class="round ag-x" aria-label="Close agents" autofocus><svg><use href="#close-icon"/></svg></button></form></header>
    <div id="live-agents" hidden><p id="live-agents-status" class="muted" role="status"></p><div id="live-agents-list"></div></div>
    <div class="activity-empty"><p>No agents yet.</p><p class="muted">They’ll appear here when a session starts.</p></div>
    <section id="flow-agents" class="flow-agents" aria-labelledby="flow-agents-title" hidden><h3 id="flow-agents-title">Flows running</h3><div id="flow-agents-list"></div></section>
    <form id="agent-reply" class="agent-reply" hidden><label for="reply" id="agent-reply-label">Message</label><div class="reply-line"><textarea id="reply" rows="2" placeholder="Add a direction…" required></textarea><button class="round" type="submit" aria-label="Send to this agent"><svg><use href="#arrow-icon"/></svg></button></div></form>
  </dialog>

    </div>
    <section id="attention" class="nt-panel" aria-label="Waiting on you" hidden>
      <header class="nt-head"><h2>Waiting on you</h2><span class="nt-n" id="attention-n" hidden></span></header>
      <div class="nt-off" id="attention-off" hidden><span class="nt-ico"><svg><use href="#bell-icon"/></svg></span><div><strong id="attention-off-title">Mac alerts are off</strong><span id="attention-off-text">Get an alert with buttons when something needs you, even with this tab hidden.</span></div><button class="pill" type="button" id="attention-on">Turn on</button></div>
      <div class="nt-list" id="attention-list" hidden></div>
      <div class="nt-empty" id="attention-empty"><span class="nt-ico"><svg><use href="#check-icon"/></svg></span><strong>Nothing is waiting on you</strong><span>When a chat needs an answer, it shows up here and as a Mac alert.</span></div>
      <footer class="nt-foot" id="attention-foot" hidden><span>Mac alerts on · quiet while you're here</span><button class="text-button" type="button" id="attention-mute">Turn off</button></footer>
    </section>
  </main>
  </div>

  <dialog id="settings" class="access-dialog" aria-labelledby="settings-title"><header class="dialog-heading"><h2 id="settings-title">Settings</h2><form method="dialog"><button class="round" aria-label="Close settings" autofocus><svg><use href="#close-icon"/></svg></button></form></header><div class="field-stack"><label class="switch-label"><input id="theme-dark" type="checkbox" role="switch">Dark theme</label><label class="switch-label"><input id="motion" type="checkbox" role="switch">Background motion</label></div><p class="muted">${LOCAL_ONLY_NOTE}</p><div class="field-stack"><label>Address<input id="access-host" value="" readonly></label>
    <label>API token<span class="token-row"><input id="access-token" value="" readonly aria-describedby="access-token-note"><button type="button" class="text-button" id="access-reveal">Reveal</button><button type="button" class="confirm-morph" id="access-rotate" aria-label="Rotate API token" title="Scripts and the dispatch skill using the current token stop working until they read the new one."><span>Rotate</span><span>Make new token</span></button></span></label><p class="muted" id="access-token-note" role="status">For scripts and the dispatch skill. It grants nothing extra on this machine.</p></div>
    <form id="access-home-form" class="field-stack"><label>Chat home<span class="token-row"><input id="access-home" autocomplete="off" spellcheck="false" placeholder="/Users/you/projects" aria-describedby="access-home-note"><button type="submit" class="text-button">Save</button></span></label><p class="muted" id="access-home-note" role="status"></p></form>
    <div class="field-stack"><label class="switch-label"><input id="access-flow-approval" type="checkbox" role="switch">Ask me before a flow runs</label><p id="access-flow-note" class="muted">When off, flows start as soon as an AI picks them, and big changes apply on their own.</p></div></dialog>
  <dialog id="live-launch" class="access-dialog flat" aria-labelledby="live-launch-title">
    <header class="dialog-heading"><h2 id="live-launch-title">Open terminal</h2><form method="dialog"><button class="round" aria-label="Close terminal launcher"><svg><use href="#close-icon"/></svg></button></form></header>
    <p id="live-error" role="status"></p>
    <form id="live-create" class="field-stack" hidden>
      <label>Workflow<select id="live-workflow" disabled></select></label>
      <div id="live-engine-fields" class="launcher-fields"><label>Engine<select id="live-engine"></select></label><label>Model<input id="live-model" list="live-models" placeholder="Engine default" maxlength="100" autocomplete="off"><datalist id="live-models"></datalist></label></div>
      <label>Working directory<input id="live-cwd" list="live-cwd-recents" placeholder="/path/to/your/project" required autocomplete="off"><datalist id="live-cwd-recents"></datalist></label>
      <button id="live-submit" class="pill">Open terminal</button>
    </form>

  </dialog>

  <dialog id="plugin-launch" class="access-dialog flat" aria-labelledby="plugin-launch-title">
    <header class="dialog-heading"><div><h2 id="plugin-launch-title">Start chat</h2><p class="muted" id="plugin-launch-sub"></p></div><form method="dialog"><button class="round" aria-label="Close" type="submit"><svg><use href="#close-icon"/></svg></button></form></header>
    <p class="muted" id="plugin-launch-error" role="status"></p>
    <div class="mk-ctx" id="plugin-launch-ctx" hidden><span><svg><use href="#file-icon"/></svg></span><strong id="plugin-launch-ctx-name"></strong><small id="plugin-launch-ctx-size"></small></div>
    <form id="plugin-launch-form" class="field-stack">
      <div class="launcher-fields plugin-launch-fields"><label class="mk-field">AI<select id="plugin-launch-engine"></select></label><label class="mk-field">Model<input id="plugin-launch-model" list="plugin-launch-models" placeholder="Engine default" maxlength="100" autocomplete="off"><datalist id="plugin-launch-models"></datalist></label></div>
      <label class="mk-field">Working directory<input id="plugin-launch-cwd" list="plugin-launch-recents" placeholder="/path/to/your/project" required autocomplete="off"><datalist id="plugin-launch-recents"></datalist></label>
      <label class="mk-field">First message (optional)<input id="plugin-launch-message" placeholder="Read the task, then propose a plan"><small class="muted" id="plugin-launch-message-hint" hidden>Type a first message</small></label>
      <button id="plugin-launch-start" class="pill">Start chat</button>
    </form>
  </dialog>

  <template id="assistant-row">
    <div class="msg assistant"><span class="avatar"><img src="/logo-s.png" alt=""></span><div class="msg-body"><div class="msg-meta"><strong>Shikidan</strong><time>now</time></div></div></div>
  </template>
  <template id="team-card">
    <article class="team-card"><header><strong>Team for this task</strong><span class="muted"></span><button type="button" class="text-button" data-open-agents>Open in Agents <svg><use href="#open-icon"/></svg></button></header><ol></ol><div class="team-progress" hidden><span></span></div></article>
  </template>
${BOT_DIALOGS}
`

export function ShellPage(props: ShellProps): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Shikidan</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <script>${LEGACY_STORAGE_COPY}</script>
  <script>try{if(localStorage.getItem('skd.theme')==='dark')document.documentElement.dataset.theme='dark'}catch{}</script>
  <link rel="stylesheet" href="/vendor/xterm.css">
  <link rel="stylesheet" href="/quiet.css">
  <link rel="stylesheet" href="/plugins.css">
  <link rel="stylesheet" href="/js/studio.css">
  <script>window.SKD_WORKSPACE_DIR=${JSON.stringify(props.workspaceDir)}</script>
  <script src="/js/shell.js" type="module" defer></script>
  <script src="/js/shell-composer.js" type="module" defer></script>
  <script src="/js/chat.js" type="module" defer></script>
  <script src="/js/studio.js" type="module" defer></script>
  <script src="/js/terminals.js" type="module" defer></script>
  <script src="/js/shell-activity.js" type="module" defer></script>
  <script src="/js/flow-drawer.js" type="module" defer></script>
  <script src="/js/job-terminal.js" type="module" defer></script>
  <script src="/js/flow-agents.js" type="module" defer></script>
  <script src="/js/usage-card.js" type="module" defer></script>
  <script src="/js/backdrop.js" type="module" defer></script>
  <script src="/js/access.js" type="module" defer></script>
  <script src="/js/attention.js" type="module" defer></script>
  <script src="/js/plugins.js" type="module" defer></script>
  <script src="/js/queue.js" type="module" defer></script>
</head>
<body>${remoteAccessEnabled() ? BODY.replace(LOCAL_ONLY_NOTE, TAILSCALE_NOTE) : BODY}</body>
</html>`
}
