type Env = Record<string, string | undefined>

// ponytail: legacy MISSION_CONTROL_/MC_ env reads, drop once every install runs Shikidan
const LEGACY_PREFIXES = ['MISSION_CONTROL_', 'MC_']

export function envNames(name: string): string[] {
  return [`SKD_${name}`, ...LEGACY_PREFIXES.map(prefix => `${prefix}${name}`)]
}

export function readEnv(name: string, env: Env = process.env): string | undefined {
  for (const key of envNames(name)) {
    const value = env[key]
    if (value !== undefined && value !== '') return value
  }
  return undefined
}

// ponytail: legacy MC_/MISSION_CONTROL_ child env, drop once skills, hooks and plugins read SKD_ only
function legacyExportName(name: string): string {
  return name === 'CONFIG_DIR' ? `MISSION_CONTROL_${name}` : `MC_${name}`
}

export function exportEnv(vars: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(vars).flatMap(([name, value]) => [[`SKD_${name}`, value], [legacyExportName(name), value]]))
}

// A service manager (launchd, systemd) starts the server with no locale, and tools such as
// pbcopy then read UTF-8 as Mac Roman or Latin-1. C.UTF-8 is missing on older macOS.
export function ensureUtf8Locale(env: Env = process.env, platform: string = process.platform): void {
  if ([env.LC_ALL, env.LC_CTYPE, env.LANG].some(value => value !== undefined && value !== '')) return
  env.LANG = platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
}
