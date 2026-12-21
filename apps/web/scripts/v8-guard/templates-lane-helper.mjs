import { connectGuardBrowser } from './browser-session.mjs'
import { openPage } from './browser-env.mjs'
import { stubApi } from './speed-budget.mjs'
import { mockFetch } from './mock-local.mjs'
import { mkdir } from 'node:fs/promises'

export async function templatePage(route, width, fixture = mockFetch) {
  const browser = await connectGuardBrowser()
  try {
    const adapter = { newPage: async options => {
      const page = await browser.newPage(options)
      await stubApi(page, fixture)
      return page
    } }
    const page = await openPage(adapter, { baseUrl: process.env.V8_GUARD_BASE || 'http://127.0.0.1:4071', route, width, stable: true, requireSuccess: true })
    page.setDefaultTimeout(12000)
    return { browser, page }
  } catch (error) { await browser.close(); throw error }
}
export async function capture(page, name, width) {
  const dir = process.env.TEMPLATES_SHOTS
  if (!dir) return
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true })
}
