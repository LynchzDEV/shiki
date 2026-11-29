const CLICKUP_PLUGIN_ONLY = 'ClickUp is connected through its plugin. Remove the token in the plugin’s Settings.'

export const disconnectRefusal = (id: string): string | null => id === 'clickup' ? CLICKUP_PLUGIN_ONLY : null
