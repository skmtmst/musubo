import { describe, expect, it } from 'vitest'
import { missingInputsReason, requiredInputReason } from './required-input-reason'

describe('足りない入力の文', () => {
  it('押せない形の理由は今までどおり最初の1つだけ', () => {
    expect(requiredInputReason([{ label: 'テンプレート名', value: '' }, { label: '画像', value: '', select: true }])).toBe('テンプレート名を入力してください。')
    expect(requiredInputReason([{ label: 'テンプレート名', value: 'a' }, { label: '画像', value: false, select: true }])).toBe('画像を選んでください。')
    expect(requiredInputReason([{ label: 'テンプレート名', value: 'a' }])).toBeNull()
  })

  it('押せる保存の文は足りない欄を3つまで並べ、残りは「ほか N か所」にまとめる', () => {
    expect(missingInputsReason([{ label: 'テンプレート名', value: ' ' }, { label: '画像', value: false, select: true }])).toBe('テンプレート名・画像を入れてください。')
    expect(missingInputsReason([{ label: 'A', value: '' }, { label: 'B', value: '' }, { label: 'C', value: '' }])).toBe('A・B・Cを入れてください。')
    expect(missingInputsReason([{ label: 'A', value: '' }, { label: 'B', value: 'b' }, { label: 'C', value: '' }, { label: 'D', value: '' }, { label: 'E', value: false }])).toBe('A・C・Dほか1か所を入れてください。')
    expect(missingInputsReason([{ label: 'A', value: 'a' }, { label: 'B', value: true }])).toBeNull()
  })
})
