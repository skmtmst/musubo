// @vitest-environment happy-dom
/*
 * 成果をまとめて操作（★V8-B ：手順1/3「操作を選ぶ」）。
 * 対象の確認と操作の選択だけを見る。実行は既存の確かめ窓へ渡す。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import React from 'react'

import BulkOpWizard from '@/v8/affiliates/bulk-op'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TARGETS = [
  { id: 'e-1', displayName: '田中明・合同会社ノース', rewardAmountYen: 2000, conversionValueYen: 10000 },
  { id: 'e-2', displayName: '佐藤花子・株式会社サウス', rewardAmountYen: 1280, conversionValueYen: 6400 },
]

afterEach(cleanup)

describe('まとめて操作の手順窓 V8', () => {
  it('hadfk の印で対象と操作の札を出す', () => {
    render(
      <BulkOpWizard open targets={TARGETS} onReselect={() => {}} onClose={() => {}} onChoose={() => {}} />,
    )
    expect(document.querySelector('[data-design-node="hadfk"]')).toBeTruthy()
    expect(screen.getByText('成果をまとめて操作')).toBeTruthy()
    expect(screen.getByText(/選択した成果\s*2\s*件/)).toBeTruthy()
    expect(screen.getByText(/報酬\s*¥3,280/)).toBeTruthy()
    expect(screen.getByRole('radio', { name: /認める/ })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /認めない/ })).toBeTruthy()
  })

  it('報酬が未確定の成果では売上の額を報酬と呼ばず、成果の金額と承認時に決まる旨を出す', () => {
    render(
      <BulkOpWizard
        open
        targets={[
          { id: 'e-1', displayName: '田中明', rewardAmountYen: null, conversionValueYen: 10000 },
          { id: 'e-2', displayName: '佐藤花子', rewardAmountYen: null, conversionValueYen: 10000 },
        ]}
        onReselect={() => {}}
        onClose={() => {}}
        onChoose={() => {}}
      />,
    )
    expect(screen.getByText(/成果の金額\s*¥20,000/)).toBeTruthy()
    expect(screen.getByText(/報酬は認めた時に決まります/)).toBeTruthy()
    expect(screen.queryByText(/報酬\s*¥20,000/)).toBeNull()
  })

  it('認めないを選んで進むと rejected を渡す', () => {
    const onChoose = vi.fn()
    render(
      <BulkOpWizard open targets={TARGETS} onReselect={() => {}} onClose={() => {}} onChoose={onChoose} />,
    )
    fireEvent.click(screen.getByRole('radio', { name: /認めない/ }))
    fireEvent.click(screen.getByRole('button', { name: '実行内容を確認' }))
    expect(onChoose).toHaveBeenCalledWith('rejected')
  })

  it('選び直すと一覧へ戻す', () => {
    const onReselect = vi.fn()
    render(
      <BulkOpWizard open targets={TARGETS} onReselect={onReselect} onClose={() => {}} onChoose={() => {}} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '選び直す' }))
    expect(onReselect).toHaveBeenCalled()
  })
})
