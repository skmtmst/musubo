// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  account: { selectedAccountId: 'a', selectedAccount: { id: 'a', name: '見本の店', displayName: '見本の店' }, loading: false, error: null },
  detail: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams('id=var-1') }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => state.account }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    commonVars: { ...actual.api.commonVars, detail: state.detail,
      schedules: async () => ({ success: true, data: [] }),
      deleteImpact: async () => ({ success: false, error: '未取得' }), impactPreview: async () => ({ success: false, error: '未取得' }) },
  } }
})
import NewCommonVar from './new'
import EditCommonVar from './edit'
import CommonVarInsertPreview from './insert-preview'

const bubble = () => document.querySelector('[data-line-preview-part="message"] [class*="bubbleText"]')!
const inserted = () => [...document.querySelectorAll('[data-line-preview-part="inserted"]')].map(node => node.textContent)
const blanks = () => [...document.querySelectorAll('[data-line-preview-part="insert-blank"]')].map(node => node.textContent)
const note = () => document.querySelector('[data-line-preview-note="reading"]')!.textContent
const input = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } })
const pickType = (label: string) => fireEvent.click(screen.getByRole('radio', { name: new RegExp(`^${label}`) }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('何も入れていない時は、入る場所を点線で示し、例は吹き出しの外に例として書く', () => {
  render(<NewCommonVar />)
  expect(blanks()).toEqual(['共通情報名', '中身'])
  expect(inserted()).toEqual([])
  expect(bubble().textContent).not.toMatch(/未設定|11:00/)
  expect(note()).toMatch(/^例：.*営業時間.*11:00〜22:00/)
})

it('入れた名前と中身がその場で出て、置き換わった所だけに印が付く', () => {
  render(<NewCommonVar />)
  input('cv-name', '定休日'); input('cv-value', '毎週水曜')
  expect(bubble().textContent).toBe('いつもありがとうございます。\n定休日は 毎週水曜 です。')
  expect(inserted()).toEqual(['毎週水曜'])
  expect(blanks()).toEqual([])
  expect(note()).toContain('「定休日」（標準）に置き換わった所')
})

it('中身だけ空なら中身の場所を残し、空で使った時のことを伝える', () => {
  render(<NewCommonVar />)
  input('cv-name', '定休日')
  expect(blanks()).toEqual(['中身'])
  expect(bubble().textContent).toContain('定休日は')
  expect(note()).toContain('空のまま使うと、ここには何も出ません')
})

it('長文は改行も長さも変えずに次の行へ出す', () => {
  render(<NewCommonVar />)
  pickType('長文'); input('cv-name', '駐車場')
  const text = `店の裏に3台あります。\n${'満車の時は近くをご利用ください。'.repeat(20)}`
  input('cv-value', text)
  expect(inserted()).toEqual([text])
  expect(bubble().textContent).toBe(`いつもありがとうございます。\n駐車場はこちらです。\n${text}`)
})

it('画像とURLは届くURLの文字を出し、写真が届くようには見せない', () => {
  render(<NewCommonVar />)
  pickType('画像'); input('cv-name', 'ロゴ')
  expect(note()).toContain('https://example.com/')
  input('cv-value', 'https://example.com/logo.png')
  expect(inserted()).toEqual(['https://example.com/logo.png'])
  expect(bubble().querySelector('img')).toBeNull()
  expect(note()).toMatch(/画像ではなく、URLの文字/)
  pickType('URL')
  expect(inserted()).toEqual([])
  expect(blanks()).toEqual(['中身'])
})

it('編集でも直している途中の名前と中身を出し、送る時と同じ文字を見せる', async () => {
  state.detail.mockResolvedValue({ success: true, data: {
    id: 'var-1', lineAccountId: 'a', name: '駐車場', varKey: 'parking', type: 'boolean', value: 'true', memo: '', status: 'active', validFrom: null, validUntil: null, expiryBehavior: 'stop', fallbackValue: null,
    version: 1, usages: [], history: [], usageCount: 0, usagePage: { total: 0, shown: 0 },
  } })
  render(<EditCommonVar />)
  await waitFor(() => expect(inserted()).toEqual(['はい']))
  expect(note()).not.toContain('この文字のまま')
  input('cv-name', '専用駐車場')
  expect(bubble().textContent).toContain('専用駐車場は はい です。')
})

it('日時は日本語の日時で見せ、形の違う古い値はその文字のまま見せる', () => {
  const show = (value: string) => { cleanup(); render(<CommonVarInsertPreview accountName="見本の店" name="締切" type="datetime" typeLabel="日時" value={value} />); return inserted() }
  expect(show('2026-09-16T10:00')).toEqual(['2026年9月16日 10:00'])
  expect(show('来週')).toEqual(['来週'])
})

it('年月日も日本語の年月日で見せ、形の違う古い値はその文字のまま見せる', () => {
  const show = (value: string) => { cleanup(); render(<CommonVarInsertPreview accountName="見本の店" name="次の休業日" type="date" typeLabel="年月日" value={value} />); return inserted() }
  expect(show('2026-09-16')).toEqual(['2026年9月16日'])
  expect(note()).not.toContain('この文字のまま')
  expect(show('2026-02-30')).toEqual(['2026-02-30'])
})

it('空白だけの中身は、送る時と同じく空白のまま入ると伝える', () => {
  render(<NewCommonVar />)
  input('cv-name', '定休日'); input('cv-value', '  ')
  expect(blanks()).toEqual([])
  expect(inserted()).toEqual(['  '])
  expect(note()).toContain('空白だけ')
})

it('見本は入れた値の例で、実際に届く値とは違う場合があると伝える', () => {
  render(<NewCommonVar />)
  expect(document.querySelector('[data-line-preview-note="scope"]')!.textContent).toMatch(/Google.*使える期間.*予約済み/)
})
