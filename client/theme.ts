const THEME_KEY = 'skd.theme'

export const isDarkTheme = (): boolean => document.documentElement.dataset.theme === 'dark'

export function setDarkTheme(dark: boolean): void {
  if (dark) document.documentElement.dataset.theme = 'dark'
  else delete document.documentElement.dataset.theme
  try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light') } catch {}
  document.dispatchEvent(new CustomEvent('mc:theme'))
}
