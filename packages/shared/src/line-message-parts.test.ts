import { expect, it } from 'vitest'
import { broadcastButtonsFlex, requiredRestaurantFollowupParts } from './line-message-parts'

it('追加ボタンはプレビューと実送信で同じ sm の間隔を持ち、押し先を保つ', () => {
  const bubble = broadcastButtonsFlex([{ label: '開く', value: 'https://example.com' }, { label: '返信', value: 'reply', type: 'postback' }])
  expect(bubble.body.spacing).toBe('sm')
  expect(bubble.body.contents.map(button => button.action)).toEqual([{ type: 'uri', label: '開く', uri: 'https://example.com' }, { type: 'postback', label: '返信', data: 'reply' }])
})

it('予約の自動追加確認も送信 JSON に sm を持ち、返事の順番を保つ', () => {
  const part = requiredRestaurantFollowupParts('reservation_24h', '予約の案内')[0]
  const bubble = JSON.parse(part.messageContent)
  expect(bubble.footer.spacing).toBe('sm')
  expect(bubble.footer.contents.map((button: { action: { data: string } }) => button.action.data)).toEqual(['{{var.restaurant_going}}', '{{var.restaurant_change}}', '{{var.restaurant_cancel}}'])
})
