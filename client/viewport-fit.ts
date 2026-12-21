export type FitLayout = 'desktop' | 'page' | 'terminal'
export type VisibleArea = { height: number; offsetTop: number; scale?: number }
export type ViewportFit = { height: string | null; top: string | null; resetScroll: boolean }

export function viewportFit(layout: FitLayout, viewport: VisibleArea | null): ViewportFit {
  if (layout === 'desktop' || viewport === null) return { height: null, top: null, resetScroll: false }
  const height = `${Math.round(viewport.height)}px`
  if (layout === 'terminal') return { height, top: '0px', resetScroll: viewport.offsetTop > 0 }
  if ((viewport.scale ?? 1) > 1.01) return { height: null, top: null, resetScroll: false }
  return { height, top: `${Math.round(viewport.offsetTop)}px`, resetScroll: false }
}
