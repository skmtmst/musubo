// @vitest-environment happy-dom
/*
 * ：共通情報を作る。登録で落ちた欄は、下の帯ではなくその欄が赤くなり
 * 真下に理由が出て、1つ目の欄へ移る。名前・差し込み名・期間を一度に出す。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const create = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      commonVars: { ...actual.api.commonVars, create },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    },
  }
})
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', loading: false }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

import NewCommonVarV8 from './new'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => { document.documentElement.setAttribute('data-theme', 'v8'); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); create.mockReset() })
afterEach(() => { act(() => root.unmount()); host.remove(); clearToastsForTest(); document.documentElement.removeAttribute('data-theme') })

it('名前と差し込み名が空でも保存を押せて赤枠と不足理由を示し、直せば保存できる', async () => {
  create.mockResolvedValue({ success: true, data: { id: 'sample' } })
  await act(async () => { root.render(<NewCommonVarV8 />) })
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve() })
  const value = document.getElementById('cv-value') as HTMLInputElement
  expect(value.closest('[data-template-region="content"]')?.closest('[data-page-template="create"]')).toBeTruthy()
  fireEvent.change(value, { target: { value: '営業時間 10〜19時' } })
  const submit = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '保存して公開') as HTMLButtonElement
  await act(async () => { submit.click() })
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
  expect(create).not.toHaveBeenCalled()
  expect(host.textContent).toContain('保存できません。')
  const name = document.getElementById('cv-name') as HTMLInputElement
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(document.getElementById('cv-key')?.getAttribute('aria-invalid')).toBe('true')
  expect(host.textContent).toContain('共通情報名を入力してください')
  expect(host.textContent).toContain('差し込み名を入力してください')
  expect(host.querySelector('[class*="formError"]')).toBeNull()
  expect(document.activeElement).toBe(name)
  await act(async () => { fireEvent.change(name, { target: { value: '営業時間' } }); fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'shop_hours' } }) })
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.getElementById('cv-key')?.getAttribute('aria-invalid')).not.toBe('true')
  expect(host.textContent).not.toContain('保存できません。')
  await act(async () => { submit.click() })
  expect(create).toHaveBeenCalledOnce()
})


it('共通情報を作成できたら完了を知らせる', async () => {
  create.mockResolvedValueOnce({ success: true, data: { id: 'sample' } })
  await act(async () => { root.render(<><NewCommonVarV8 /><ToastHost /></>) })
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve() })
  fireEvent.change(document.getElementById('cv-name')!, { target: { value: '営業時間' } })
  fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'shop_hours' } })
  fireEvent.change(document.getElementById('cv-value')!, { target: { value: '10時から19時' } })
  const submit = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '保存して公開') as HTMLButtonElement
  await act(async () => { submit.click() })
  expect(create).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain('共通情報を作成しました。')
})

it('共通情報の保存が失敗したら完了を知らせない', async () => {
  create.mockResolvedValueOnce({ success: false, error: '保存できませんでした' })
  await act(async () => { root.render(<><NewCommonVarV8 /><ToastHost /></>) })
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve() })
  fireEvent.change(document.getElementById('cv-name')!, { target: { value: '営業時間' } })
  fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'shop_hours' } })
  fireEvent.change(document.getElementById('cv-value')!, { target: { value: '10時から19時' } })
  const submit = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '保存して公開') as HTMLButtonElement
  await act(async () => { submit.click() })
  expect(create).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain('保存できませんでした')
  expect(document.body.textContent).not.toContain('共通情報を作成しました。')
})

it.each(['下書きを保存', '保存して公開'])('秘密値の警告を続行しても元の保存方法を保つ: %s', async label => {
  create.mockResolvedValue({ success: true, data: { id: 'sample' } })
  await act(async () => { root.render(<NewCommonVarV8 />) })
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
  fireEvent.change(document.getElementById('cv-name')!, { target: { value: '営業時間' } })
  fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'shop_hours' } })
  fireEvent.change(document.getElementById('cv-value')!, { target: { value: '10時から19時' } })
  fireEvent.change(document.getElementById('cv-memo')!, { target: { value: 'password=example-only' } })
  await act(async () => { (Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === label) as HTMLButtonElement).click() })
  expect(create).not.toHaveBeenCalled()
  await act(async () => { (Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '内容を確認して作る') as HTMLButtonElement).click() })
  expect(create.mock.calls[0][0].status).toBe(label === '下書きを保存' ? 'draft' : 'active')
})

it('はい・いいえで選び、保存には既存の真偽値を送る', async () => {
  await act(async () => { root.render(<NewCommonVarV8 />) })
  const boolean = document.querySelector('input[name="common-var-type"][value="boolean"]') as HTMLInputElement
  await act(async () => { fireEvent.click(boolean) })
  const select = document.getElementById('cv-value')!
  await act(async () => { fireEvent.click(select) })
  const options = Array.from(document.querySelectorAll('[role=option]'))
  expect(options.map(option => option.textContent)).toContain('はい')
  expect(options.map(option => option.textContent)).toContain('いいえ')
  await act(async () => { fireEvent.click(options.find(option => option.textContent === 'いいえ')!.querySelector('button')!) })
  await act(async () => { fireEvent.change(document.getElementById('cv-name')!, { target: { value: '見本の確認' } }) })
  await act(async () => { fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'sample_flag' } }) })
  create.mockResolvedValue({ success: true, data: { id: 'sample' } })
  const save = Array.from(document.querySelectorAll('button')).find(button => button.textContent?.trim() === '保存して公開')!
  await act(async () => { save.click() })
  expect(create.mock.calls, document.body.textContent ?? '').toHaveLength(1)
  expect(create.mock.calls[0][0]).toMatchObject({ type: 'boolean', value: 'false' })
})

it('中身が任意の標準型は、空欄でも下書きを保存できる', async () => {
  create.mockResolvedValue({ success: true, data: { id: 'sample' } })
  await act(async () => { root.render(<NewCommonVarV8 />) })
  await act(async () => { fireEvent.change(document.getElementById('cv-name')!, { target: { value: '任意の文字' } }); fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'optional_text' } }) })
  await act(async () => { (Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === '下書きを保存') as HTMLButtonElement).click() })
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ value: '', status: 'draft' }))
  expect(host.textContent).not.toContain('保存できません。')
})

// 理由と欄の検査がずれた故障を作る。missingInput.onPress は保存へ進んではいけない。
const missingReasonOverride = vi.hoisted(() => ({ value: null as string | null }))
vi.mock('@/lib/required-input-reason', async original => {
  const actual = await original<typeof import('@/lib/required-input-reason')>()
  return { ...actual, missingInputsReason: (...args: Parameters<typeof actual.missingInputsReason>) => missingReasonOverride.value ?? actual.missingInputsReason(...args) }
})
beforeEach(() => { missingReasonOverride.value = null })

it.each(['下書きを保存', '保存して公開'])('理由と検査がずれてもAPIを呼ばない（共通情報を作る：%s）', async label => {
  create.mockResolvedValue({ success: true, data: { id: 'sample' } })
  await act(async () => { root.render(<NewCommonVarV8 />) })
  await act(async () => { fireEvent.change(document.getElementById('cv-key')!, { target: { value: 'valid_key' } }); fireEvent.change(document.getElementById('cv-value')!, { target: { value: '保存できる中身' } }) })
  missingReasonOverride.value = '故障対照の不足理由です。'
  await act(async () => { fireEvent.change(document.getElementById('cv-name')!, { target: { value: '保存できる名前' } }) })
  await act(async () => { (Array.from(document.querySelectorAll('button')).find(b => b.textContent?.trim() === label) as HTMLButtonElement).click() })
  expect(create).not.toHaveBeenCalled()
  expect(host.textContent).toContain('保存できません。故障対照の不足理由です。')
})
