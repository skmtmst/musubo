import { expect, it } from 'vitest'
import { bookingSetupReadiness } from './setup-readiness'
import type { BookingMenu, BookingStaff, BookingSettings } from '@/lib/api'
const ready = (assigned_staff: BookingMenu['assigned_staff']) => ({ menus: [{ is_active: 1, assigned_staff }] as BookingMenu[], staff: [{ id: 's1', is_active: 1 }] as BookingStaff[], settings: { businessHoursConfigured: true } as BookingSettings, menusStatus: 'ready' as const, staffStatus: 'ready' as const, settingsStatus: 'ready' as const })
it('スタッフがいてもメニューへの割り当てがなければ手順2を済みにしない', () => {
 expect(bookingSetupReadiness(ready([]))).toEqual([true, false, true])
 expect(bookingSetupReadiness(ready([{ id: 's1', display_name: '担当' }]))).toEqual([true, true, true])
})
it('停止した担当者の割り当ては受付準備の完了に含めない', () => {
 const state = ready([{ id: 's1', display_name: '担当' }]); state.staff[0].is_active = 0
 expect(bookingSetupReadiness(state)[1]).toBe(false)
})
it('割り当てや設定を取得できなければ未確認のままにする', () => {
 expect(bookingSetupReadiness(ready(undefined))[1]).toBeNull()
 expect(bookingSetupReadiness({ ...ready([]), settings: null })[2]).toBeNull()
 expect(bookingSetupReadiness({ ...ready([]), staffStatus: 'error' })[1]).toBeNull()
})
