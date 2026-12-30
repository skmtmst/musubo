/** 画面の入口とPC・電話の検査登録を照合する。 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export const pathname = route => new URL(route, 'http://guard.local').pathname
export function pageRoutes(root, parts = []) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    if (entry.isDirectory()) return pageRoutes(join(root, entry.name), [...parts, entry.name])
    return entry.name === 'page.tsx' ? ['/' + parts.filter(part => !part.startsWith('(')).join('/')] : []
  })
}
export function coverage(pages, inventory, mobile, groups) {
  const registered = [...inventory, ...mobile].map(pathname)
  const duplicate = values => [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]
  const flat = groups.flat()
  return {
    missing: pages.filter(route => !registered.includes(route)),
    stale: [...new Set(registered.filter(route => route !== '/no-such-page' && !pages.includes(route)))],
    duplicates: duplicate(inventory),
    wrongViewport: [...inventory.filter(route => /^\/m(?:\/|$)/.test(pathname(route))), ...mobile.filter(route => !/^\/m(?:\/|$)/.test(pathname(route)))],
    duplicateMobile: duplicate(mobile),
    duplicatePages: duplicate(pages),
    missingShards: inventory.filter(route => !flat.includes(route)),
    staleShards: flat.filter(route => !inventory.includes(route)),
    duplicateShards: duplicate(flat),
  }
}
