// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef, useState, type ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { BroadcastPreviewRail } from './broadcast-preview-rail'
import styles from './broadcast-form-v8.module.css'

afterEach(cleanup)

it('スマホの見本を出し、閉じると焦点を戻す', () => {
  type Props = ComponentProps<typeof BroadcastPreviewRail>
  const toggle = createRef<HTMLButtonElement>()
  function Preview() {
    const [open, setOpen] = useState(true)
    return <><button ref={toggle}>見本を開く</button><BroadcastPreviewRail
      ab={{ hasB: false } as Props['ab']}
      bubbles={[]} currentStep="message" messageButtons={[]}
      openTestDialog={vi.fn(async () => {})} previewCloseRef={createRef<HTMLButtonElement>()} reviewKey="initial"
      previewOpen={open} previewToggleRef={toggle}
      saving={false} scheduledLabel={null} selectedAccount={null} sendWhenLabel={null}
      setPreviewOpen={setOpen}
      testBlockReason="本文を入れてください" /></>
  }
  const { container } = render(<Preview />)
  expect(screen.queryByRole('group', { name: 'プレビューの端末' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'PC' })).toBeNull()
  expect(container.querySelector(`.${styles.phonePreview}`)).not.toBeNull()
  expect(container.querySelector('[data-line-preview-part="device-frame"]')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
  expect(container.querySelector('aside')?.hasAttribute('data-open')).toBe(false)
  expect(document.activeElement).toBe(toggle.current)
  expect(screen.getByRole('button', { name: /テストを送る/ }).hasAttribute('disabled')).toBe(true)
})

it('本文がまだ無い手順 1〜2 では見本を出さず、内容から先で出す。確認では開いたままにする', () => {
  type Props = ComponentProps<typeof BroadcastPreviewRail>
  const props: Omit<Props, 'currentStep'> = {
    ab: { hasB: false } as Props['ab'], bubbles: [], messageButtons: [], openTestDialog: vi.fn(async () => {}),
    previewCloseRef: createRef<HTMLButtonElement>(), reviewKey: 'initial', previewOpen: false, previewToggleRef: createRef<HTMLButtonElement>(),
    saving: false, scheduledLabel: null, selectedAccount: null, sendWhenLabel: null, setPreviewOpen: vi.fn(), testBlockReason: '',
  }
  const view = render(<BroadcastPreviewRail {...props} currentStep="basic" />)
  const rail = () => view.queryByRole('complementary', { name: 'LINEの見え方' })
  expect(rail()).toBeNull()
  view.rerender(<BroadcastPreviewRail {...props} currentStep="audience" />)
  expect(rail()).toBeNull()
  view.rerender(<BroadcastPreviewRail {...props} currentStep="message" />)
  expect(rail()!.hasAttribute('data-open')).toBe(false)
  view.rerender(<BroadcastPreviewRail {...props} currentStep="confirm" />)
  expect(rail()!.hasAttribute('data-open')).toBe(true)
  expect(view.queryByRole('button', { name: '閉じる' })).toBeNull()
})

function ReviewPreview({ hasB = false }: { hasB?: boolean }) {
  type Props = ComponentProps<typeof BroadcastPreviewRail>
  const [tab, setTab] = useState<'A' | 'B'>('A')
  const [text, setText] = useState('実際の本文')
  const [open, setOpen] = useState(false)
  return <><button onClick={() => setText('書き直した本文')}>本文を直す</button><button onClick={() => setOpen(true)}>狭い幅の見本を開く</button><BroadcastPreviewRail
    ab={{ hasB, tab, setTab, b: [{ id: 'b', type: 'text', content: { text: 'B案の本文' } }] } as Props['ab']}
    bubbles={[{ id: 'a', type: 'text', content: { text } }]} currentStep="message" messageButtons={[]}
    openTestDialog={async () => { throw Error('送信しない') }} previewCloseRef={createRef<HTMLButtonElement>()} reviewKey={JSON.stringify([text, hasB])}
    previewOpen={open} previewToggleRef={createRef<HTMLButtonElement>()} saving={false} scheduledLabel={null} selectedAccount={null} sendWhenLabel={null}
    setPreviewOpen={setOpen} testBlockReason="" /></>
}

it('見え方を確かめた印は求めない', () => {
  render(<ReviewPreview />)
  expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '大きく見る' }))
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('A/Bは大きい見本の中で両案を切り替えられ、本文を直すと見本も変わる', () => {
  render(<ReviewPreview hasB />)
  fireEvent.click(screen.getByRole('button', { name: '大きく見る' }))
  const dialog = screen.getByRole('dialog', { name: 'LINEの見え方' })
  expect(within(dialog).getByText('実際の本文')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'B 案の見本' }))
  expect(within(dialog).getByText('B案の本文')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: 'A 案の見本' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }))
  fireEvent.click(screen.getByRole('button', { name: '本文を直す' }))
  fireEvent.click(screen.getByRole('button', { name: '大きく見る' }))
  expect(within(screen.getByRole('dialog', { name: 'LINEの見え方' })).getByText('書き直した本文')).toBeTruthy()
})

it('狭い幅で開いた見本は、本文を変えると閉じる', () => {
  render(<ReviewPreview />)
  const rail = screen.getByRole('complementary', { name: 'LINEの見え方' })
  fireEvent.click(screen.getByRole('button', { name: '狭い幅の見本を開く' }))
  expect(rail.hasAttribute('data-open')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '本文を直す' }))
  expect(rail.hasAttribute('data-open')).toBe(false)
})

it('今すぐの見本には時刻を出さず、予約の見本には予約時刻を出す', () => {
  type Props = ComponentProps<typeof BroadcastPreviewRail>
  const props = {
    ab: { hasB: false } as Props['ab'],
    bubbles: [{ id: 'a', type: 'text', content: { text: '本文' } }] as Props['bubbles'],
    currentStep: 'confirm' as const, messageButtons: [],
    openTestDialog: vi.fn(async () => {}),
    previewCloseRef: createRef<HTMLButtonElement>(), reviewKey: 'initial',
    previewOpen: true, previewToggleRef: createRef<HTMLButtonElement>(),
    saving: false, scheduledLabel: null, selectedAccount: null,
    sendWhenLabel: '今すぐ（確認してから送信）',
    setPreviewOpen: vi.fn(), testBlockReason: '',
  }
  const view = render(<BroadcastPreviewRail {...props} />)
  expect(view.queryByText('10:00')).toBeNull()
  view.rerender(<BroadcastPreviewRail {...props} scheduledLabel="2026/11/04 14:30" />)
  expect(view.getByText('14:30')).toBeTruthy()
})
