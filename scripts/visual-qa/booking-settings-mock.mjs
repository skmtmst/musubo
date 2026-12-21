const noticeSettings = {
  version: 0, templates: {}, unavailable: [], names: {}, defaultPreviews: {},
}

export function bookingSettingsRead(pathname, settings, exceptions) {
  if (pathname === '/api/booking/admin/settings') return { success: true, data: settings }
  if (pathname === '/api/booking/admin/exceptions') return { success: true, data: exceptions }
  if (pathname === '/api/booking/admin/notice-templates') return { success: true, data: noticeSettings }
  if (pathname === '/api/booking/admin/notice-templates/candidates') return { success: true, data: { templates: [], folders: [] } }
  return null
}
