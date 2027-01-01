import { describe, expect, it } from 'vitest'
import { withSupportMarkLabel } from './support-mark-name'

describe('対応マークの「終わった」の言葉', () => {
  it('初めからのマークは受信箱と同じ「対応済み」で見せ、ID と色は変えない', () => {
    const mark = { id: 'mark_done', name: '解決済', color: '#123456' }
    expect(withSupportMarkLabel(mark)).toEqual({ id: 'mark_done', name: '対応済み', color: '#123456' })
    expect(mark.name).toBe('解決済')
    expect(withSupportMarkLabel({ id: 'account-copy', name: '解決済', color: '#10b981' }).name).toBe('対応済み')
    expect(withSupportMarkLabel({ id: 'mark_done', name: '解決済' }).name).toBe('対応済み')
  })
  it('お店のマークの名は、同じ言葉でもそのまま出す', () => {
    expect(withSupportMarkLabel({ id: 'mine', name: '解決済', color: '#2563D4' }).name).toBe('解決済')
    expect(withSupportMarkLabel({ id: 'mark_done', name: '完了した', color: '#10B981' }).name).toBe('完了した')
  })
})
