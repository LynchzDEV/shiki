export type RowState = { open: boolean; scrollTop: number }

const wiredRows = new WeakSet<HTMLDetailsElement>()
const wiredSteps = new WeakSet<HTMLDetailsElement>()

function applyPendingScroll(row: HTMLDetailsElement): void {
  const saved = row.dataset.scroll
  const out = row.querySelector<HTMLElement>('.term-out')
  if (saved === undefined || out === null) return
  delete row.dataset.scroll
  requestAnimationFrame(() => { out.scrollTop = Number(saved) })
}

function wireRowToggle(row: HTMLDetailsElement): void {
  if (wiredRows.has(row)) return
  wiredRows.add(row)
  row.addEventListener('toggle', () => {
    if (!row.open) return
    const steps = row.closest<HTMLDetailsElement>('details.tool-fold')
    if (steps !== null && !steps.open) return
    applyPendingScroll(row)
  })
}

function wireStepsToggle(steps: HTMLDetailsElement): void {
  if (wiredSteps.has(steps)) return
  wiredSteps.add(steps)
  steps.addEventListener('toggle', () => {
    if (!steps.open) return
    for (const row of steps.querySelectorAll<HTMLDetailsElement>('.tool-row[data-scroll]')) {
      if (row.open) applyPendingScroll(row)
    }
  })
}

export function trackRowScroll(row: HTMLDetailsElement): void {
  const out = row.querySelector<HTMLElement>('.term-out')
  if (out !== null) out.addEventListener('scroll', () => { row.dataset.scroll = String(out.scrollTop) }, { passive: true })
  wireRowToggle(row)
}

export function rowScrollOf(row: HTMLDetailsElement): number {
  const steps = row.closest<HTMLDetailsElement>('details.tool-fold')
  const out = row.querySelector<HTMLElement>('.term-out')
  return row.open && (steps === null || steps.open) && out !== null ? out.scrollTop : Number(row.dataset.scroll ?? 0)
}

export function setRowScroll(row: HTMLDetailsElement, scrollTop: number): void {
  if (scrollTop === 0) return
  const steps = row.closest<HTMLDetailsElement>('details.tool-fold')
  if (row.open && (steps === null || steps.open)) {
    const out = row.querySelector<HTMLElement>('.term-out')
    if (out !== null) out.scrollTop = scrollTop
    return
  }
  row.dataset.scroll = String(scrollTop)
  if (steps !== null && !steps.open) wireStepsToggle(steps)
}

export function collectRowStates(reply: HTMLElement): Map<string, RowState> {
  const states = new Map<string, RowState>()
  for (const row of reply.querySelectorAll<HTMLDetailsElement>('.tool-row')) {
    states.set(row.dataset.key ?? '', { open: row.open, scrollTop: rowScrollOf(row) })
  }
  return states
}

export type ListState = { scrollTop: number; reader: boolean }

const wiredLists = new WeakSet<HTMLElement>()
const listAtEnd = (list: HTMLElement): boolean => list.scrollHeight - list.scrollTop - list.clientHeight < 2

export function trackListScroll(list: HTMLElement): void {
  if (wiredLists.has(list)) return
  wiredLists.add(list)
  list.addEventListener('scroll', () => { list.toggleAttribute('data-reader', !listAtEnd(list)) }, { passive: true })
  list.addEventListener('toggle', (event) => {
    const row = event.target
    if (!(row instanceof HTMLDetailsElement) || !row.open || row.parentElement !== list) return
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop
  }, true)
}

export function followList(list: HTMLElement): void {
  if (list.hasAttribute('data-reader') || list.querySelector(':scope > .tool-row[open]') !== null) return
  list.scrollTop = list.scrollHeight
}

export function listStateOf(reply: HTMLElement): ListState | null {
  const list = reply.querySelector<HTMLElement>('.tool-card')
  return list === null ? null : { scrollTop: list.scrollTop, reader: list.hasAttribute('data-reader') }
}

export function setListState(reply: HTMLElement, state: ListState | null): void {
  const list = reply.querySelector<HTMLElement>('.tool-card')
  if (list === null || state === null) return
  list.toggleAttribute('data-reader', state.reader)
  if (state.reader) list.scrollTop = state.scrollTop
  else followList(list)
}
