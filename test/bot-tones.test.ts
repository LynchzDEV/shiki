import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const quiet = await Bun.file(join(import.meta.dir, '../public/quiet.css')).text()

describe('bot tones', () => {
  test.each([
    ['--tone-sakura', '#e48fad'],
    ['--tone-lilac', '#a58be2'],
    ['--tone-sky', '#91b0dc'],
    ['--tone-mint', '#9dcaa8'],
    ['--tone-peach', '#d4a091'],
    ['--tone-paper', '#aeb8ca'],
    ['--role-admin', 'color-mix(in srgb, var(--tone-lilac) 34%, var(--paper))'],
    ['--role-biz', 'color-mix(in srgb, var(--tone-sakura) 34%, var(--paper))'],
    ['--role-po', 'color-mix(in srgb, var(--tone-sky) 40%, var(--paper))'],
    ['--role-dev', 'color-mix(in srgb, var(--tone-mint) 42%, var(--paper))'],
  ])('%s is declared once on :root as %s', (name, value) => {
    expect(quiet.split(`  ${name}: ${value};`)).toHaveLength(2)
    expect(quiet.split(`${name}:`)).toHaveLength(2)
  })

  test('the tones sit on :root only, so light and dark share them', () => {
    const block = quiet.match(/\n:root \{\n  --tone-sakura[^}]*\}/)
    expect(block).not.toBeNull()
  })
})

describe('roster and chat split', () => {
  test('from 900px to 1199px an open sidebar and the main area take half each', () => {
    expect(quiet).toContain('@media (min-width: 900px) and (max-width: 1199px) { .sb-shell:not(.collapsed) { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }')
  })

  test('the desktop sidebar keeps 264px from 1200px', () => {
    expect(quiet).toContain('.sb-shell { display: grid; grid-template-columns: 264px minmax(0, 1fr);')
  })
})
