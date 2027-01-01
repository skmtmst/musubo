// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { InboxResolvedText, InboxUnresolvedNotice } from './send-preview'
import type { InboxPreview } from './use-reservation-warning'

afterEach(() => cleanup())

const ready = (preview: string): InboxPreview => ({ status: 'ready', preview, unresolved: [] })
const names = { vars: {}, varsComplete: true }

it('相手を移って戻っても、前に開いた全文の窓は勝手に開き直さない（A→B→A）', () => {
  const view = render(<InboxResolvedText scope="chat-a" content="{{name}}様" preview={ready('山田様')} tokenNames={names} />)
  fireEvent.click(screen.getByRole('button', { name: '全文を見る' }))
  expect(screen.getByRole('dialog', { name: '送るとこうなります' })).toBeTruthy()
  view.rerender(<InboxResolvedText scope="chat-b" content="{{name}}様" preview={ready('佐藤様')} tokenNames={names} />)
  expect(screen.queryByRole('dialog', { name: '送るとこうなります' })).toBeNull()
  view.rerender(<InboxResolvedText scope="chat-a" content="{{name}}様" preview={ready('山田様')} tokenNames={names} />)
  expect(screen.queryByRole('dialog', { name: '送るとこうなります' })).toBeNull()
})

it('本文が変わって確かめ直している間に閉じ、同じ本文に戻っても開き直さない', () => {
  const view = render(<InboxResolvedText scope="chat-a" content="{{name}}様" preview={ready('山田様')} tokenNames={names} />)
  fireEvent.click(screen.getByRole('button', { name: '全文を見る' }))
  view.rerender(<InboxResolvedText scope="chat-a" content="{{name}}様、" preview={{ status: 'loading' }} tokenNames={names} />)
  expect(screen.queryByRole('dialog', { name: '送るとこうなります' })).toBeNull()
  view.rerender(<InboxResolvedText scope="chat-a" content="{{name}}様" preview={ready('山田様')} tokenNames={names} />)
  expect(screen.queryByRole('dialog', { name: '送るとこうなります' })).toBeNull()
  // 開き直す操作をすれば、改行ごと全文が出る。
  fireEvent.click(screen.getByRole('button', { name: '全文を見る' }))
  expect(screen.getByRole('dialog', { name: '送るとこうなります' }).textContent).toContain('山田様')
})

it('会話を読む場所を残すため、［全文を見る］は見出しの行に置き、本文は改行を保って短く見せる', () => {
  render(<InboxResolvedText scope="chat-a" content={'{{name}}様\n1行目\n2行目\n3行目'} preview={ready('山田様\n1行目\n2行目\n3行目')} tokenNames={names} />)
  const notice = screen.getByText('送るとこうなります：').closest('[data-design-part="notice"]')!
  // 操作の列（右や下の段）を作らず、見出しの中に置く。
  expect(notice.hasAttribute('data-has-action')).toBe(false)
  expect(screen.getByRole('button', { name: '全文を見る' }).closest('[data-notice-heading]')).not.toBeNull()
  // 見せる本文は改行を保つ（切るのは見た目だけで、全文は窓で読める）。
  expect(notice.querySelector('[data-send-preview]')?.textContent).toBe('山田様\n1行目\n2行目\n3行目')
  fireEvent.click(screen.getByRole('button', { name: '全文を見る' }))
  expect(screen.getByRole('dialog', { name: '送るとこうなります' }).querySelector('[data-detail-value]')?.textContent).toBe('山田様\n1行目\n2行目\n3行目')
})

it('新しい回答の差し込みも返信欄と同じ札で解決した値を読み、記法を表示しない', () => {
  render(<InboxResolvedText scope="chat-a" content="{{answer:form1:block1}}" preview={ready('見本の商品')} tokenNames={names} extraTokens={[{token:'{{answer:form1:block1}}',label:'希望の商品',hint:'送る方ごとの回答',icon:'idcard'}]}/>)
  const preview=screen.getByText('見本の商品').closest('[data-send-preview]')!
  expect(preview.querySelector('[data-token]')).not.toBeNull()
  expect(preview.textContent).not.toContain('{{')
  fireEvent.click(screen.getByRole('button',{name:'全文を見る'}))
  expect(screen.getByRole('dialog',{name:'送るとこうなります'}).textContent).toContain('見本の商品')
})

it('回答や予約の値が足りない注意も、選んだ項目名と理由を示す',()=>{
  render(<InboxUnresolvedNotice tokenNames={names} preview={{status:'ready',preview:'',unresolved:['answer:form1:block1','reservation.meet_url']}} extraTokens={[{token:'{{answer:form1:block1}}',label:'希望の商品',hint:'見本'},{token:'{{reservation.meet_url}}',label:'相談URL',hint:'見本'}]}/>);
  expect(screen.getByText(/希望の商品/).textContent).toContain('入る値が見つからないため');
  expect(screen.getByText(/希望の商品/).textContent).toContain('相談URL');
  expect(screen.getByText(/希望の商品/).textContent).toContain('この方の予約情報から値を取得できないため');
  expect(screen.queryByText(/不明な差し込み/)).toBeNull();
});

it('値が登録されていない差し込みは、中身の無い札ではなく空欄になると言葉で示す', () => {
  render(<InboxResolvedText scope="chat-a" content="{{field.pet_name}}" preview={ready('')} tokenNames={{ ...names, fields: { pet_name: 'ペットの名前' } }} />)
  const preview = document.querySelector('[data-send-preview]')!
  expect(preview.textContent).toBe('（ペットの名前は未登録のため空欄）')
  expect(preview.querySelector('[data-token]')).toBeNull()
})

it('［×］で隠せて、文を書き足しても隠れたまま。差し込みを足すか相手が変わればまた出る', () => {
  const view = render(<InboxResolvedText scope="chat-a" content="{{name}}様" preview={ready('山田様')} tokenNames={names} />)
  fireEvent.click(screen.getByRole('button', { name: '「送るとこうなります」を隠す' }))
  expect(screen.queryByText('送るとこうなります：')).toBeNull()
  view.rerender(<InboxResolvedText scope="chat-a" content="{{name}}様 こんにちは" preview={ready('山田様 こんにちは')} tokenNames={names} />)
  expect(screen.queryByText('送るとこうなります：')).toBeNull()
  view.rerender(<InboxResolvedText scope="chat-a" content="{{name}}様 {{account.name}}" preview={ready('山田様 見本の店')} tokenNames={names} />)
  expect(screen.getByText('送るとこうなります：')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '「送るとこうなります」を隠す' }))
  view.rerender(<InboxResolvedText scope="chat-b" content="{{name}}様 {{account.name}}" preview={ready('佐藤様 見本の店')} tokenNames={names} />)
  expect(screen.getByText('送るとこうなります：')).toBeTruthy()
})
