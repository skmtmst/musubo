// @vitest-environment happy-dom
/*
 * ウェビナーのフォルダの窓。保存・削除に失敗したら、理由と次にすることを窓に出し、入力した名前を残す。
 * 読めない理由のときは、サーバーが返した追跡番号を添える。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/webinars',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({ ...await importOriginal(), useStaffRole: () => 'owner' }))

import WebinarListV8 from './list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const A = { id: 'f-a', kind: 'webinar', accountId: 'account-a', name: 'セミナー', parentId: null, displayOrder: 0, count: 0, color: null, createdAt: '', updatedAt: '' }
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

let root: Root
let host: HTMLDivElement
let writeResponse: () => Promise<Response>

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  writeResponse = async () => json({ success: false, error: 'Internal Server Error', incidentId: 'inc-21' }, 500)
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if ((init?.method ?? 'GET') !== 'GET') return writeResponse()
    if (url.pathname.endsWith('/overview')) return json({ data: { state: 'partial', registrationMode: 'people', metrics: {} } })
    if (url.pathname.includes('/folders')) return json({ success: true, data: [A] })
    if (url.pathname.endsWith('/api/webinars')) return json({ data: { items: [], total: 0, limit: 20, sort: [] } })
    return json({ data: null })
  })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  window.history.replaceState(null, '', '/webinars')
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-theme')
})

async function settle() { for (let i = 0; i < 6; i++) await act(async () => {}) }
async function chooseMenu(item: RegExp) {
  await act(async () => { root.render(<WebinarListV8 />) })
  await settle()
  const folderButton = [...host.querySelectorAll('button')].find((button) => button.getAttribute('title') === 'セミナー') as HTMLButtonElement
  await act(async () => { folderButton.click() })
  await settle()
  const menuButton = [...document.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'フォルダ「セミナー」の操作') as HTMLButtonElement
  await act(async () => { menuButton.click() })
  await settle()
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => item.test(element.textContent ?? ''))!
  await act(async () => { entry.click() })
  await settle()
}
const dialogText = () => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].map((dialog) => dialog.textContent).join('\n')
function setName(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function rename(value: string) {
  await chooseMenu(/名前/)
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"], [role="dialog"] input:not([type])')!
  await act(async () => { setName(input, value) })
  const save = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((button) => button.textContent?.trim() === '保存する')!
  await act(async () => { save.click() })
  await settle()
  return input
}
async function remove() {
  await chooseMenu(/削除|消す/)
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((button) => /削除/.test(button.textContent ?? ''))!
  await act(async () => { confirm.click() })
  await settle()
}

it('名前の保存が読めない理由で失敗したら、追跡番号と次にすることを出し、入力は残す', async () => {
  const input = await rename('セミナー（春）')
  expect(dialogText()).toContain('フォルダを保存できませんでした（状態 500）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは、追跡番号 inc-21 を管理者に伝えてください。')
  expect(input.value).toBe('セミナー（春）')
})

it('名前の保存で通信が届かなかったら、接続を確かめるよう出す', async () => {
  writeResponse = async () => { throw new TypeError('Failed to fetch') }
  await rename('セミナー（夏）')
  expect(dialogText()).toContain('通信がつながりませんでした。接続を確かめて、もう一度保存してください。')
})

it('削除が読めない理由で失敗したら、追跡番号と次にすることを出す', async () => {
  await remove()
  expect(dialogText()).toContain('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-21 を管理者に伝えてください。')
})

it('削除でほかの人が先に変えていたら、その理由と次にすることを出す', async () => {
  writeResponse = async () => json({ success: false, code: 'VERSION_CONFLICT', error: 'フォルダが更新されました' }, 409)
  await remove()
  expect(dialogText()).toContain('ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、もう一度削除してください。')
})

it('名前の保存で同じ名前があれば、名前の欄を赤くしてその下に出す', async () => {
  writeResponse = async () => json({ success: false, code: 'FOLDER_NAME_CONFLICT', error: '同じ名前のフォルダがあります', fields: { name: '同じ名前のフォルダがあります' } }, 409)
  const input = await rename('セミナー（秋）')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(dialogText()).toContain('同じ名前のフォルダがあります。別の名前にしてください。')
})
