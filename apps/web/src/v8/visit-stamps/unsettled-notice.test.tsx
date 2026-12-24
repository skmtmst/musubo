// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CARD_SAVE_TEXT, CardSaveNotice, UnsettledNotice, unsettledText } from './unsettled-notice'
import type { UnsettledKind, UnsettledWrite } from './unsettled-writes'

afterEach(cleanup)
const write = (kind: UnsettledKind, phase: UnsettledWrite['phase'], refused = false): UnsettledWrite => ({ accountId: 'acc-1', kind, payload: {}, requestId: 'req-1', phase, refused })

describe('帯の文（2文の時は文の切れ目で2行）', () => {
  it.each([
    ['送信中', write('grant', 'first'), { message: '前の押印の結果を確かめています' }],
    ['再送中', write('grant', 'retry'), { message: '前の押印の結果を確かめています' }],
    ['押印の不明', write('grant', 'unknown'), { lead: '前の押印の結果が分かりません', message: '［確かめる］を押すと、同じ内容で確かめます' }],
    ['押印の再送が断られた', write('grant', 'unknown', true), { lead: '前の押印の結果が分かりません', message: '読み直して、記録に出ているか見てください' }],
    ['旧特典の使用の不明', write('legacy-use', 'unknown'), { lead: '前の押印の結果が分かりません', message: '同じ特典と理由で決めると、二重に使わずに確かめます' }],
    ['旧特典の使用の再送が断られた', write('legacy-use', 'unknown', true), { lead: '前の押印の結果が分かりません', message: '読み直して、記録に出ているか見てください' }],
  ] as const)('%s', (_name, w, expected) => {
    expect(unsettledText(w, '前の押印')).toEqual(expected)
  })
})

describe('帯の操作', () => {
  const buttons = () => screen.queryAllByRole('button').map(b => b.textContent)
  it.each([
    ['押印の不明は［確かめる］と［画面を読み直す］', write('grant', 'unknown'), true, ['確かめる', '画面を読み直す']],
    ['押印の再送が断られたら［画面を読み直す］だけ', write('grant', 'unknown', true), true, ['画面を読み直す']],
    ['送信中は操作なし', write('grant', 'first'), true, []],
    ['閲覧のみは操作なし', write('grant', 'unknown'), false, []],
  ] as const)('%s', (_name, w, canAct, expected) => {
    render(<UnsettledNotice write={w} what="前の押印" canAct={canAct} onRetry={vi.fn()} onReload={vi.fn()} />)
    expect(buttons()).toEqual(expected)
  })
})

describe('カードの設定の保存の後の帯', () => {
  const buttons = () => screen.queryAllByRole('button').map(b => b.textContent)
  it.each([
    ['結果が分からない', 'unknown', true, '保存の結果が分かりません', '画面を読み直して、カードの内容を見てください', ['画面を読み直す']],
    ['保存の後に一覧を読めない', 'unread', true, '保存しました', 'カードの一覧を読み込めませんでした。画面を読み直してください', ['画面を読み直す']],
    ['同じ鍵のカードがすでにある（今の内容を出したので操作なし）', 'created', true, 'このカードはすでに作られています', '今の内容を表示しています。内容を見てから、必要なら変えて保存してください', []],
    ['閲覧のみは操作なし', 'unknown', false, '保存の結果が分かりません', '画面を読み直して、カードの内容を見てください', []],
  ] as const)('%s', (_name, state, canAct, lead, message, expected) => {
    expect(CARD_SAVE_TEXT[state]).toEqual({ lead, message })
    const onReload = vi.fn()
    render(<CardSaveNotice state={state} canAct={canAct} onReload={onReload} />)
    expect(screen.getByText(lead)).toBeTruthy()
    expect(buttons()).toEqual(expected)
    if (expected.length) { screen.getByRole('button', { name: '画面を読み直す' }).click(); expect(onReload).toHaveBeenCalledTimes(1) }
  })
})
