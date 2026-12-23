import { afterEach, describe, expect, it, vi } from 'vitest'
import { shareApiRead } from '@/lib/api/transport/read-cache'
import { beginReferralRead, clearReferralMark, getReferralMark, markReferralUnknown, resetReferralMarks, setReferralCheck, settleReferralMarks, startReferralSend, type ReferralKind } from './referral-marks'

afterEach(() => { resetReferralMarks() })
const unknown = (kind: ReferralKind, id = 'p1') => {
  const mark = startReferralSend(id, kind)
  markReferralUnknown(mark)
  return mark
}

describe('確認できない印を消す時', () => {
  it('返事の後に始めた読み取りだけが消す', () => {
    const before = beginReferralRead()
    unknown('pause')
    settleReferralMarks([{ id: 'p1', isActive: false }], before)
    expect(getReferralMark('p1')).toBeTruthy()
    settleReferralMarks([{ id: 'p1', isActive: false }], beginReferralRead())
    expect(getReferralMark('p1')).toBeUndefined()
  })

  it('一覧にいない人・返事待ちの人は、分かったことにしない', () => {
    unknown('pause')
    settleReferralMarks([{ id: 'p2', isActive: true }], beginReferralRead())
    settleReferralMarks([], beginReferralRead())
    expect(getReferralMark('p1')).toBeTruthy()
    startReferralSend('p3', 'resume')
    settleReferralMarks([{ id: 'p3', isActive: true }], beginReferralRead())
    expect(getReferralMark('p3')).toBeTruthy()
  })

  it('アーカイブは、一覧で止まっているだけでは消さない', () => {
    unknown('archive')
    settleReferralMarks([{ id: 'p1', isActive: false }], beginReferralRead())
    expect(getReferralMark('p1')).toBeTruthy()
    settleReferralMarks([{ id: 'p1', isActive: true }], beginReferralRead())
    expect(getReferralMark('p1')).toBeUndefined()
  })

  it('前の操作の遅れた返事で、新しい操作の印を消さない', () => {
    const first = unknown('pause')
    const second = unknown('pause')
    clearReferralMark(first)
    expect(getReferralMark('p1')).toBe(second)
  })

  it('返事が無いと分かった後の読み取りは、送る前に始まった取得中の読み取りに相乗りしない', () => {
    const load = vi.fn(() => new Promise<never>(() => {}))
    const read = () => { void shareApiRead('/api/affiliates?accountId=a', 'affiliates-a', load, false) }
    read()
    const mark = startReferralSend('p1', 'pause')
    read()
    expect(load).toHaveBeenCalledTimes(1)
    markReferralUnknown(mark)
    read()
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('確かめの読み取り中は、ほかの一覧の読み取りで消さない。読めなかった後は、どの一覧でも分かれば結果を残して消す', () => {
    const mark = unknown('resume')
    setReferralCheck(mark, 'checking')
    settleReferralMarks([{ id: 'p1', isActive: true }], beginReferralRead())
    expect(getReferralMark('p1')).toBe(mark)
    setReferralCheck(mark, 'unreadable')
    settleReferralMarks([{ id: 'p1', isActive: true }], beginReferralRead())
    expect(getReferralMark('p1')).toBeUndefined()
    expect(mark.result).toEqual({ done: true, isActive: true, reread: true })
  })
})
