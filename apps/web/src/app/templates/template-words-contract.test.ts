// @vitest-environment happy-dom
/*
 * テンプレートの種類の言葉（内部語非露出）と、共通メッセージ編集部品のURL・差し込みプレビューを実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MessageTemplateEditor,
  EMPTY_TEMPLATE_REFERENCES,
  MESSAGE_TEMPLATE_TYPES,
  buildTemplatePreview,
} from '@/components/templates/message-template-editor'
import { messageTypeText } from '@/v8/templates/words'

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }),
}))

afterEach(cleanup)

describe('種類の呼び方', () => {
  it('LINEの内部名（Flex・Carousel・未知の英語名）をそのまま種類ラベルに出さない', () => {
    expect(messageTypeText('flex')).not.toBe('Flex')
    expect(messageTypeText('carousel')).not.toBe('Carousel')
    expect(messageTypeText('unknown_custom_kind')).not.toContain('unknown_custom_kind')
    expect(MESSAGE_TEMPLATE_TYPES.find((t) => t.value === 'flex')?.label).toBe('カード型')
  })
})

describe('V8の作成画面と共通編集部品', () => {
  it('本文のURL扱いと差し込み後のLINEプレビュー・未解決差し込みの注意を表示する', () => {
    expect(buildTemplatePreview('{{name}}', { friendFields: [], commonVars: [] }).content).toBe('見本 141')

    render(
      React.createElement(MessageTemplateEditor, {
        value: {
          messageType: 'text',
          messageContent: 'こんにちは {{name}} さん。詳細は https://example.com/guide と {{unknown_token}} を確認してください。',
        },
        onChange: () => {},
        targetDate: '2026-10-01',
        onTargetDateChange: () => {},
        references: EMPTY_TEMPLATE_REFERENCES,
        referenceState: 'ready',
      }),
    )

    expect(screen.getByText('本文に入れたURLの扱い')).toBeTruthy()
    expect(screen.getByText('https://example.com/guide')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'LINEでの見え方' }).textContent).toContain('見本 141')
    expect(document.body.textContent).toContain('{{unknown_token}}')
    expect(document.body.textContent).not.toContain('内容 / JSON')
  })
})
