import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { ApiError, describeSaveFailure } from '@/lib/api'
import { BroadcastPersonalLinkNotice } from './broadcast-personal-link-notice'

const show = (content: unknown, visible = true) => renderToStaticMarkup(<BroadcastPersonalLinkNotice visible={visible} content={content} />)
const NOTE = '名前などを入れたリンクは、クリック数を数えません。'

it.each([
  ['本文', [{ type: 'text', content: { text: '{{name}}さん https://example.test/r?n={{name}}' } }]],
  ['カード', [{ type: 'flex', content: { flexJson: JSON.stringify({ action: { type: 'uri', uri: 'https://example.test/{{field.member}}' } }) } }]],
  ['画像', [{ type: 'rich_message', content: { tapAreas: [{ uri: 'https://example.test/r?p={{var.parking}}&n={{name}}' }] } }]],
  ['ボタン', [[], [{ label: '開く', value: 'https://example.test/r?n={{name}}' }]]],
])('人ごとに変わる値がリンクにある時だけ、数えないことを伝える：%s', (_name, content) => {
  expect(show(content)).toContain(NOTE)
  expect(show(content, false)).toBe('')
})

it.each([
  ['本文の名前だけ', '{{name}}さん https://example.test/r'],
  ['リンクの後の名前', 'https://example.test/r {{name}}さん'],
  ['全員同じ値', 'https://example.test/r?p={{var.parking}}&s={{account.name}}'],
])('数えるリンクでは何も出さない：%s', (_name, text) => {
  expect(show([{ type: 'text', content: { text } }])).toBe('')
})

it('送れない理由は、言い換えずに画面へ出す', () => {
  const place = `吹き出し5の「${'あ'.repeat(20)}…」の押したときの値（名前・友だち情報・フォームの回答・予約の内容）`
  const reason = `${place}、${place}、ほか10か所は、人によって変わる値が入ったまま押されたときの追加処理が付いているため、送れません。かっこの中の値か、追加処理のどちらかを外してください。`
  expect(describeSaveFailure(new ApiError(400, reason))).toBe(reason)
})
