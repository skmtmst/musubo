// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LinePreviewButtons,
  LinePreviewCard,
  LinePreviewCarousel,
  LinePreviewMessage,
} from './line-preview'

afterEach(cleanup)

describe('LINE見本の単独部品', () => {
  it('端末枠なしで置く吹き出し・カード・カルーセル・追加ボタンにも見本領域の印を付ける', () => {
    const { container } = render(
      <div>
        <LinePreviewMessage accountName="musubo" avatar={<span>M</span>} time="10:00">
          予約が入りました
        </LinePreviewMessage>
        <LinePreviewMessage accountName="musubo" avatar={<span>M</span>} time="10:01" direction="outgoing">
          確認します
        </LinePreviewMessage>
        <LinePreviewCard
          imageUrl="/sample.png"
          title="季節のコース"
          description="2名さまから"
          price="¥5,000"
          time="10:02"
          actions={[{ label: '予約する', onClick: () => undefined }]}
        />
        <LinePreviewCarousel
          columns={[{ title: 'コースA', text: '飲み放題つき', actions: ['詳しく見る'] }]}
          time="10:03"
        />
        <LinePreviewButtons buttons={[{ label: '店舗を見る', value: 'https://example.test' }]} time="10:04" />
      </div>,
    )

    expect(container.querySelectorAll('[data-line-preview-part="message"]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-line-preview-part="card"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-line-preview-part="carousel"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-line-preview-part="buttons"]')).toHaveLength(1)
  })
})
