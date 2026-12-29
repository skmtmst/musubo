import { flushListUrlState, notifyListLocation } from '@/components/shared/list-url-state'

export function inheritedConsoleTypeParam(location: string): string {
  return new URLSearchParams(location.split('?')[1]?.split('#')[0] ?? '').get('type') ?? ''
}

export function consoleEntryHref(listPath: string, id: string, mode: 'detail' | 'edit'): string {
  return `${listPath}?item=${encodeURIComponent(id)}&mode=${mode}`
}

export function consoleCreateHref(listPath: string, location: string, folderFilter: string): string {
  const query = new URLSearchParams()
  const inherited = inheritedConsoleTypeParam(location)
  if (inherited) query.set('type', inherited)
  if (folderFilter !== 'all') query.set('folderFilter', folderFilter)
  query.set('mode', 'create')
  return `${listPath}?${query.toString()}`
}

export function consoleListHrefKeepingType(location: string, href: string): string {
  const inherited = inheritedConsoleTypeParam(location)
  if (!inherited) return href
  const url = new URL(href, 'http://localhost')
  url.searchParams.set('type', inherited)
  return `${url.pathname}${url.search}${url.hash}`
}

export function syncConsoleCreateHistory(nextUrl: string): void {
  const alreadyCreate = new URLSearchParams(window.location.search).get('mode') === 'create'
  window.history[alreadyCreate ? 'replaceState' : 'pushState'](window.history.state, '', nextUrl)
  notifyListLocation()
}

export function isSameConsoleEntryInUrl(id: string, nextMode: string, canEdit: boolean): boolean {
  const currentParams = new URLSearchParams(window.location.search)
  const currentMode = currentParams.get('mode') === 'edit' && canEdit ? 'edit' : 'detail'
  return currentParams.get('item') === id && currentMode === nextMode
}

export function syncConsoleEntryHistory(href: string, sameEntry: boolean): void {
  flushListUrlState()
  window.history[sameEntry ? 'replaceState' : 'pushState'](window.history.state, '', href)
  notifyListLocation()
}
