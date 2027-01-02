// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { autoReplyStopOf } from '@/v8/auto-replies/edit/publish-stop'
import { friendAddStopOf } from '@/v8/friend-add/enable-stop'
import { reminderRefusedStop, reminderStopOf } from '@/v8/reminders/publish-stop'
import { webinarStopOf } from '@/v8/webinar-edit/publish-stop'
import { ApiError } from '@/lib/api'
import { refusedReasonOf } from './refused-reason'
import StopNotice, { useStop } from './stop-notice'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
afterEach(cleanup)

it('止めた理由と直すボタンを1つの帯で知らせる', () => {
  const onPress = vi.fn()
  render(<StopNotice action="公開" stop={{ message: '画像がありません。', fix: { label: '画像を選ぶ', onPress } }} />)
  expect(screen.getByRole('alert').textContent).toContain('まだ公開できません。画像がありません。')
  fireEvent.click(screen.getByRole('button', { name: '画像を選ぶ' }))
  expect(onPress).toHaveBeenCalledOnce()
})

function Probe({ place = 'confirm' }: { place?: string }) {
  const { shown, show } = useStop(place)
  return <><button onClick={() => show({ message: '通知が1つもありません。' })}>有効にする</button>{shown ? <StopNotice key={shown.id} action="有効に" stop={shown.stop} /> : null}</>
}

it('押すたびに帯を見える所まで動かし、手順を移ったら古い理由を残さない', () => {
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  const view = render(<Probe />)
  fireEvent.click(screen.getByRole('button', { name: '有効にする' }))
  fireEvent.click(screen.getByRole('button', { name: '有効にする' }))
  expect(scroll).toHaveBeenCalledTimes(2)
  view.rerender(<Probe place="priority" />)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('自動応答は、言葉の不足なら②へ、返す内容の不足なら③へ戻し、足りない物が無ければ止めない', () => {
  const goToStep = vi.fn()
  const press = (errors: string[]) => { const stop = autoReplyStopOf(errors, goToStep); if (stop?.fix && 'onPress' in stop.fix) stop.fix.onPress(); return stop?.message }
  expect(press(['返信する内容を入力してください', '応答する言葉を入力してください'])).toBe('反応する言葉がありません。')
  expect(press(['返信する内容を入力してください'])).toBe('返す内容がありません。')
  expect(goToStep.mock.calls.flat()).toEqual(['trigger', 'response'])
  expect(autoReplyStopOf([], goToStep)).toBeNull()
})

it('リマインダは手順の並びで先の物を、足りないことが分かる文で出し、テストがまだでも止めない', () => {
  const check = (key: string, message: string) => ({ key, label: key, status: 'failed', message }) as never
  expect(reminderStopOf('r1', [check('steps', '0件の通知があります')])).toEqual({ message: '通知が1つもありません。', fix: { label: '通知を作る', href: '/reminders/edit?id=r1' } })
  expect(reminderStopOf('r1', [check('messages', '送る内容が空の通知があります'), check('trigger_field', '基準日にするイベントを選んでください')])).toEqual({ message: '基準日にするイベントを選んでください。', fix: { label: '基準日を選ぶ', href: '/reminders/edit?id=r1&stage=basics' } })
  expect(reminderStopOf('r1', [check('test_send', '公開前にテスト送信を成功させてください')])).toBeNull()
})

it('初回案内は手順の並びで最初の1つを知らせ、二重送信の設定では止めず、条件の不足を「最初に送るもの」へ送らない', () => {
  const stop = (details: [string, string, string?][]) => friendAddStopOf(details.map(([key, detail, status = 'failed']) => ({ key, detail, status })), ({ label, step }) => ({ label, href: step }))
  expect(stop([['first_time', '対象の友だち追加URLが選ばれていません。流入条件で1つ以上選んでください。']])?.fix).toEqual({ label: '友だち追加URLを選ぶ', href: 'routes' })
  expect(stop([['first_time', 'このLINEアカウントで使えないタグ・シナリオ・友だち情報欄・フォーム・対応マークが友だち条件に含まれています。']])?.fix).toEqual({ label: '対象の条件を見直す', href: 'routes' })
  expect(stop([['actions', 'このLINEアカウントで使えないタグが含まれています。'], ['first_time', 'このLINEアカウントで使えないシナリオです。']])?.fix).toEqual({ label: '最初に送るものを見直す', href: 'message' })
  expect(stop([['first_time', '有効期間の終了時刻が過ぎています。']])).toEqual({ message: '有効期間の終了時刻が過ぎています。', fix: { label: '期間を見直す', href: 'routes' } })
  expect(stop([['duplicate_prevention', '同じ友だち追加通知は1回だけ処理します。', 'warning']])).toBeNull()
})

it('ウェビナーは手順の並びで先の物から知らせる', () => {
  const go = vi.fn()
  const stop = webinarStopOf([{ key: 'cta_range', label: '' }, { key: 'delivery_schedule', label: '' }], go)
  expect(stop?.message).toBe('配信枠が1件もありません。')
  if (stop?.fix && 'onPress' in stop.fix) stop.fix.onPress()
  expect(go).toHaveBeenCalledWith('video')
})

it('消えた参照先などでサーバーが断った理由は帯に出し、通信断・権限・競合は出さない', () => {
  expect(refusedReasonOf(new ApiError(422, '通知に使うテンプレートが見つかりません'))).toBe('通知に使うテンプレートが見つかりません')
  for (const other of [new ApiError(409, '競合しました'), new ApiError(403, '権限がありません'), new ApiError(500, '失敗しました'), new TypeError('Failed to fetch')]) expect(refusedReasonOf(other)).toBeNull()
})
it('リマインダは、断られた理由ごとに直す手順を開く', () => {
  const label = (reason: string) => reminderRefusedStop('r1', reason).fix?.label
  expect([label('通知に使うテンプレートが見つかりません'), label('対象タグが見つかりません'), label('基準日に使うイベントが見つかりません')]).toEqual(['通知の中身を見直す', '対象者を見直す', '基準日を選ぶ'])
})
