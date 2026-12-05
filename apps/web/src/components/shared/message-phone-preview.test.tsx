// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import MessagePhonePreview from './message-phone-preview'

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('MessagePhonePreview', () => {
  it('実物のスマホ枠にテキスト本文と差し込みの見本値を表示する', () => {
    document.documentElement.dataset.theme = 'v8'
    const { container } = render(
      <MessagePhonePreview
        accountName="海辺サロン"
        messageType="text"
        messageContent="{{name}}さま、{{var.course_name}}のご予約（{{reservation_datetime}}）を承りました。"
      />,
    )
    expect(screen.getByRole('region', { name: 'LINEでの見え方' })).toBeTruthy()
    expect(container.querySelector('[data-line-preview-part="device-frame"]')).toBeTruthy()
    expect(screen.getByText('9:41')).toBeTruthy()
    const talk = container.querySelector('[data-line-preview-part="talk"]')?.textContent ?? ''
    expect(talk).toContain('見本 花子さま、おまかせコースのご予約（10月2日 18:00）を承りました。')
    expect(talk).not.toContain('{{name}}')
    expect(talk).not.toContain('{{var.course_name}}')
  })

  it('質問テンプレートの質問文と選択肢をスマホ枠内に表示する', () => {
    const { container } = render(
      <MessagePhonePreview
        accountName="本店"
        messageType="flex"
        messageContent="{}"
        question={{
          intro: '{{name}}さまへ',
          text: 'ご希望のコースを選んでください',
          tapMode: 'single',
          choices: [
            { label: 'ランチコース', behavior: 'none' },
            { label: 'ディナーコース', behavior: 'none' },
          ],
        }}
      />,
    )
    const talk = container.querySelector('[data-line-preview-part="talk"]')?.textContent ?? ''
    expect(talk).toContain('見本 花子さまへ')
    expect(talk).toContain('ご希望のコースを選んでください')
    expect(talk).toContain('ランチコース')
    expect(talk).toContain('ディナーコース')
  })

  it('画像・カルーセル・Flex・リッチビデオ・壊れた JSON を安全に表示する', () => {
    const { container, rerender } = render(
      <MessagePhonePreview
        accountName="本店"
        messageType="image"
        messageContent='{"previewImageUrl":"https://example.com/p.jpg","originalContentUrl":"https://example.com/o.jpg"}'
      />,
    )
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://example.com/p.jpg')

    rerender(
      <MessagePhonePreview
        accountName="本店"
        messageType="image"
        messageContent='{"previewImageUrl":"http://example.com/insecure.jpg"}'
      />,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('写真')

    rerender(
      <MessagePhonePreview
        accountName="本店"
        messageType="image"
        messageContent="画像だけの案内"
      />,
    )
    expect(container.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('写真')

    rerender(
      <MessagePhonePreview
        accountName="本店"
        messageType="carousel"
        messageContent='[{"title":"秋メニュー","text":"期間限定です","actions":[{"label":"予約する"}]}]'
      />,
    )
    expect(container.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('秋メニュー')

    rerender(
      <MessagePhonePreview
        accountName="本店"
        messageType="imagemap"
        messageContent='{"altText":"お店の紹介動画","video":{"originalContentUrl":"https://example.com/v.mp4"}}'
      />,
    )
    expect(container.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('お店の紹介動画')

    rerender(
      <MessagePhonePreview
        accountName="本店"
        messageType="flex"
        messageContent='{"type":'
      />,
    )
    expect(container.querySelector('[data-line-preview-part="talk"]')?.textContent).toContain('カードの内容を確認できません')
  })

  it('複数通のメッセージと追加ボタンを並べて表示する', () => {
    const { container } = render(
      <MessagePhonePreview
        accountName="本店"
        messageType="text"
        messageContent=""
        messageBubbles={[
          { id: 'b1', type: 'text', content: { text: '{{name}}さま、1通目です' } },
          { id: 'b2', type: 'text', content: { text: '2通目のご案内です' } },
        ]}
        buttons={[{ id: 'btn1', label: '予約ページへ', type: 'uri', value: 'https://example.com' }]}
      />,
    )
    const talk = container.querySelector('[data-line-preview-part="talk"]')?.textContent ?? ''
    expect(talk).toContain('見本 花子さま、1通目です')
    expect(talk).toContain('2通目のご案内です')
    expect(talk).toContain('予約ページへ')
  })
})
