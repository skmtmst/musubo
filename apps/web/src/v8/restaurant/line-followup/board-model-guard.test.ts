import { describe, expect, it } from 'vitest'
import { boardRows, FOLLOWUP_ORDER, followupTimingError, followupTimingLabel } from './board-model'
import type { FollowupBoardSnapshot } from '@/lib/api/helpers/restaurant-followup-board'

describe('restaurant/line-followup/board-model のタイミング表記ガード', () => {
  it('時刻指定で正の日数を「前」と誤表記せず、非数や空時刻で壊れた文を出さない', () => {
    expect(followupTimingLabel('reservation_24h', { mode: 'time', offsetDays: 2, sendAtTime: '18:00' })).toBe('予約の2日後 18:00 に送る')
    expect(followupTimingLabel('reservation_24h', { mode: 'time', offsetDays: Number.NaN, sendAtTime: '18:00' })).toBe('送るタイミング未設定')
    expect(followupTimingLabel('reservation_24h', { mode: 'time', offsetDays: -1, sendAtTime: '   ' })).toBe('送るタイミング未設定')
  })

  it('経過分数が非数や負数のときに NaN やマイナス表記を出さない', () => {
    expect(followupTimingLabel('reservation_2h', { mode: 'countdown', offsetMinutes: Number.NaN })).toBe('送るタイミング未設定')
    expect(followupTimingLabel('post_visit', { mode: 'countdown', offsetMinutes: -30 })).toBe('退店からすぐに送る')
    expect(followupTimingLabel('post_visit', { mode: 'next_day', sendAtTime: '   ' })).toBe('退店の翌日に送る')
  })
})

describe('restaurant/line-followup/board-model の古い設定だけが残る店', () => {
  const snapshot = (engines: unknown[]) => ({
    page: {
      setup: { notUsing: false, decidedAt: null, version: 0 }, template: null, bindings: [], jobs: [], editor: 'common_scenario',
      rows: FOLLOWUP_ORDER.map(trigger => ({ store_id: 's', trigger, enabled: trigger === 'reservation_created' || trigger === 'review_request', version: 1, step_id: null, initial_key: trigger, default_offset_minutes: 0, initial_message: '本文' })),
    },
    board: {
      engines,
      legacyContents: FOLLOWUP_ORDER.map(trigger => ({ trigger, content: { timing: trigger === 'review_request' ? { mode: 'countdown', offsetMinutes: 181 } : { mode: 'countdown', offsetMinutes: 0 }, messageParts: [{ messageType: 'text', messageContent: '本文' }] } })),
    },
  }) as unknown as FollowupBoardSnapshot

  it('新しい送り方が無いオンの行は「まだ作っていない」として保存して作れるようにし、5分単位でない待ち時間は近い値へそろえる', () => {
    const rows = boardRows(snapshot([]))
    const created = rows.find(row => row.trigger === 'reservation_created')!
    const review = rows.find(row => row.trigger === 'review_request')!
    expect(created.needsCreate).toBe(true)
    expect(review.needsCreate).toBe(true)
    expect(review.timing).toEqual({ mode: 'countdown', offsetMinutes: 180 })
    expect(followupTimingError('review_request', review.timing)).toBeNull()
    expect(rows.find(row => row.trigger === 'post_visit')!.needsCreate).toBe(false)
  })

  it('新しい送り方がある行はそのまま（待ち時間も変えない）', () => {
    const engines = FOLLOWUP_ORDER.map(trigger => ({ trigger, engine: 'automation', targetId: `t-${trigger}`, targetVersion: 1, contentRevision: 'r1', enabled: true, effectiveSendingStatus: 'stopped', reason: null, detailPath: null, editorContent: { timing: { mode: 'countdown', offsetMinutes: 185 }, messageParts: [{ messageType: 'text', messageContent: '本文' }] } }))
    const rows = boardRows(snapshot(engines))
    expect(rows.every(row => !row.needsCreate)).toBe(true)
    expect(rows.find(row => row.trigger === 'review_request')!.timing).toEqual({ mode: 'countdown', offsetMinutes: 185 })
  })
})
