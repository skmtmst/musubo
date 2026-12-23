import { describe, expect, it } from 'vitest'
import type { ChatDetailMessage } from '../../apps/web/src/lib/api/types/chats'
// @ts-expect-error 画面確認用のスクリプトは素のJS。型定義は持たない。
import { FRIEND_MESSAGES } from './fixtures.mjs'

/*
 * 見本の会話のメッセージが、画面の読む型（ChatDetailMessage）の必須の項目を全部持つことを見張る。
 * 型に項目が増えても見本が古いままだと、画面は壊れた行として描き、受信箱の見張りが別の理由で落ちる。
 *
 * 必須の項目の一覧は型から作る。型に必須の項目が増えた・減ったときは、下の REQUIRED が
 * 型検査（typecheck:scripts）で通らなくなるので、一覧を直し忘れない。
 */
type RequiredKey<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T]
const REQUIRED: Record<RequiredKey<ChatDetailMessage>, true> = {
  id: true, direction: true, messageType: true, content: true, isUnsent: true, source: true, originKind: true,
  sentByStaffId: true, sentByStaffName: true, scenarioName: true, quoted: true, createdAt: true,
}
const keys = Object.keys(REQUIRED)

describe('見本の会話のメッセージは今の型にそろっている', () => {
  for (const [friendId, rows] of Object.entries(FRIEND_MESSAGES as Record<string, Array<Record<string, unknown>>>)) {
    it(`${friendId} の吹き出しは必須の項目を全部持ち、isUnsent は true か false`, () => {
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(Object.keys(row), `${String(row.id)} に足りない項目`).toEqual(expect.arrayContaining(keys))
        expect(typeof row.isUnsent, `${String(row.id)} の isUnsent`).toBe('boolean')
      }
    })
  }
})
