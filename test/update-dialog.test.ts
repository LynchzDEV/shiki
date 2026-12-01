import { describe, expect, test } from 'bun:test'

import { lastUpdateLine, updateSummary } from '../client/update-dialog'

const base = { ref: 'origin/main', current: 'a'.repeat(40), target: 'b'.repeat(40), changes: [], reason: null, waitingFor: [], lastUpdate: null, openTerminals: 0 }

describe('update dialog wording', () => {
  test('says how to turn updating on, and counts what is new or still running', () => {
    expect(updateSummary({ ...base, phase: 'off' })).toContain('SKD_UPDATE_REF')
    expect(updateSummary({ ...base, phase: 'available', changes: [{ sha: 'b', title: 'x' }, { sha: 'c', title: 'y' }] })).toStartWith('2 new on origin/main.')
    expect(updateSummary({ ...base, phase: 'waiting', waitingFor: ['one'] })).toStartWith('Waiting for 1 running reply ')
    expect(updateSummary({ ...base, phase: 'waiting', waitingFor: ['one', 'two'] })).toStartWith('Waiting for 2 running replies ')
    expect(updateSummary({ ...base, phase: 'blocked', reason: 'This copy has changes' })).toBe('This copy has changes')
  })

  test('reports the last update or the rollback', () => {
    expect(lastUpdateLine(null)).toBe('')
    expect(lastUpdateLine({ from: 'a'.repeat(40), to: 'b'.repeat(40), result: 'updated' })).toBe('Updated aaaaaaaa → bbbbbbbb.')
    expect(lastUpdateLine({ from: 'a'.repeat(40), to: 'b'.repeat(40), result: 'rolled-back' })).toContain('aaaaaaaa is back')
  })
})
