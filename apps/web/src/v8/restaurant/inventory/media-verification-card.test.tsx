// @vitest-environment happy-dom
import React from 'react'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { it, expect, vi, afterEach } from 'vitest'
import MediaVerificationCard, { type MediaVerification, type VerificationRow } from './media-verification-card'

afterEach(cleanup)

const base: MediaVerification = { id: 'v', method: 'link', status: 'waiting', pin: null, url: null, receivedAt: '2026-12-11T08:00:00Z', expiresAt: null, startedAt: null, connectedAt: null }
const row = (channelId: string, name: string, item: Partial<MediaVerification>): VerificationRow => ({ channelId, name, verification: { ...base, id: `v-${channelId}`, ...item } })
const line = (name: string) => screen.getAllByRole('listitem').find((item) => within(item).queryByText(name))!

it('媒体ごとの確認のしかたと状態を1行ずつ出す', () => {
  const later = new Date(Date.now() + 11.5 * 3_600_000).toISOString()
  render(<MediaVerificationCard canEdit onStart={vi.fn()} rows={[
    row('g', 'ぐるなび', { method: 'pin', pin: '1234' }),
    row('h', 'ホットペッパーグルメ', { method: 'auto_link', url: 'https://www.cms.hotpepper.jp/x' }),
    row('r', 'Retty', { url: 'https://owner.retty.me/x', expiresAt: later }),
    row('t', '食べログ', { status: 'checking', url: 'https://owner.tabelog.com/x' }),
  ]} />)
  expect(screen.getByRole('heading', { name: /予約サイトの確認/ })).toBeTruthy()
  expect(screen.getByText('4 件')).toBeTruthy()
  expect(within(line('ぐるなび')).getByLabelText('ぐるなびの暗証番号 1234')).toBeTruthy()
  expect(within(line('ぐるなび')).getByText('確認待ち')).toBeTruthy()
  expect(within(line('ホットペッパーグルメ')).getByText('確認中')).toBeTruthy()
  expect(within(line('ホットペッパーグルメ')).getByText('musubo が自動で確認しています（ログイン不要）')).toBeTruthy()
  expect(within(line('ホットペッパーグルメ')).queryByRole('link')).toBeNull()
  expect(within(line('Retty')).getByRole('link', { name: /確認ページを開く/ }).getAttribute('target')).toBe('_blank')
  expect(within(line('Retty')).getByText('あと 12 時間')).toBeTruthy()
  expect(within(line('食べログ')).getByText('1通目の予約メールが届くと接続済みになります')).toBeTruthy()
})

it('確認ページを開くと確認中の印を付ける', () => {
  const onStart = vi.fn()
  render(<MediaVerificationCard canEdit onStart={onStart} rows={[row('r', 'Retty', { url: 'https://owner.retty.me/x' })]} />)
  fireEvent.click(screen.getByRole('link', { name: /確認ページを開く/ }))
  expect(onStart).toHaveBeenCalledWith('v-r')
})

it('自動で確認できなかったホットペッパーは確認ページを開けるようにする', () => {
  render(<MediaVerificationCard canEdit onStart={vi.fn()} rows={[row('h', 'ホットペッパーグルメ', { method: 'auto_link', status: 'auto_failed', url: 'https://www.cms.hotpepper.jp/x' })]} />)
  expect(screen.getByText('自動で確認できませんでした')).toBeTruthy()
  expect(screen.getByRole('link', { name: /確認ページを開く/ })).toBeTruthy()
})

it('期限切れは登録し直しを案内し、番号もリンクも出さない', () => {
  render(<MediaVerificationCard canEdit onStart={vi.fn()} rows={[row('t', '食べログ', { status: 'expired' })]} />)
  expect(screen.getByText('期限切れ')).toBeTruthy()
  expect(screen.getByText('食べログの管理画面で通知先を登録し直す')).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
})

it('すべて接続済みなら欄ごと出さない', () => {
  const { container } = render(<MediaVerificationCard canEdit onStart={vi.fn()} rows={[row('r', 'Retty', { status: 'connected', connectedAt: '2026-12-11T09:00:00Z' })]} />)
  expect(container.textContent).toBe('')
})
