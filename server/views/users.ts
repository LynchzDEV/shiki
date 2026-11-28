export const USERS_SCREEN = `<section id="users" class="studio users" aria-label="Users" hidden>
        <header class="bots-head"><h1>Users</h1><span class="bots-count users-count"></span><label class="bots-search users-search"><svg aria-hidden="true"><use href="#search-icon"/></svg><input id="users-search" type="search" placeholder="Find a person" aria-label="Find a person" autocomplete="off" spellcheck="false"></label><button type="button" id="users-add" class="bots-new"><svg aria-hidden="true"><use href="#userplus-icon"/></svg>Add user</button></header>
        <div class="users-team"><span class="users-team-tile"><svg aria-hidden="true"><use href="#shield-icon"/></svg></span><span class="users-team-text"><strong id="users-team-title"></strong><span class="users-team-line"></span><span class="users-team-short"></span></span><button type="button" role="switch" id="users-team-switch" class="cfg-switch users-switch" aria-checked="false" aria-labelledby="users-team-title"><i></i></button></div>
        <div class="users-list"></div>
        <div id="users-toast" class="toast cfg-toast" role="status" hidden><span></span><button type="button">Undo</button></div>
      </section>`

export const USERS_DIALOG = `<dialog id="users-dialog" class="cfg-confirm users-dialog" aria-labelledby="users-dialog-head"></dialog>`
