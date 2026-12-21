import { mkdir } from 'node:fs/promises'
import { openPage } from './browser-env.mjs'
import { mockFetch } from './mock-local.mjs'
export const baseUrl = process.env.V8_GUARD_BASE || 'http://127.0.0.1:4310'
export async function openFriendsHq(browser, route, width, apiFetch = mockFetch) {
  return openPage(browser, { baseUrl, route, width, stable: true, requireSuccess: true, apiFetch: async (method,path) => {
    const response = await apiFetch(method,path)
    const url = new URL(path,baseUrl)
    if (url.pathname === '/api/users-grouped' && response.status === 200) {
      const body = JSON.parse(response.body)
      body.data.memberAccountId = url.searchParams.get('memberAccountId')
      response.body = JSON.stringify(body)
    }
    return response
  } })
}
export async function shot(page, task, width) {
  if (!process.env.FRIENDS_HQ_SHOTS) return
  await mkdir(process.env.FRIENDS_HQ_SHOTS, { recursive: true })
  await page.screenshot({ path: `${process.env.FRIENDS_HQ_SHOTS}/${task}-${width}.png`, fullPage: true })
}
