export type ChatPluginButton = { id: string; name: string; icon?: string }

export const record = (value: unknown): Record<string, unknown> | null => typeof value === 'object' && value !== null ? value as Record<string, unknown> : null

export function chatPluginButtons(apps: unknown, plugins: readonly unknown[]): ChatPluginButton[] {
  if (!Array.isArray(apps)) return []
  return plugins.flatMap((entry) => {
    const plugin = record(entry)
    if (plugin === null || typeof plugin.id !== 'string' || plugin.enabled !== true || typeof plugin.screen !== 'string') return []
    if (!apps.includes(`plugin:${plugin.id}`)) return []
    const name = typeof plugin.name === 'string' && plugin.name !== '' ? plugin.name : plugin.id
    return [{ id: plugin.id, name, ...(typeof plugin.icon === 'string' ? { icon: plugin.icon } : {}) }]
  })
}

export const livesInBotChat = (plugin: { id: string; queueSource?: unknown }, bots: readonly unknown[]): boolean =>
  plugin.queueSource !== true && bots.some(bot => { const apps = record(bot)?.apps; return Array.isArray(apps) && apps.includes(`plugin:${plugin.id}`) })
