import { describe, expect, it } from 'vitest'
import {
  partialFailureLabel,
  partialFailureLabels,
  partialFailuresWithoutCard,
} from './partial-failure-labels'

describe('ダッシュボードの部分失敗キー変換とカード重複除外', () => {
  it('既知の失敗キーを日本語名に変換し、自前カードが表示中なら帯の一覧から除く', () => {
    expect(partialFailureLabels(['quota', 'inbox', 'quota'])).toBe('送信枠、受信')
    expect(partialFailuresWithoutCard(['quota', 'inbox', 'friends'], new Set(['send-quota']))).toEqual([
      'inbox',
      'friends',
    ])
  })

  it.each(['constructor', 'toString', '__proto__'])(
    '未登録の失敗キー %s を継承プロパティと誤認せず「その他」として残す',
    (code) => {
      expect(partialFailureLabel(code)).toBe('その他')
      expect(partialFailureLabels([code])).toBe('その他')
      expect(partialFailuresWithoutCard([code, 'quota'], new Set(['send-quota']))).toEqual([code])
    },
  )
})
