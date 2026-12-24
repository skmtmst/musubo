// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UnsettledNotice, unsettledText } from './unsettled-notice'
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
    ['カードを作る保存の不明（どこまで入ったか分からないので同じ文）', write('card-create', 'unknown'), { lead: '保存の結果が分かりません', message: '画面を読み直して、カードの内容を見てください' }],
  ] as const)('%s', (_name, w, expected) => {
    expect(unsettledText(w, '前の押印')).toEqual(expected)
  })
})

describe('帯の操作', () => {
  const buttons = () => screen.queryAllByRole('button').map(b => b.textContent)
  it.each([
    ['押印の不明は［確かめる］と［画面を読み直す］', write('grant', 'unknown'), true, ['確かめる', '画面を読み直す']],
    ['押印の再送が断られたら［画面を読み直す］だけ', write('grant', 'unknown', true), true, ['画面を読み直す']],
    ['カードの作成は再送しないので、再送の口を渡されても［画面を読み直す］だけ', write('card-create', 'unknown'), true, ['画面を読み直す']],
    ['送信中は操作なし', write('grant', 'first'), true, []],
    ['閲覧のみは操作なし', write('grant', 'unknown'), false, []],
  ] as const)('%s', (_name, w, canAct, expected) => {
    render(<UnsettledNotice write={w} what="前の押印" canAct={canAct} onRetry={vi.fn()} onReload={vi.fn()} />)
    expect(buttons()).toEqual(expected)
  })
})
