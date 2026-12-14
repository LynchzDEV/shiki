const closers = new Map<string, Set<() => void>>()

export function onPluginSocketsClosed(pluginId: string, close: () => void): () => void {
  const set = closers.get(pluginId) ?? new Set()
  set.add(close)
  closers.set(pluginId, set)
  return () => { set.delete(close) }
}

export function closePluginSockets(pluginId: string): void {
  const set = closers.get(pluginId)
  closers.delete(pluginId)
  for (const close of set ?? []) {
    try { close() } catch (error) { console.error('Closing a plugin socket failed', error) }
  }
}
