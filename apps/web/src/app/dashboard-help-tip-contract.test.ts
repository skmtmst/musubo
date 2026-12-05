// @vitest-environment happy-dom
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SideCard } from '@/components/dashboard/side-cards'

afterEach(cleanup)

describe('ダッシュボード見出し横のヘルプ表示', () => {
  it('専用のHelpTipファイルは廃止され、SideCardは共通HelpTipで見出しの補足を開ける', () => {
    expect(existsSync(resolve(__dirname, '../components/dashboard/help-tip.tsx'))).toBe(false)

    render(
      React.createElement(
        SideCard,
        { title: '月間の配信状況', helpTip: '今月の送信枠と配信数の目安です。' },
        React.createElement('p', null, '本文'),
      ),
    )

    const heading = screen.getByRole('heading', { level: 2, name: '月間の配信状況' })
    expect(heading.parentElement?.className).toContain('items-center')
    const trigger = screen.getByRole('button', { name: '月間の配信状況の説明' })
    expect(trigger.querySelector('[data-help-mark]')).not.toBeNull()

    fireEvent.click(trigger)
    expect(screen.getByText('今月の送信枠と配信数の目安です。')).toBeTruthy()
  })
})
