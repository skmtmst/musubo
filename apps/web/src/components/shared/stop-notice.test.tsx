// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { autoReplyStopOf } from '@/v8/auto-replies/edit/publish-stop'
import { friendAddStopOf } from '@/v8/friend-add/enable-stop'
import { reminderStopOf } from '@/v8/reminders/publish-stop'
import { webinarStopOf } from '@/v8/webinar-edit/publish-stop'
import StopNotice, { useStop } from './stop-notice'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
afterEach(cleanup)
const noop = vi.fn()
const ok = { label: '', state: 'ok' as const, detail: '' }

it('止めた理由と直すボタンを1つの帯で知らせる', () => {
  const onPress = vi.fn()
  render(<StopNotice action="公開" stop={{ message: '画像がありません。', fix: { label: '画像を選ぶ', onPress } }} />)
  expect(screen.getByRole('alert').textContent).toContain('まだ公開できません。画像がありません。')
  fireEvent.click(screen.getByRole('button', { name: '画像を選ぶ' }))
  expect(onPress).toHaveBeenCalledOnce()
})

function Probe({ place = 'confirm', solved = '', keep = false }: { place?: string; solved?: string; keep?: boolean }) {
  const { shown, show } = useStop(place, solved)
  return <><button onClick={() => show({ message: 'まだ試していません。' }, keep)}>有効にする</button>{shown ? <StopNotice key={shown.id} action="有効に" stop={shown.stop} /> : null}</>
}

it('押すたびに帯を見える所まで動かし、直ったら古い理由を残さない', () => {
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  const view = render(<Probe />)
  fireEvent.click(screen.getByRole('button', { name: '有効にする' }))
  fireEvent.click(screen.getByRole('button', { name: '有効にする' }))
  expect(scroll).toHaveBeenCalledTimes(2)
  view.rerender(<Probe solved="tested" />)
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '有効にする' }))
  view.rerender(<Probe solved="tested" place="priority" />)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('サーバーに断られた理由は、確認を読み直しても手順を移るまで残す', () => {
  const view = render(<Probe keep />)
  fireEvent.click(screen.getByRole('button', { name: '有効にする' }))
  view.rerender(<Probe keep solved="reloaded" />)
  expect(screen.getByRole('alert')).toBeTruthy()
  view.rerender(<Probe keep solved="reloaded" place="priority" />)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('自動応答は、言葉の不足なら②へ、返す内容の不足なら③へ、重なりと試しは④へ戻す', () => {
  const goToStep = vi.fn()
  const press = (gates: Parameters<typeof autoReplyStopOf>[0]) => { const stop = autoReplyStopOf(gates, { goToStep }); if (stop.fix && 'onPress' in stop.fix) stop.fix.onPress(); return stop.message }
  const blocked = (detail: string) => ({ label: '', state: 'blocked' as const, detail })
  const unknown = { label: '', state: 'unknown' as const, detail: '' }
  expect(press([blocked('返信する内容を入力してください / 応答する言葉を入力してください'), ok, ok, ok])).toBe('応答する言葉を入力してください。')
  expect(press([blocked('返信する内容を入力してください'), ok, ok, ok])).toBe('返信する内容を入力してください。')
  expect(press([ok, ok, ok, blocked('2件が未確認です')])).toBe('重なる自動応答の2件が未確認です。')
  expect(press([ok, ok, unknown, ok])).toBe('まだ試していません。')
  expect(goToStep.mock.calls.flat()).toEqual(['trigger', 'response', 'priority', 'priority'])
  expect(press([unknown, unknown, unknown, unknown])).toContain('確かめられませんでした')
  expect(autoReplyStopOf([unknown], { loading: true, goToStep }).message).toContain('確かめています')
})

it('リマインダは手順の並びで先の物を、足りないことが分かる文で出し、テストが残った時はその場で送る', () => {
  const check = (key: string, message: string) => ({ key, label: key, status: 'failed', message }) as never
  const test = { label: 'テストを送る', onPress: noop }; const retry = { label: 'もう一度確かめる', onPress: noop }
  const stop = (checks: never[] | null, tested = false, loading = false) => reminderStopOf({ reminderId: 'r1', checks, loading, tested, test, retry })
  expect(stop([check('steps', '0件の通知があります')])).toEqual({ message: '通知が1つもありません。', fix: { label: '通知を作る', href: '/reminders/edit?id=r1' } })
  expect(stop([check('messages', '送る内容が空の通知があります'), check('trigger_field', '基準日にするイベントを選んでください')])).toEqual({ message: '基準日にするイベントを選んでください。', fix: { label: '基準日を選ぶ', href: '/reminders/edit?id=r1&stage=basics' } })
  expect(stop([check('test_send', '')]).fix).toBe(test)
  expect(stop(null).fix).toBe(retry)
  expect(stop([check('test_send', '')], true).fix).toBe(retry)
  expect(stop(null, false, true).message).toContain('確かめています')
})

it('初回案内は保存・設定・テストの順に最初の1つを知らせ、条件の不足を「最初に送るもの」へ送らない', () => {
  const save = { label: '下書きを保存する', onPress: noop }; const test = { label: 'テストする', onPress: noop }
  const stop = (details: [string, string][], { saved = true, testOk = false, panel = false } = {}) => friendAddStopOf({ saved, testOk, save, test, checks: details.map(([key, detail]) => ({ key, detail, status: 'failed' })), placeOf: ({ label, step, part }) => panel ? `「${part}」から直せます。` : { label, href: step } })
  expect(stop([], { saved: false }).fix).toBe(save)
  expect(stop([['first_time', '対象の友だち追加URLが選ばれていません。流入条件で1つ以上選んでください。']]).fix).toEqual({ label: '友だち追加URLを選ぶ', href: 'routes' })
  expect(stop([['first_time', 'このLINEアカウントで使えないタグ・シナリオ・友だち情報欄・フォーム・対応マークが友だち条件に含まれています。']]).fix).toEqual({ label: '対象の条件を見直す', href: 'routes' })
  expect(stop([['actions', 'このLINEアカウントで使えないタグが含まれています。'], ['first_time', 'このLINEアカウントで使えないシナリオです。']]).fix).toEqual({ label: '最初に送るものを見直す', href: 'message' })
  expect(stop([['first_time', '有効期間の終了時刻が過ぎています。']], { panel: true })).toEqual({ message: '有効期間の終了時刻が過ぎています。「when」から直せます。' })
  expect(stop([]).fix).toBe(test)
})

it('ウェビナーは手順の並びで先の物から知らせる', () => {
  const go = vi.fn()
  const stop = webinarStopOf([{ key: 'cta_range', label: '' }, { key: 'delivery_schedule', label: '' }], go)
  expect(stop?.message).toBe('配信枠が1件もありません。')
  if (stop?.fix && 'onPress' in stop.fix) stop.fix.onPress()
  expect(go).toHaveBeenCalledWith('video')
})
