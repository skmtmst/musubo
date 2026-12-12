import { expect, it } from 'vitest'
import { openingHoursStatus } from './restaurant-hours-status'

const closedWeek = Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] }))
it('6状態を返さない旧APIでは、Googleの空の写しを全休と断定しない', () => {
  expect(openingHoursStatus({ hours: closedWeek, googleStatus: 'connected' })).toBe('unavailable')
  expect(openingHoursStatus({ hours: closedWeek, googleStatus: 'connected', hoursStatus: 'closed' })).toBe('closed')
  expect(openingHoursStatus({ hours: closedWeek, googleStatus: null })).toBe('closed')
})
it.each(['expired', 'no_permission', 'pending_location', 'disconnected'] as const)('旧APIでも%sの写しを営業中として使わない', googleStatus => {
  const hours = [{ weekday: 1, periods: [{ opensAt: '09:00', closesAt: '18:00' }] }]
  expect(openingHoursStatus({ hours, googleStatus })).toBe('unavailable')
})
