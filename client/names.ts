export const initials = (name: string): string => name.trim().split(/\s+/).slice(0, 2).map(word => word[0]?.toUpperCase() ?? '').join('')
export const firstName = (name: string): string => name.trim().split(/\s+/)[0] ?? name
