// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import MessagePhonePreview from '@/components/shared/message-phone-preview'
afterEach(cleanup)
it('WEB113: 1通のテキストでも保存されたボタンをプレビューに出す', () => {
  const view = render(
    <MessagePhonePreview
      messageType="text"
      messageContent="お知らせ"
      buttons={[{ label: '申し込む', type: 'url', value: 'https://example.com' }]}
      accountName="店"
      caption={null}
      time="—"
      compact={false}
      title={null}
      emptyText="テキストを入力すると表示されます"
    />,
  )
  expect(view.container.textContent).toContain('申し込む')
})
