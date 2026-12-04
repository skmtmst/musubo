import { describe, expect, test } from 'vitest'
import { TAP_ACTION_DEFS, tapExtraSaveError, tapActionFromSavedUri, tapActionFromUri, tapActionLiffUrl, tapActionProblem, tapActionToUri } from './tap-actions'

describe('押したらの決まり（YPzmo）', () => {
  test('フォーム未選択とLIFF未設定の編集値を持ち、保存前に止める', () => {
    const url = tapActionLiffUrl('{{liff_id}}', 'form')
    expect(url).toBe('https://liff.line.me/{{liff_id}}/?page=form&id=')
    expect(tapActionFromUri(url)).toEqual({ kind: 'form', refId: '' })
    expect(tapActionProblem(tapActionFromSavedUri(url), { where: 'ボタン1', hasLiff: false })).toBe('ボタン1の回答フォームを選んでください')
  })
  test('共通関数のID検査を保ち、空白やクエリを混ぜたIDを送信用URLにしない', () => {
    expect(() => tapActionLiffUrl('L-1', 'visit_stamp', 'c 1')).toThrow('INVALID_LIFF_ACTION_ID')
    expect(() => tapActionLiffUrl('L-1', 'form', 'form 1')).toThrow('INVALID_LIFF_ACTION_ID')
    expect(tapActionFromUri('https://liff.line.me/L-1/?page=salon-book&menu=m%26admin')).toEqual({ kind: 'uri', refId: '' })
  })
  test.each(['menu_id=m1', 'menu=m1', 'menu_id=m1&menu=old'])('保存済みの予約メニューを読み戻す: %s', (query) => {
    expect(tapActionFromUri(`https://liff.line.me/L-1/?page=salon-book&${query}`)).toEqual({ kind: 'booking', refId: 'm1' })
  })
  test('選べるのは絵の順の7つ（来店スタンプの次にクーポン）', () => {
    expect(TAP_ACTION_DEFS.map((def) => def.label)).toEqual(['URLを開く', 'テキストを送る', '予約', '回答フォーム', '予約履歴', '来店スタンプ', 'クーポン'])
    expect(TAP_ACTION_DEFS.filter((def) => def.needsLiff).map((def) => def.kind)).toEqual(['booking', 'form', 'booking_history', 'visit_stamp', 'coupon'])
    expect(tapActionLiffUrl('L-1', 'coupon')).toBe('https://liff.line.me/L-1/?page=coupons')
    expect(tapActionFromUri('https://liff.line.me/L-1/?page=coupons')).toEqual({ kind: 'coupon', refId: '' })
  })

  test('動き→LIFF の URL と、URL→動きが行って戻る', () => {
    const cases = [
      ['form', 'f1', 'https://liff.line.me/L-1/?page=form&id=f1'],
      ['booking', '', 'https://liff.line.me/L-1/?page=salon-book'],
      ['booking', 'm1', 'https://liff.line.me/L-1/?page=salon-book&menu_id=m1'],
      ['booking_history', '', 'https://liff.line.me/L-1/?page=salon-book&view=history'],
      ['visit_stamp', '', 'https://liff.line.me/L-1/?page=visit-stamps'],
      ['visit_stamp', 'c-1', 'https://liff.line.me/L-1/?page=visit-stamps&card=c-1'],
    ] as const
    for (const [kind, refId, url] of cases) {
      expect(tapActionLiffUrl('L-1', kind, refId)).toBe(url)
      expect(tapActionFromUri(url)).toEqual({ kind, refId })
    }
    expect(tapActionFromUri('https://example.com/?page=form&id=1')).toEqual({ kind: 'uri', refId: '' })
  })

  test('URL だけを保存する所：LIFF が無ければ作らず、外の URL はそのまま戻す', () => {
    expect(tapActionToUri({ kind: 'booking', uri: '', text: '', refId: '' }, null)).toBeNull()
    expect(tapActionToUri({ kind: 'uri', uri: ' https://a.example ', text: '', refId: '' }, null)).toBe('https://a.example')
    expect(tapActionFromSavedUri('https://a.example')).toEqual({ kind: 'uri', uri: 'https://a.example', text: '', refId: '' })
    expect(tapActionFromSavedUri('https://liff.line.me/L/?page=visit-stamps&card=c9')).toEqual({ kind: 'visit_stamp', uri: '', text: '', refId: 'c9' })
  })

  test('保存の前に止める', () => {
    const where = 'ボタン1'
    expect(tapActionProblem({ kind: 'form', uri: '', text: '', refId: '' }, { where, hasLiff: true })).toBe('ボタン1の回答フォームを選んでください')
    expect(tapActionProblem({ kind: 'booking', uri: '', text: '', refId: '' }, { where, hasLiff: true })).toBeNull()
    expect(tapActionProblem({ kind: 'booking', uri: '', text: '', refId: '' }, { where, hasLiff: false })).toContain('LIFF')
    expect(tapActionProblem({ kind: 'message', uri: '', text: 'あいう', refId: '' }, { where, hasLiff: true, textMax: 2 })).toBe('ボタン1の送る文は2文字までです')
    expect(tapActionProblem({ kind: 'template', uri: '', text: '', refId: '' }, { where, hasLiff: false })).toBeNull()
  })
})


test.each(['D1_ERROR: SELECT secret FROM tenant', '入力の誤り D1_ERROR: SELECT secret FROM tenant', 'Failed to fetch'])('追加動作の入力の失敗に内部原文を出さない: %s', message => {
  const error = Object.assign(new Error(message), { code: 'TAP_EXTRA_INVALID' })
  expect(tapExtraSaveError(error)).toMatch(/[ぁ-んァ-ヶ一-龠]/u)
  expect(tapExtraSaveError(error)).not.toMatch(/D1_ERROR|SELECT|secret|Failed to fetch|API error/)
})

test('追加動作の具体的な直し方と対象外の区別を保つ', () => {
  expect(tapExtraSaveError(Object.assign(new Error('開始するシナリオを選んでください'), { code: 'TAP_EXTRA_INVALID' }))).toBe('開始するシナリオを選んでください')
  expect(tapExtraSaveError(new Error('対象外'))).toBeNull()
})
