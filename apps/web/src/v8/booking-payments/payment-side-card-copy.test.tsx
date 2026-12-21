// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PaymentUnconnectedSideCard } from './public/menu-payment/index'

/* 作り手向けの言い回し（画面の作り方の指示）。利用者の説明には出さない。 */
const MAKER_WORDS = ['押せない形', '段は出さず', '行だけ出します', '店のとき']

afterEach(cleanup)

describe('お支払いをつないでいないときの説明', () => {
  it.each(['コース', 'イベント'] as const)('保存済みの%sでは、出る案内の名前とつないだ後にできることを書く', (unit) => {
    const { container } = render(<PaymentUnconnectedSideCard unit={unit} saved />)
    expect(screen.getByRole('heading', { name: 'お支払いをつないでいないとき' })).toBeTruthy()
    const text = container.textContent ?? ''
    expect(text).toContain('「お支払いをつなぐ」')
    expect(text).toContain(`${unit}ごとに先払いを選べます`)
    for (const word of MAKER_WORDS) expect(text).not.toContain(word)
  })
  it('まだ保存していないときは、保存するとお支払いの欄が出ることを書き、まだ無い案内を探させない', () => {
    const { container } = render(<PaymentUnconnectedSideCard unit="コース" saved={false} />)
    const text = container.textContent ?? ''
    expect(text).toContain('保存すると、このページにお支払いの欄が出ます。')
    expect(text).not.toContain('の案内が出ます')
    for (const word of MAKER_WORDS) expect(text).not.toContain(word)
  })
})
