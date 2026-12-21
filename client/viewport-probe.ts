const PROBE_KEY = 'skd.probe'

export function probeWanted(search: string, stored: string | null): boolean {
  const flag = new URLSearchParams(search).get('probe')
  if (flag === '0') return false
  return flag === '1' || stored === '1'
}

const px = (value: number): string => `${Math.round(value)}`

function readings(): string[] {
  const viewport = window.visualViewport
  const root = getComputedStyle(document.documentElement)
  const box = (selector: string): string => {
    const rect = document.querySelector(selector)?.getBoundingClientRect()
    return rect ? `${px(rect.top)}..${px(rect.bottom)}` : '-'
  }
  return [
    `mode ${matchMedia('(display-mode: standalone)').matches ? 'home-screen' : 'browser'} · dpr ${devicePixelRatio}`,
    `window ${px(innerWidth)}x${px(innerHeight)} · scrollY ${px(scrollY)} · doc ${px(document.documentElement.scrollHeight)}`,
    viewport ? `visible ${px(viewport.width)}x${px(viewport.height)} · top ${px(viewport.offsetTop)} · scale ${viewport.scale.toFixed(2)}` : 'visible: none',
    `--vvh ${root.getPropertyValue('--vvh') || '-'} · --vvt ${root.getPropertyValue('--vvt') || '-'}`,
    `canvas ${box('.canvas')} · composer ${box('.composer')}`,
    `focus ${document.activeElement?.id || document.activeElement?.tagName.toLowerCase() || '-'}`,
  ]
}

export function initViewportProbe(): void {
  let stored: string | null = null
  try { stored = localStorage.getItem(PROBE_KEY) } catch {}
  const wanted = probeWanted(location.search, stored)
  try { if (wanted) localStorage.setItem(PROBE_KEY, '1'); else localStorage.removeItem(PROBE_KEY) } catch {}
  if (!wanted) return
  const panel = document.createElement('pre')
  panel.className = 'viewport-probe'
  panel.setAttribute('aria-hidden', 'true')
  document.body.append(panel)
  const paint = (): void => { panel.textContent = readings().join('\n') }
  for (const type of ['resize', 'scroll']) {
    window.visualViewport?.addEventListener(type, paint)
    window.addEventListener(type, paint)
  }
  document.addEventListener('focusin', paint)
  document.addEventListener('focusout', paint)
  document.addEventListener('input', paint)
  setInterval(paint, 1000)
  paint()
}
