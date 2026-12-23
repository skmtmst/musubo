// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LinePreviewCard } from './line-preview'
import { BubblePreview } from '@/components/broadcasts/broadcast-preview-model'
import StepPreview from '@/components/scenarios/step-preview'

afterEach(cleanup)

describe('ボタン付きメッセージのスマホプレビューで差し込みをコードのまま出さない', () => {
  it('LinePreviewCard の見出し・説明・ボタン文字を見本の値へ置き換える', () => {
    const { container } = render(
      <LinePreviewCard
        imageUrl="https://example.com/item.png"
        title="{{name}}さま向け限定セット"
        description="{{reservation_datetime}}まで受付"
        price="¥3,000"
        time="18:00"
        actions={[{ label: '{{name}}で申し込む', onClick: vi.fn() }]}
      />,
    )
    expect(container.textContent).toContain('見本 花子さま向け限定セット')
    expect(container.textContent).toContain('10月2日 18:00まで受付')
    expect(container.textContent).toContain('見本 花子で申し込む')
    expect(container.textContent).not.toContain('{{')
  })

  it('BubblePreview のカードメッセージで見出しとボタン文字を見本の値へ置き換える', () => {
    const { container } = render(
      <BubblePreview
        bubble={{
          id: 'b-card',
          type: 'card_message',
          content: {
            cards: [{ title: '{{name}}のご案内', actionLabel: '{{date}}を確認する' }],
          },
        }}
      />,
    )
    expect(container.textContent).toContain('見本 花子のご案内')
    expect(container.textContent).toContain('10月2日を確認する')
    expect(container.textContent).not.toContain('{{')
  })

  it('StepPreview の質問メッセージで導入文・質問文・選択肢ボタンを見本の値へ置き換える', () => {
    const { container } = render(
      <StepPreview
        stepNumber={1}
        audienceLabel="全員"
        mode="elapsed"
        offsetDays={0}
        offsetHours={0}
        offsetMinutes={0}
        deliveryTime="10:00"
        body=""
        kind="question"
        question={{
          intro: '{{name}}さまへ',
          text: '{{date}}のご来店はいかがですか？',
          tapMode: 'single',
          choices: [
            { label: '{{name}}で参加する', behavior: 'none' },
            { label: '{{reservation_datetime}}に変更', behavior: 'none' },
          ],
        }}
      />,
    )
    expect(container.textContent).toContain('見本 花子さまへ')
    expect(container.textContent).toContain('10月2日のご来店はいかがですか？')
    expect(container.textContent).toContain('見本 花子で参加する')
    expect(container.textContent).toContain('10月2日 18:00に変更')
    expect(container.textContent).not.toContain('{{')
  })
})
