# Chat question cards

Bots ask questions as cards with a button per choice and a text box last (only a text box when there are no choices). Out of scope: multi-select, several questions in one card.

## Data shape

A bot writes a fenced code block whose info string is exactly `ask`, with JSON:

```ask
{"question": "Ship today?", "choices": ["Yes", "No"]}
```

- `question`: 1 to 500 characters after trimming.
- `choices`: optional. It holds 0 to 6 items of 1 to 200 characters each. Empty and duplicate choices are dropped.
- Anything else stays a normal code card. That includes bad JSON, broken limits, `ask extra`, `ASK`, indented code and fences inside lists or quotes.
- One rule decides what counts as an ask block, in `client/ask-block.ts`, and the browser and `shiki job ask` share it. An ask block is a top-level `code` token from `marked.lexer` whose `lang` is exactly `ask`. The browser never judges a block by the rendered `<pre>` class.
- Only the last valid ask block of a reply can be answered. Earlier ones in the same reply show answered-style and closed.
- The chat swaps each block for a per-render random placeholder paragraph made by `marked.lexer`, then for the card after sanitizing. Bot text cannot forge a card, and raw HTML shaped like one stays inert.
- The bot rule sits in `CHAT_STYLE_RULES`, so the built-in, custom, group and asked bots all get it.

## When a card is open (askOpen)

A card's controls are a live flag (`setOpen`) toggled in place. They are never baked into the cached reply node. A card is open only when all of these hold:

- its turn is the last turn on the branch on screen, and that turn has finished;
- the thread isn't running;
- nothing is queued;
- no typed message is pending;
- the composer isn't editing or branching;
- the viewer can write here: not read-only, the bot isn't gone, and the person is in the group;
- the card is not locked by an answer from this browser.

The chat keeps a registry of card handles by turn id and syncs every handle after:

- each paint, each head paint, `setRunning` and `paintQueue`;
- each composer banner change;
- each pending row added or removed;
- each card send.

Refresh now sets running and the queue before it paints turns, so the first paint already sees them.

The lock (`answeredCards`, keyed by turn id) is set when the card is clicked, before the POST. It is cleared in three cases:

- the send fails;
- this browser's own queue cancel gets a 2xx (a 404 means the item was already sent, so the lock stays);
- a refresh shows a later turn after the question on the current branch.

`branchPoints` is not used, because it marks the first turn on a branch, which can be a leaf. The lock outlives chat and branch switches and is lost only on a page reload.

Accepted limits:

- If another group member cancels this browser's queued answer, this browser's card stays locked until reload.
- A reload exactly between the queue handing the answer to a reply and that reply's turn appearing can briefly show the card open, the same as a typed message.
- `shiki job ask` uses the same rule minus composer state, so during that gap it can report the question as open.

## Picked answer

A finished reply with an ask block shows as answered when the next turn on the branch was sent by a person: it has a prompt, isn't promptless, isn't an agent report and isn't in a bot-asked chat. In a group, any member's next turn counts.

- If the answer equals a choice, that button is highlighted with a check mark.
- Otherwise the card shows "Answered: <text>".

The reply cache signature includes the parsed question and the picked answer, but only for replies that hold an ask block. A new turn therefore does not rebuild other replies, which matters for live HTML previews. `patchReply` compares the full text, not its length.

## Placement

A card answer posts like a typed reply with `parentTurnId` set to the question's turn and never sends the composer's `from`.

- In one-bot chats the server places the answer right after the question.
- Group replies are always queued, and the queue places them at the newest leaf like every typed group message. A card is open only while its turn is the newest leaf. So the answer follows the question unless another member's message lands first, in which case it follows that message, the same as a typed answer would.

The CLI posts the same body.

## Naming

The card's CSS classes are `.question-card`, `.question-choice`, `.question-other`, `.question-error` and so on, not `.ask-card` as first planned, because `.ask-card` already styles the card for a bot asking another bot (`client/bot-asks.ts`). The module is `client/ask-card.ts` with `questionCard()`, so it doesn't clash with that card's `askCard` either.
