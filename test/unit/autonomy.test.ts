import { describe, expect, it } from 'vitest'
import { AUTONOMY_LEVELS, effectiveAutonomy, isAutonomyLevel } from '../../src/shared/autonomy'

const damaged = ['__proto__', 'constructor', 'toString', 'admin', 42, null]

describe('Autonomy value validation', () => {
  it.each(AUTONOMY_LEVELS)('accepts the known level %s', (value) => {
    expect(isAutonomyLevel(value)).toBe(true)
  })

  it.each([...damaged, undefined, '', {}, true])('rejects the damaged value %s', (value) => {
    expect(isAutonomyLevel(value)).toBe(false)
  })
})

describe('effectiveAutonomy with a damaged save', () => {
  it.each(damaged)('uses the least-privilege available level for %s', (value) => {
    expect(effectiveAutonomy('claude', value as never)).toBe('read')
    expect(effectiveAutonomy('codex', value as never)).toBe('read')
    expect(effectiveAutonomy('gemini', value as never)).toBe('full')
    expect(effectiveAutonomy('kimi', value as never)).toBeNull()
    expect(effectiveAutonomy('hermes', value as never)).toBeNull()
  })
})
