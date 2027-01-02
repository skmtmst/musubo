// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({ rules: vi.fn(), replies: vi.fn(), allowed: true, visibility: 'ready', enabled: true }))
vi.mock('@/lib/api', () => ({ api: { friendAddRules: { list: net.rules }, autoReplies: { list: net.replies } } }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => net.allowed }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ status: net.visibility, enabled: () => net.enabled }) }))
import TriggerOverlapNotice from './trigger-overlap-notice'
beforeEach(() => { net.allowed = true; net.visibility = 'ready'; net.enabled = true })
afterEach(() => { cleanup(); vi.resetAllMocks() })
it('友だち追加URLの決まりの件数とオートメーション件数を分けて示す', async () => {
 net.rules.mockResolvedValue({ success: true, data: { total: 4, summary: { active: 3 } } })
 render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={2} />)
 expect(await screen.findByText(/友だち追加URLの決まり：3件/)).toBeTruthy()
 expect(screen.getByText(/オートメーション：2件/)).toBeTruthy()
 expect(net.rules).toHaveBeenCalledWith('a', 'first_time', { status: 'published', limit: 1, suppressFeatureDisabledEvent: true })
 expect(screen.getByRole('link', { name: '友だち追加URLの決まりを確認する' }).getAttribute('href')).toBe('/inflow-links/common/rules')
})
it('メッセージ受信時は有効な自動応答だけを数え、失敗なら0件と見せず再試行できる', async () => {
 net.replies.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ success: true, data: [{ isActive: true }, { isActive: false }] })
 render(<TriggerOverlapNotice accountId="a" eventType="message_received" automationCount={0} />)
 fireEvent.click(await screen.findByRole('button', { name: 'もう一度読み込む' }))
 expect(await screen.findByText(/自動応答：1件/)).toBeTruthy()
 expect(net.replies).toHaveBeenCalledWith({ accountId: 'a', suppressFeatureDisabledEvent: true })
})
it('アカウント切替後に旧アカウントの件数を出さない', async () => {
 let finish!: (value: unknown) => void
 net.rules.mockReturnValueOnce(new Promise(resolve => { finish = resolve })).mockResolvedValue({ success: true, data: { total: 2, summary: { active: 1 } } })
 const view = render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 view.rerender(<TriggerOverlapNotice accountId="b" eventType="friend_add" automationCount={0} />)
 expect(await screen.findByText(/友だち追加URLの決まり：1件/)).toBeTruthy()
 await act(async () => { finish({ success: true, data: { total: 100, summary: { active: 99 } } }) })
 expect(screen.queryByText(/99件/)).toBeNull()
})


it('受け皿だけの店を有効な個別ルール1件と誤表示しない', async () => {
 net.rules.mockResolvedValue({ success: true, data: { total: 1, summary: { active: 0 } } })
 render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 expect(await screen.findByText(/友だち追加URLの決まり：0件/)).toBeTruthy()
 expect(screen.getByText(/共通の初回案内は件数に含めていません/)).toBeTruthy()
})
it('閲覧権限がなければAPIもリンクも出さない', () => {
 net.allowed = false
 render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 expect(net.rules).not.toHaveBeenCalled()
 expect(screen.queryByRole('link')).toBeNull()
 expect(screen.queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
 expect(screen.getByText(/閲覧権限がないため/)).toBeTruthy()
})
it('APIから403が返ったら開けないリンクと無効な再試行を出さない', async () => {
 net.replies.mockRejectedValue({ status: 403 })
 render(<TriggerOverlapNotice accountId="a" eventType="message_received" automationCount={0} />)
 expect(await screen.findByText(/閲覧権限がないため/)).toBeTruthy()
 expect(screen.queryByRole('link')).toBeNull()
 expect(screen.queryByRole('button')).toBeNull()
})
it('オートメーションの確認中と失敗を分け、失敗を読み直せる', async () => {
 net.replies.mockResolvedValue({ success: true, data: [] })
 const retry = vi.fn()
 const view = render(<TriggerOverlapNotice accountId="a" eventType="message_received" automationCount={null} automationStatus="loading" />)
 expect(await screen.findByText(/自動応答：0件/)).toBeTruthy()
 expect(screen.getByText(/オートメーション：確認中/)).toBeTruthy()
 view.rerender(<TriggerOverlapNotice accountId="a" eventType="message_received" automationCount={null} automationStatus="error" onRetryAutomations={retry} />)
 fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
 expect(retry).toHaveBeenCalledOnce()
})

it.each(['friend_add', 'message_received'])('別機能がオフなら件数APIとリンクを出さない：%s', (eventType) => {
 net.enabled = false
 render(<TriggerOverlapNotice accountId="a" eventType={eventType} automationCount={0} />)
 expect(net.rules).not.toHaveBeenCalled()
 expect(net.replies).not.toHaveBeenCalled()
 expect(screen.queryByRole('link')).toBeNull()
 expect(screen.getByText(/機能オフ/)).toBeTruthy()
 expect(screen.queryByText(/初回案内/)).toBeNull()
})
it.each(['loading', 'error'])('機能の有効状態が未確認なら件数APIを呼ばない：%s', (status) => {
 net.visibility = status
 render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 expect(net.rules).not.toHaveBeenCalled()
 expect(screen.queryByRole('link')).toBeNull()
 if (status === 'error') expect(screen.queryByText(/配信：確認中/)).toBeNull()
 expect(screen.getByText(status === 'error' ? /有効状態を確認できません/ : /有効状態を確認しています/)).toBeTruthy()
})
it('通信失敗を権限不足として案内しない', async () => {
 net.rules.mockRejectedValue(new Error('offline'))
 render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 expect(await screen.findByText(/件数を読み込めない設定があります/)).toBeTruthy()
 expect(screen.queryByText(/閲覧できる担当者/)).toBeNull()
})
it('権限不足では開けない画面を案内せず、空のフッターも出さない', () => {
 net.allowed = false
 const view = render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 expect(screen.getByText(/共通の初回案内もあわせて担当者へ確認してください/)).toBeTruthy()
 expect(view.container.querySelector('[class*="footer"]')).toBeNull()
 expect(screen.queryByText(/友だち追加URLの決まりで内容を確認/)).toBeNull()
})

it('取得直前に機能がオフになっても権限不足と案内しない', async () => {
 net.rules.mockRejectedValue({ status: 403, code: 'FEATURE_DISABLED' })
 render(<TriggerOverlapNotice accountId="a" eventType="friend_add" automationCount={0} />)
 expect(await screen.findByText(/機能オフ/)).toBeTruthy()
 expect(screen.queryByRole('link')).toBeNull()
 expect(screen.queryByText(/閲覧権限/)).toBeNull()
})
