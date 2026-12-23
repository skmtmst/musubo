import { describe, expect, it } from 'vitest'
import type { FriendAddEventRoutingStatus } from '@line-crm/shared'
import {
  FIRST_STEP_CONDITION_NOT_MET_CODE,
  FIRST_STEP_SCHEDULED_LATER_CODE,
  routingAction,
  routingLabel,
  suppressedNote,
} from './status'

describe('友だち追加の実行状態', () => {
  it.each(['constructor', 'toString', '__proto__', 'future'])('未知の %s は不明として表示する', value => {
    const status = value as FriendAddEventRoutingStatus
    expect(routingLabel(status, null)).toEqual({ label: '不明', tone: 'neutral' })
    expect(routingAction(status, null)).toBe('状態を確認中')
    expect(routingAction(status, 'delivery_unknown')).toBe('送達不明・要確認（自動では送り直しません）')
  })
  it('既知の結果は従来の言葉で表示する', () => {
    expect(routingLabel('completed', null)).toEqual({ label: '成功', tone: 'success' })
    expect(routingAction('failed', null)).toBe('配信・処理に失敗')
  })
  it('1通目の条件外と遅延配信は失敗・再送待ちではなく理由が分かる言葉で表示する', () => {
    expect(routingLabel('suppressed', FIRST_STEP_CONDITION_NOT_MET_CODE)).toEqual({ label: '配信なし', tone: 'neutral' })
    expect(routingAction('suppressed', FIRST_STEP_CONDITION_NOT_MET_CODE)).toBe('条件に合わないため送りませんでした')
    expect(suppressedNote(FIRST_STEP_CONDITION_NOT_MET_CODE)).toBe('条件に合わないため送りませんでした')

    expect(routingLabel('suppressed', FIRST_STEP_SCHEDULED_LATER_CODE)).toEqual({ label: '配信予定', tone: 'neutral' })
    expect(routingAction('suppressed', FIRST_STEP_SCHEDULED_LATER_CODE)).toBe('設定時刻に定期配信から送ります')
    expect(suppressedNote(FIRST_STEP_SCHEDULED_LATER_CODE)).toBe('設定時刻に定期配信から送ります')

    expect(suppressedNote(null)).toBe('配信なし')
  })
})
