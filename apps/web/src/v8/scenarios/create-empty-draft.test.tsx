// @vitest-environment happy-dom
/** 実APIクライアント・下書きhook・画面・エラー報告をつなぎ、未保存を失敗として扱わないことを確かめる。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const navigation = vi.hoisted(() => ({ search: '' }))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(navigation.search),
}))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('./write-access', () => ({
  useScenarioWriteAccess: () => ({ allowed: true, known: true }),
  captureScenarioWriteAccess: () => () => true,
}))

import NewPage from '@/app/scenarios/new/page'
import ModePage from '@/app/scenarios/mode/page'
import ClientErrorReporter from '@/components/client-error-reporter'
import { API_URL } from '@/lib/api/transport/session'
import { scenarioReferenceData } from '@/components/scenarios/scenario-reference-data'
import { browserDraftKey } from '@/v8/autosave/public/use-browser-draft'
import { useScenarioDraft } from '@/v8/autosave/public/use-scenario-draft'
import { ScenarioDraftLoadNotice } from '@/v8/autosave/public/scenario-draft-load-notice'

const scenario = { id: 'sc-1', name: '保存済みの名前', lineAccountId: 'account-a', deliveryMode: 'absolute_time', folderId: null }
const content = { name: '復元する名前', folderId: '', mode: 'absolute_time' }
const DRAFT_VERSION = '11111111-1111-4111-8111-111111111111'
const SAVED_VERSION = '22222222-2222-4222-8222-222222222222'
const apiOrigin = new URL(String(API_URL)).origin
const row = (value: unknown, version = DRAFT_VERSION) => ({
  key: 'key', lineAccountId: 'account-a', content: { value }, version,
  updatedAt: '2026-12-06T00:00:00Z', updatedBy: 'staff-a', expiresAt: '2026-12-31T00:00:00Z',
})
let remote: ReturnType<typeof row> | null
let draftStatus: number
let conflictOnce: boolean
let writes: Array<{ expectedVersion: string | number; content: { value: unknown } }>
let reports: unknown[]
let reads: string[]
let fetchSpy: ReturnType<typeof vi.fn>
let errorSpy: ReturnType<typeof vi.spyOn>
let warnSpy: ReturnType<typeof vi.spyOn>
const runtimeError = vi.fn()
const unhandled = vi.fn()
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  navigation.search = ''
  scenarioReferenceData.invalidateScenario('sc-1')
  remote = null
  draftStatus = 200
  conflictOnce = false
  writes = []
  reports = []
  reads = []
  runtimeError.mockClear()
  unhandled.mockClear()
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  window.addEventListener('error', runtimeError)
  window.addEventListener('unhandledrejection', unhandled)
  document.documentElement.dataset.theme = 'v8'
  fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    if (url.pathname === '/api/client-errors') {
      reports.push(JSON.parse(String(init?.body)))
      return json({ success: true })
    }
    if (url.pathname === '/api/folders') return json({ success: true, data: [] })
    if (url.pathname === '/api/scenarios/sc-1') return json({ success: true, data: scenario })
    if (url.pathname.startsWith('/api/scenario-drafts/')) {
      if (method === 'GET') {
        reads.push(url.toString())
        if (draftStatus !== 200) return json({ success: false, error: 'failure' }, draftStatus)
        // 本物のAPIと同じく、任意取得の指定がない未保存はHTTP 404。
        if (!remote && url.searchParams.get('allowMissing') !== '1') return json({ success: false, error: 'not_found' }, 404)
        return json({ success: true, data: remote })
      }
      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body))
        writes.push(body)
        if (conflictOnce) {
          conflictOnce = false
          remote = null
          return json({ success: false, error: 'version_conflict' }, 409)
        }
        remote = row(body.content.value, SAVED_VERSION)
        return json({ success: true, data: remote }, body.expectedVersion === 0 ? 201 : 200)
      }
      if (method === 'DELETE') { remote = null; return json({ success: true }) }
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`)
  })
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
  cleanup()
  window.removeEventListener('error', runtimeError)
  window.removeEventListener('unhandledrejection', unhandled)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function expectQuiet() {
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/下書きを読み込めません|自動保存できません/)).toBeNull()
  expect(errorSpy).not.toHaveBeenCalled()
  expect(warnSpy).not.toHaveBeenCalled()
  expect(runtimeError).not.toHaveBeenCalled()
  expect(unhandled).not.toHaveBeenCalled()
  expect(reports).toEqual([])
  const external = fetchSpy.mock.calls.filter(([input]) => new URL(String(input)).origin !== apiOrigin)
  expect(external).toEqual([])
}

function expectScenarioFolderRead() {
  const folders = fetchSpy.mock.calls
    .filter(([input]) => new URL(String(input)).pathname === '/api/folders')
    .map(([input, init]) => ({
      method: init?.method ?? 'GET',
      params: [...new URL(String(input)).searchParams].sort(),
    }))
  expect(folders).toEqual([{ method: 'GET', params: [['account_id', 'account-a'], ['kind', 'scenario']] }])
}

const pages = [
  { name: '新規作成', Page: NewPage, search: '' },
  { name: '方式選択', Page: ModePage, search: 'id=sc-1' },
]

it.each(pages.flatMap(page => [false, true].map(identified => ({ ...page, identified }))))('$name・読取共有$identifiedで未保存の下書きは警告も報告も出さず、新しい入力を版0で保存する', async ({ Page, search, identified }) => {
  navigation.search = search
  if (identified) localStorage.setItem('lh_csrf', 'test-csrf-token')
  render(<><ClientErrorReporter /><Page /></>)
  await waitFor(() => expect(reads).toHaveLength(1))
  const input = screen.getByRole('textbox', { name: 'シナリオ名' })
  fireEvent.change(input, { target: { value: '新しい入力' } })
  await waitFor(() => expect(writes).toHaveLength(1), { timeout: 4000 })
  expect(writes[0]).toMatchObject({ expectedVersion: 0, content: { value: { name: '新しい入力' } } })
  expect(new URL(reads[0]!).searchParams.get('allowMissing')).toBe('1')
  expect(screen.queryByRole('button', { name: '前の入力を戻す' })).toBeNull()
  expectScenarioFolderRead()
  expectQuiet()
})

it.each(pages)('$nameでサーバーに下書きがなくても、ブラウザの書きかけを静かに復元できる', async ({ Page, search }) => {
  navigation.search = search
  localStorage.setItem(browserDraftKey(['scenario-create', 'account-a', search ? 'sc-1' : 'new']),
    JSON.stringify({ savedAt: Date.now() - 1000, value: content }))
  render(<><ClientErrorReporter /><Page /></>)
  fireEvent.click(await screen.findByRole('button', { name: '前の入力を戻す' }))
  expect((screen.getByRole('textbox', { name: 'シナリオ名' }) as HTMLInputElement).value).toBe('復元する名前')
  expect(writes[0]).toMatchObject({ expectedVersion: 0, content: { value: content } })
  expectScenarioFolderRead()
  expectQuiet()
})

it.each(pages)('$nameで保存済みの下書きは復元でき、未保存と混同しない', async ({ Page, search }) => {
  navigation.search = search
  remote = row(content)
  render(<><ClientErrorReporter /><Page /></>)
  fireEvent.click(await screen.findByRole('button', { name: '前の入力を戻す' }))
  expect((screen.getByRole('textbox', { name: 'シナリオ名' }) as HTMLInputElement).value).toBe('復元する名前')
  expect(writes).toEqual([])
  expectScenarioFolderRead()
  expectQuiet()
})

function DraftScreen() {
  const [value, setValue] = React.useState('')
  const draft = useScenarioDraft({ accountId: 'account-a', draftKey: 'key', value, baseline: '' })
  return <><input aria-label="下書き入力" value={value} onChange={e => setValue(e.target.value)} />
    <ScenarioDraftLoadNotice failed={draft.loadFailed} onRetry={draft.retryLoad} />
    {draft.pendingAgo && <button onClick={() => setValue(draft.restore() ?? '')}>前の入力を戻す</button>}
    {draft.label && <span>{draft.label}</span>}</>
}

it('保存競合の後に下書きが消えていても、警告や報告を出さず版0で作り直す', async () => {
  remote = row('以前の入力')
  render(<><ClientErrorReporter /><DraftScreen /></>)
  fireEvent.click(await screen.findByRole('button', { name: '前の入力を戻す' }))
  conflictOnce = true
  fireEvent.change(screen.getByRole('textbox', { name: '下書き入力' }), { target: { value: '自分の入力' } })
  await waitFor(() => expect(writes).toHaveLength(2), { timeout: 4000 })
  expect(writes.map(write => write.expectedVersion)).toEqual([DRAFT_VERSION, 0])
  expect(reads).toHaveLength(2)
  expectQuiet()
})

it.each([403, 500])('本当の取得失敗%sは案内を出し、自動保存を止める', async status => {
  draftStatus = status
  render(<><ClientErrorReporter /><DraftScreen /></>)
  expect(await screen.findByRole('alert')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: '下書き入力' }), { target: { value: '残す入力' } })
  await new Promise(resolve => setTimeout(resolve, 2200))
  expect(writes).toEqual([])
  expect(reports).toHaveLength(status === 500 ? 1 : 0)
})

it.each(['error', 'unhandledrejection'])('実際の未処理%sは監視が報告し、静かな判定が監視停止によるものではない', async source => {
  render(<ClientErrorReporter />)
  const message = `monitor-control-${source}`
  act(() => {
    const event = source === 'error'
      ? new ErrorEvent('error', { message, error: new Error(message) })
      : Object.assign(new Event('unhandledrejection'), { reason: new Error(message) })
    window.dispatchEvent(event)
  })
  await waitFor(() => expect(reports).toHaveLength(1))
  expect(reports[0]).toMatchObject({ message: `[${source === 'error' ? 'window.error' : source}] ${message}` })
})
