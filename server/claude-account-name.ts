const ACCOUNT_ENGINE = /^claude:([a-z0-9][a-z0-9-]{0,31})$/

export const accountEngine = (name: string): string => `claude:${name}`
export const engineAccount = (engine: string): string | null => ACCOUNT_ENGINE.exec(engine)?.[1] ?? null
export const baseEngine = (engine: string): string => engineAccount(engine) === null ? engine : 'claude'
