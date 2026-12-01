import { join, resolve } from 'node:path'

import { configDir } from '../server/secrets'
import { gitIn, guardBoot, UPDATE_MARKER_FILE } from '../server/self-update'

const root = resolve(import.meta.dir, '..')
const result = await guardBoot({
  markerPath: join(configDir(), UPDATE_MARKER_FILE),
  git: gitIn(root),
  install: async () => {
    const proc = Bun.spawn([process.execPath, 'install', '--frozen-lockfile'], { cwd: root, stdout: 'inherit', stderr: 'inherit', stdin: 'ignore' })
    return { ok: (await proc.exited) === 0, out: '' }
  },
})
if (result === 'rolled-back') console.error('update-guard: the new version kept failing to start, so the previous version is back')
