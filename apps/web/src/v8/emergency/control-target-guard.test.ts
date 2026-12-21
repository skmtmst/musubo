import { describe, expect, it } from 'vitest'
import { initialEmergencyTarget } from './control-target'

describe('initialEmergencyTarget defensive guards', () => {
  it('does not infer a target from valid or malformed account entries', () => {
    const accounts = [
      null as unknown as { id: string },
      { id: '' },
      { id: '   ' },
      { id: 'acc-valid' },
    ]
    expect(initialEmergencyTarget('admin', '', accounts)).toBe('')
    expect(initialEmergencyTarget('admin', '   ', accounts)).toBe('')
  })

  it('handles undefined role and non-array accounts safely without throwing', () => {
    expect(initialEmergencyTarget(undefined as unknown as null, 'acc-1', [{ id: 'acc-1' }])).toBe('')
    expect(initialEmergencyTarget('admin', 'acc-1', null as unknown as { id: string }[])).toBe('')
  })

  it('requires an explicit selection even for owners and a matching current account', () => {
    expect(initialEmergencyTarget('owner', 'acc-2', [{ id: 'acc-1' }, { id: 'acc-2' }])).toBe('')
    expect(initialEmergencyTarget('admin', 'acc-2', [{ id: 'acc-1' }, { id: 'acc-2' }])).toBe('')
  })
})
