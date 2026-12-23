// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { eventsApi, type EventListItem, type EventSlot } from '@/lib/api'
import { EventDrawerBody, eventDrawerActions, useEventDrawerSlots } from './event-drawer'
import { eventRowState } from './attention'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => '/events', useSearchParams: () => new URLSearchParams() }))
afterEach(cleanup)

const future = (days: number, hm = '18:00') => new Date(`${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}T${hm}:00+09:00`).toISOString()
function item(over: Partial<EventListItem> = {}): EventListItem {
  return {
    id: 'ev', name: '2026大忘年会', venue_name: 'THE SHED Bistro&Bar', venue_url: null, image_url: null, description: null, description_centered: 0,
    max_bookings_per_friend: null, requires_approval: 0, approval_deadline_hours: 24, cancel_deadline_hours_before: 24,
    reminder_day_before_enabled: 1, reminder_hours_before: 2, is_published: 1, lifecycle_status: 'published', sort_order: 0,
    created_at: '2026-12-01', updated_at: '2026-12-01', version: 1, next_slot_starts_at: future(7), latest_past_slot_starts_at: null,
    total_capacity: 20, total_active: 14, pending_count: 0, visible_tag_id: null, visible_tag_name: null, ...over,
  }
}
const slot = (startsAt: string, endsAt: string): EventSlot => ({ id: startsAt, event_id: 'ev', starts_at: startsAt, ends_at: endsAt, capacity: 20, is_active: 1, sort_order: 0 })
const facts = () => Object.fromEntries([...document.querySelectorAll('[data-detail-fact]')].map(row => [row.getAttribute('data-detail-fact'), row.querySelector('dd')!.textContent]))
const order = (state: ReturnType<typeof eventRowState>) => { const a = eventDrawerActions(state, { edit: <button>中身</button>, applicants: <button>申込者</button>, menuItems: [] }); return [a.secondary ? (a.secondary as React.ReactElement<{ children: string }>).props.children : null, a.primary ? (a.primary as React.ReactElement<{ children: string }>).props.children : null] }

describe('イベントの右の欄', () => {
  it('下書きは公開に要る物を済み／まだで出し、あと何つかを数え、ボタンは［続きを書く］だけ', () => {
    const draft = item({ lifecycle_status: 'draft', is_published: 0, total_capacity: null })
    render(<EventDrawerBody item={draft} slots={[]} />)
    const list = screen.getByRole('region', { name: '公開に要るもの' })
    expect(within(list).getByRole('heading').textContent).toBe('公開まで、あと1つ')
    expect(list.textContent).toContain('済み：イベント名')
    expect(list.textContent).toContain('済み：これからの日時')
    expect(list.textContent).toContain('まだ：定員')
    expect(screen.queryByRole('group', { name: '申込の状況' })).toBeNull()
    expect(order('draft')).toEqual([null, '中身'])
  })

  it('これからの日時が無い下書きは、日時をまだとして数える', () => {
    render(<EventDrawerBody item={item({ lifecycle_status: 'draft', is_published: 0, next_slot_starts_at: null })} slots={[]} />)
    const list = screen.getByRole('region', { name: '公開に要るもの' })
    expect(within(list).getByRole('heading').textContent).toBe('公開まで、あと1つ')
    expect(list.textContent).toContain('まだ：これからの日時')
  })

  it('下書きでも要る物がそろえば「公開できます」', () => {
    render(<EventDrawerBody item={item({ lifecycle_status: 'draft', is_published: 0 })} slots={[]} />)
    expect(screen.getByRole('heading', { name: '公開できます' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '公開に要るもの' }).textContent).toContain('済み：定員 20人')
  })

  it('公開中は申込 14 / 20人と進みの線。承認の要らないイベントでは承認待ちを出さない。ボタンは［中身を見る］と主［申込者を見る］', () => {
    render(<EventDrawerBody item={item()} slots={[]} />)
    const stats = screen.getByRole('group', { name: '申込の状況' })
    expect(stats.textContent).toContain('申込14/ 20人')
    expect(within(stats).getByRole('progressbar', { name: '申込の進み' })).toBeTruthy()
    expect(stats.textContent).not.toContain('承認待ち')
    expect(order('open')).toEqual(['中身', '申込者'])
  })

  it('承認ありは承認待ちの数と「確かめる」を出す（0件なら確かめるは出さない）', () => {
    render(<EventDrawerBody item={item({ requires_approval: 1, pending_count: 2 })} slots={[]} />)
    const stats = screen.getByRole('group', { name: '申込の状況' })
    expect(stats.textContent).toContain('承認待ち2件')
    expect(within(stats).getByRole('link', { name: '確かめる →' }).getAttribute('href')).toBe('/events/bookings?id=ev')
    cleanup()
    render(<EventDrawerBody item={item({ requires_approval: 1, pending_count: 0 })} slots={[]} />)
    expect(screen.queryByRole('link', { name: '確かめる →' })).toBeNull()
  })

  it.each([
    [{ total_active: 20 }, 'full', '満席です', ['中身', '申込者']],
    [{ lifecycle_status: 'paused' as const }, 'paused', '一時停止中です', ['申込者', '中身']],
    [{ lifecycle_status: 'ended' as const }, 'ended', '開催は終わりました', ['中身', '申込者']],
    [{ lifecycle_status: 'cancelled' as const }, 'cancelled', '中止にしました', ['中身', '申込者']],
  ])('%j は状態に合う要点とボタン', (over, state, note, buttons) => {
    const value = item(over)
    expect(eventRowState(value)).toBe(state)
    render(<EventDrawerBody item={value} slots={[]} />)
    expect(document.querySelector('[data-event-state-note]')?.textContent).toContain(note)
    expect(order(state as ReturnType<typeof eventRowState>)).toEqual(buttons)
  })

  it('開催の内容は日時（終わりの時刻とほか N 回）・場所・申込の条件・承認・取り消し・お知らせを1行ずつ。値が無い行は出さない', () => {
    const start = future(7), end = future(7, '21:00')
    render(<EventDrawerBody item={item({ next_slot_starts_at: start, visible_tag_id: 't', visible_tag_name: '常連', max_bookings_per_friend: 1 })} slots={[slot(start, end), slot(future(14), future(14, '21:00')), slot(future(21), future(21, '21:00'))]} />)
    const f = facts()
    expect(f.schedule).toMatch(/18:00〜21:00　ほか 2回$/)
    expect(f.venue).toBe('THE SHED Bistro&Bar')
    expect(f.condition).toBe('「常連」の友だちだけ・1人 1件まで')
    expect(f.approval).toBe('なし（申し込むとすぐ確定）')
    expect(f.cancel).toBe('開始の24時間前まで')
    expect(f.reminder).toBe('前日・2時間前')
    cleanup()
    render(<EventDrawerBody item={item({ venue_name: null, reminder_day_before_enabled: 0, reminder_hours_before: null, next_slot_starts_at: null })} slots={null} />)
    expect(Object.keys(facts())).toEqual(['condition', 'approval', 'cancel'])
    cleanup()
    render(<EventDrawerBody item={item({ requires_approval: 1, approval_deadline_hours: 48 })} slots={[]} />)
    expect(facts().approval).toBe('あり（申込から48時間以内に返事）')
    cleanup()
    /* 期限の値が届かない古い行でも「undefined」を出さない。 */
    render(<EventDrawerBody item={item({ requires_approval: 1, approval_deadline_hours: undefined as unknown as number })} slots={[]} />)
    expect(facts().approval).toBe('あり（承認すると確定）')
  })

  it('画像が無いときは低い枠に「画像がまだありません」、あれば画像', () => {
    render(<EventDrawerBody item={item()} slots={[]} />)
    expect(screen.getByText('画像がまだありません')).toBeTruthy()
    cleanup()
    render(<EventDrawerBody item={item({ image_url: 'https://example.com/a.jpg' })} slots={[]} />)
    expect(screen.getByRole('img', { name: '2026大忘年会の画像' })).toBeTruthy()
  })

  it('回の一覧が読めないときは数の箱のすぐ下で知らせ、［もう一度読み込む］で回だけを読み直す。読めたら知らせは消え、ほかの内容は残る', async () => {
    const start = future(7), end = future(7, '21:00')
    const spy = vi.spyOn(eventsApi, 'listOccurrenceSelector')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ items: [slot(start, end), slot(future(14), future(14, '21:00'))] } as never)
    function Harness() {
      const s = useEventDrawerSlots('acc', 'ev')
      return <EventDrawerBody item={item({ next_slot_starts_at: start })} slots={s.slots} slotsFailed={s.failed} slotsRetrying={s.retrying} onRetrySlots={s.retry} />
    }
    render(<Harness />)
    const notice = await screen.findByText(/回の一覧を読み込めませんでした/)
    const alert = notice.closest('[data-event-slots-failed]') as HTMLElement
    /* 知らせは数の箱のすぐ後ろ（開催の内容より前）にある。 */
    const stats = screen.getByRole('group', { name: '申込の状況' })
    expect(stats.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(alert.compareDocumentPosition(document.querySelector('[data-detail-facts]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(facts().schedule).not.toMatch(/〜/)
    expect(spy).toHaveBeenCalledTimes(1)
    fireEvent.click(within(alert).getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(screen.queryByText(/回の一覧を読み込めませんでした/)).toBeNull())
    expect(spy).toHaveBeenCalledTimes(2)
    expect(facts().schedule).toMatch(/18:00〜21:00　ほか 1回$/)
    expect(screen.getByRole('group', { name: '申込の状況' }).textContent).toContain('14')
    spy.mockRestore()
  })
  it('読めていない数は 0 や空にせず「—」で出す', () => {
    render(<EventDrawerBody item={item({ total_active: null as unknown as number })} slots={[]} />)
    const box = screen.getByRole('group', { name: '申込の状況' }).querySelector('[data-detail-stat]')!
    expect(box.textContent).toBe('申込—')
  })
  it('本文で名前を繰り返さない', () => {
    render(<EventDrawerBody item={item()} slots={[]} />)
    expect(document.body.textContent).not.toContain('2026大忘年会')
  })
})
