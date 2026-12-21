// @vitest-environment happy-dom
/*
 * 絞り込み条件ビルダーのレイアウト検証。
 * 窓の中でも本文幅いっぱいへ広がり、「いずれか1つ以上を満たす条件を足す」ボタンの
 * 左右余白が失われて文字の端が切れないことを確かめる。
 */

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a' }) }))
vi.mock('@/lib/use-feature-visibility', () => ({ useFeatureVisibility: () => ({ enabled: () => true }) }))

import ConditionBuilder from './condition-builder'
import Dialog from './dialog'

afterEach(cleanup)

describe('絞り込み条件ビルダーの幅と余白', () => {
  it('全体が親の幅いっぱいに広がり、OR条件追加ボタンに左右の余白を保つ', () => {
    const { container } = render(
      <ConditionBuilder
        value={null}
        onChange={() => undefined}
        showCount={false}
        options={{ tags: [], scenarios: [] }}
      />,
    )
    const root = container.firstElementChild as HTMLElement
    expect(root.className.split(/\s+/)).toEqual(expect.arrayContaining(['w-full', 'min-w-0']))

    const addOrButton = screen.getByRole('button', { name: 'いずれか条件のかたまりを足す' })
    expect(addOrButton.hasAttribute('data-full-width')).toBe(true)
    expect(addOrButton.className.split(/\s+/)).not.toContain('px-0')
  })

  it('窓の中に置いても本文幅いっぱいに広がる配置を使う', () => {
    render(
      <Dialog
        open
        contentLayout="form"
        title="詳細条件で絞り込む"
        onCancel={() => undefined}
        onConfirm={() => undefined}
      >
        <ConditionBuilder
          value={null}
          onChange={() => undefined}
          showCount={false}
          options={{ tags: [], scenarios: [] }}
        />
      </Dialog>,
    )
    const content = document.querySelector('[data-dialog-content]')
    expect(content?.getAttribute('data-content-layout')).toBe('form')
    const addOrButton = screen.getByRole('button', { name: 'いずれか条件のかたまりを足す' })
    expect(addOrButton.closest('[data-dialog-content]')?.firstElementChild?.className).toContain('w-full')
  })
})
