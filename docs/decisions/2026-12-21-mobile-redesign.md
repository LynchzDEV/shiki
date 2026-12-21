# Mobile redesign for phones and the iPhone Duo

Owner decisions, 2026-12-21. Design: `docs/design/mobile-redesign/` (gallery `index.html`, rules `SPEC.md`).

- **Every page gets the redesign**, built on the Nov 4 "Variant C" phone layout (one slim top bar, a Sessions list that slides in, a ⋯ menu, bottom sheets, "needs a bigger screen" cards) and the Nov 26 iPhone Duo frames.
- **Open Duo held sideways (900–1100px, touch): option A.** A 320px Sessions list stays open and the page gets the rest (631px at 951), across the fold. Option B, 50/50 on the fold, was rejected. The owner's words on Nov 4: "i want more space for chat/terminal. it can be more than half".
- **Open Duo held upright (669px) uses the phone layout**, because the app's breakpoint is 900px and two columns would leave the chat 390px wide.
- **Smaller text on touch layouts**: chat body 14px, secondary 12.5px, meta 11.5px, titles 16px, top bar title 15px. The top bar is one row, at most 48px, and never wraps.
- **Every text box, textarea and select stays at least 16px on touch layouts**, because iOS zooms the whole page when a smaller field is focused (shipped in 794d1d08).
