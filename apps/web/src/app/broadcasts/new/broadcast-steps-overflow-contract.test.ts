// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Steps } from '@/components/templates/steps'

afterEach(cleanup)

describe('配信作成の手順表示と段移動', () => {
  it('現在の段と全5段の名前・titleを描画し、完了済みの段は戻れて未着手は押せない', () => {
    const onSelect1 = vi.fn()
    const onSelect3 = vi.fn()
    const labels = ['基本設定', '配信対象', 'メッセージ', '配信日時', '確認']

    render(
      React.createElement(Steps, {
        label: '配信作成の進み',
        currentKey: '2',
        steps: labels.map((label, index) => ({
          key: String(index + 1),
          label,
          state: index === 0 ? 'done' as const : index === 1 ? 'attention' as const : 'todo' as const,
          onSelect: index === 0 ? onSelect1 : index === 2 ? onSelect3 : undefined,
        })),
      }),
    )

    const nav = screen.getByRole('navigation', { name: '配信作成の進み' })
    expect(nav.querySelector('ol')).not.toBeNull()
    expect(within(nav).getAllByRole('listitem')).toHaveLength(5)
    expect(nav.querySelector('[aria-current="step"]')?.textContent).toContain('配信対象')
    for (const label of labels) {
      expect(within(nav).getByText(label)).toBeTruthy()
      expect(within(nav).getByTitle(label)).toBeTruthy()
    }
    expect(nav.querySelectorAll('[data-step-dot]')).toHaveLength(5)

    // 完了済みの段を押すと戻れる
    fireEvent.click(within(nav).getByRole('button', { name: /基本設定/ }))
    expect(onSelect1).toHaveBeenCalledTimes(1)

    // 未着手の段（todo）は直接押せない
    expect(within(nav).queryByRole('button', { name: /メッセージ/ })).toBeNull()
    expect(onSelect3).not.toHaveBeenCalled()
  })
})
