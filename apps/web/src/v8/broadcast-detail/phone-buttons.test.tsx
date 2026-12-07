import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import MessagePhonePreview from '@/components/shared/message-phone-preview'

const buttons = [{ label: '予約する', type: 'url' as const, value: 'https://example.com' }]
it.each([
  ['image', JSON.stringify({ originalContentUrl: 'https://example.com/photo.png' })],
  ['carousel', JSON.stringify([{ title: '店の案内', text: '本文', actions: [{ label: '詳細' }] }])],
])('%s の後に別のボタンメッセージを出す', (messageType, messageContent) => {
  const html = renderToStaticMarkup(
    <MessagePhonePreview
      messageType={messageType}
      messageContent={messageContent}
      buttons={buttons}
      accountName="お店"
      caption={null}
      time="10:00"
      compact={false}
      title={null}
      emptyText="テキストを入力すると表示されます"
    />,
  )
  expect(html).toContain('予約する')
  expect(html).toContain('お店')
  expect(html).toContain('10:00')
  expect(html.indexOf('予約する')).toBeGreaterThan(html.indexOf(messageType === 'image' ? '送る写真' : '店の案内'))
})

it('テキストとボタンを送る場合も送信元と時刻を表示する', () => {
  const html = renderToStaticMarkup(
    <MessagePhonePreview
      messageType="text"
      messageContent="こんにちは"
      buttons={buttons}
      accountName="お店"
      caption={null}
      time="10:00"
      compact={false}
      title={null}
      emptyText="テキストを入力すると表示されます"
    />,
  )
  expect(html).toContain('こんにちは')
  expect(html).toContain('お店')
  expect(html.match(/10:00/g)).toHaveLength(2)
  expect(html).toContain('予約する')
})
