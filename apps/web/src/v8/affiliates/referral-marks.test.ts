import { afterEach, describe, expect, it } from 'vitest'
import { beginReferralRead, clearReferralMark, getReferralMark, markReferralUnknown, resetReferralMarks, settleReferralMarks, startReferralSend, type ReferralKind } from './referral-marks'

afterEach(() => { resetReferralMarks() })
const unknown = (kind: ReferralKind, id = 'p1') => {
  const mark = startReferralSend('a', id, kind)
  markReferralUnknown(mark)
  return mark
}

describe('確認できない印を消す時', () => {
  it('返事の後に始めた読み取りだけが消す', () => {
    const before = beginReferralRead()
    unknown('pause')
    settleReferralMarks('a', [{ id: 'p1', isActive: false }], before)
    expect(getReferralMark('a', 'p1')).toBeTruthy()
    settleReferralMarks('a', [{ id: 'p1', isActive: false }], beginReferralRead())
    expect(getReferralMark('a', 'p1')).toBeUndefined()
  })

  it('一覧にいない人・ほかの店・返事待ちの人は、分かったことにしない', () => {
    unknown('pause')
    settleReferralMarks('a', [{ id: 'p2', isActive: true }], beginReferralRead())
    settleReferralMarks('b', [{ id: 'p1', isActive: true }], beginReferralRead())
    expect(getReferralMark('a', 'p1')).toBeTruthy()
    startReferralSend('a', 'p3', 'resume')
    settleReferralMarks('a', [{ id: 'p3', isActive: true }], beginReferralRead())
    expect(getReferralMark('a', 'p3')).toBeTruthy()
  })

  it('アーカイブは、一覧で止まっているだけでは消さない', () => {
    unknown('archive')
    settleReferralMarks('a', [{ id: 'p1', isActive: false }], beginReferralRead())
    expect(getReferralMark('a', 'p1')).toBeTruthy()
    settleReferralMarks('a', [{ id: 'p1', isActive: true }], beginReferralRead())
    expect(getReferralMark('a', 'p1')).toBeUndefined()
  })

  it('前の操作の遅れた返事で、新しい操作の印を消さない', () => {
    const first = unknown('pause')
    const second = unknown('pause')
    clearReferralMark(first)
    expect(getReferralMark('a', 'p1')).toBe(second)
  })
})
