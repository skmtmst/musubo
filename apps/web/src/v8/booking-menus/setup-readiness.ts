import type { BookingMenu, BookingStaff, BookingSettings } from '@/lib/api'

type Status = 'loading' | 'ready' | 'error'
export function bookingSetupReadiness({ menus, staff, settings, menusStatus, staffStatus, settingsStatus }: {
  menus: BookingMenu[]; staff: BookingStaff[]; settings: BookingSettings | null
  menusStatus: Status; staffStatus: Status; settingsStatus: Status
}): [boolean | null, boolean | null, boolean | null] {
  const activeMenus = menus.filter(menu => menu.is_active === 1)
  const activeStaff = staff.filter(person => person.is_active === 1)
  const assigned = menusStatus !== 'ready' || staffStatus !== 'ready' ? null
    : activeMenus.some(menu => menu.assigned_staff?.some(person => activeStaff.some(active => active.id === person.id))) ? true
    : activeMenus.some(menu => !Array.isArray(menu.assigned_staff)) ? null : false
  return [menusStatus === 'ready' ? activeMenus.length > 0 : null, assigned,
    settingsStatus === 'ready' && settings ? settings.businessHoursConfigured === true : null]
}
