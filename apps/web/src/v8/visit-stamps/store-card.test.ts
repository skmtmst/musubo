import { describe, expect, it } from 'vitest'
import type { VisitStampCard } from '@line-crm/shared'
import { defaultSettings } from './display'
import { storeStampCard } from './store-card'

/*
 * 管理画面で「この店のカード」として出すものを、お客さまの画面（LIFF）が初めての人に出すカードとそろえる。
 * LIFF の決まり（apps/worker/src/routes/visit-stamps.ts の GET /api/liff/visit-stamps/cards と
 * services/visit-stamps.ts の stampCardLocked）：
 *   - その店が「押せる店」に入っているカードだけ（visit_stamp_card_accounts.line_account_id = 店）
 *   - 止めていない（active）カードだけ
 *   - まだそのカードを持っていない人には、同じ店の「止めていないカード」の次のカードに指定されたカードを出さない（ロック）
 * この部品だけではそろえられないもの：同じ店に独立した有効なカードが2枚以上ある時の並び順（管理とLIFFの口が
 * どちらも順番を決めていない）と、止めたカードしか無い店（管理には出るが、LIFFは準備中）。
 */
const card = (id: string, accountIds: string[], extra: Partial<VisitStampCard> = {}, settings: Partial<VisitStampCard['settings']> = {}): VisitStampCard => ({
  id, name: id, accountIds, active: true, version: 1, expectedVersion: 1, ...extra, settings: { ...defaultSettings(), ...settings },
})
const next = (id: string, accountIds: string[], nextCardId: string, extra: Partial<VisitStampCard> = {}) => card(id, accountIds, extra, { completion: 'next_card', nextCardId })

describe('この店で管理するカード', () => {
  it('その店が入っていないカードを代わりに出さない（ほかの店のカードしか無ければ未作成）', () => {
    expect(storeStampCard([card('shed', ['acc-shed'])], 'acc-nen')).toBeNull()
    expect(storeStampCard([card('shed', ['acc-shed']), card('other', ['acc-other'])], 'acc-nen')).toBeNull()
  })

  it('店が選ばれていない時はどのカードも出さない', () => {
    expect(storeStampCard([card('a', ['acc-1'])], null)).toBeNull()
    expect(storeStampCard([], 'acc-1')).toBeNull()
  })

  it('その店が入っているカードを出す（共通のカードも含む）', () => {
    const shared = card('shared', ['acc-1', 'acc-2'])
    expect(storeStampCard([card('x', ['acc-3']), shared], 'acc-2')).toBe(shared)
  })

  it('止めたカードより、お客さまに出ている（止めていない）カードを先にする', () => {
    const stopped = card('stopped', ['acc-1'], { active: false })
    const live = card('live', ['acc-1'])
    expect(storeStampCard([stopped, live], 'acc-1')).toBe(live)
  })

  it('同じ店の有効なカードの「次のカード」より、初めての人に出る最初のカードを先にする（並び順に関係なく）', () => {
    const first = next('first', ['acc-1'], 'second')
    const second = card('second', ['acc-1'])
    expect(storeStampCard([second, first], 'acc-1')).toBe(first)
    expect(storeStampCard([first, second], 'acc-1')).toBe(first)
  })

  it('次のカードに指定したのが別の店だけのカードや止めたカードなら、ロックとみなさない（LIFFと同じ）', () => {
    const second = card('second', ['acc-1'])
    expect(storeStampCard([second, next('elsewhere', ['acc-2'], 'second')], 'acc-1')).toBe(second)
    expect(storeStampCard([second, next('stopped', ['acc-1'], 'second', { active: false })], 'acc-1')).toBe(second)
  })

  it('止めたカードしか無い店では、そのカードを出す（未作成と取り違えて新しく作らせない）', () => {
    const stopped = card('stopped', ['acc-1'], { active: false })
    expect(storeStampCard([card('shed', ['acc-shed']), stopped], 'acc-1')).toBe(stopped)
  })

  it('独立した有効なカードが2枚以上ある時は、受け取った順の先頭（LIFFとの並び順は未保証のまま）', () => {
    const a = card('a', ['acc-1'])
    const b = card('b', ['acc-1'])
    expect(storeStampCard([a, b], 'acc-1')).toBe(a)
    expect(storeStampCard([b, a], 'acc-1')).toBe(b)
  })
})
