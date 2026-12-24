import { getPageAction } from '@/test-utils/page-action'
// @vitest-environment happy-dom
import React, { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ArrowRight, Check, Save, Upload, X } from 'lucide-react'
import Button from './button'
import PermissionGatedButton from './permission-gated-button'
import StickyBar from './sticky-bar'

afterEach(() => { cleanup(); vi.useRealTimers() })

it('明示した役目の印は通常/分割の帯とリンクで保ち、待機/完了では状態印へ替わる', () => {
  vi.useFakeTimers()
  const actions = (busy = false, done = false) => <Button variant="primary" icon={<Upload aria-hidden="true" />} busy={busy} done={done}>保存して配る</Button>
  const { rerender } = render(<StickyBar actions={actions()} />)
  const button = screen.getByRole('button')
  expect(button.querySelectorAll('svg')).toHaveLength(1)
  expect(button.querySelector('svg.lucide-upload')).not.toBeNull()
  rerender(<StickyBar split={{ trailingWidth: '380px' }} actions={actions()} />)
  expect(screen.getByRole('button').querySelector('svg.lucide-upload')).not.toBeNull()
  rerender(<StickyBar actions={actions(true)} />)
  expect(screen.getByRole('button').querySelectorAll('svg')).toHaveLength(1)
  expect(screen.getByRole('button').querySelector('svg.lucide-loader-circle')).not.toBeNull()
  rerender(<StickyBar actions={actions(false, true)} />)
  expect(screen.getByRole('button').querySelectorAll('svg')).toHaveLength(1)
  expect(screen.getByRole('button').querySelector('svg.lucide-check')).not.toBeNull()
  act(() => { vi.advanceTimersByTime(1300) })
  expect(screen.getByRole('button').querySelector('svg.lucide-upload')).not.toBeNull()
  rerender(<Button href="/templates" icon={<ArrowRight aria-hidden="true" />}>配る内容を見る</Button>)
  expect(screen.getByRole('link').querySelector('svg.lucide-arrow-right')).not.toBeNull()
})

it.each([['保存する', 'check'], ['登録して紹介リンクを発行する', 'save'], ['つくって動かす', 'save'], ['有効にする', 'save'], ['タグを作る', 'save'], ['保存して公開', 'save']])('主操作「%s」は役目の印と元の文字を持つ', (label, mark) => {
  render(<StickyBar actions={<><div><Button variant="primary"><span><Check size={15} aria-hidden="true" /><strong>{label}</strong></span></Button></div></>} />)
  const button = screen.getByRole('button', { name: label })
  expect(button.querySelectorAll('svg')).toHaveLength(1)
  expect(button.querySelector('svg')?.classList.contains(`lucide-${mark}`)).toBe(true)
  expect(button.querySelector('strong')?.textContent).toBe(label)
})

it('印なしと既存の保存印も1つにそろえる', () => {
  render(<StickyBar actions={<><Button variant="primary">保存する</Button><Button variant="primary"><Save aria-hidden="true" />変更を保存</Button></>} />)
  for (const button of screen.getAllByRole('button')) expect(button.querySelectorAll('svg.lucide-check')).toHaveLength(1)
})

it('次へ・副操作・リンク・左端の操作の印はその役目を保つ', () => {
  render(<StickyBar destructive={<Button variant="danger"><Upload aria-hidden="true" />削除する</Button>} actions={<>
    <Button variant="primary"><ArrowRight aria-hidden="true" />次へ</Button>
    <Button><Check aria-hidden="true" />下書きを保存</Button>
    <Button variant="primary" href="/templates"><ArrowRight aria-hidden="true" />保存した物を開く</Button>
  </>} />)
  expect(screen.getByRole('button', { name: '次へ' }).querySelector('svg.lucide-arrow-right')).not.toBeNull()
  expect(getPageAction({ name: '下書きを保存' }).querySelector('svg.lucide-check')).not.toBeNull()
  expect(screen.getByRole('button', { name: '削除する' }).querySelector('svg')).toBeNull()
  expect(screen.getByRole('button', { name: '削除する' }).getAttribute('data-variant')).toBe('text')
  expect(screen.getByRole('link').querySelector('svg.lucide-arrow-right')).not.toBeNull()
})

it('ref・submit・理由・押下は保ち、disabledとbusyでは実行しない', () => {
  const save = vi.fn(), ref = createRef<HTMLButtonElement>()
  const actions = (disabled: boolean, busy: boolean) => <Button ref={ref} type="submit" variant="primary" onClick={save} disabled={disabled} busy={busy} aria-description="内容を確認してください"><Check aria-hidden="true" />保存する</Button>
  const { rerender } = render(<StickyBar actions={actions(false, false)} />)
  const button = screen.getByRole('button')
  expect(ref.current).toBe(button); expect(button.getAttribute('type')).toBe('submit')
  expect(button.getAttribute('aria-description')).toBe('内容を確認してください')
  fireEvent.click(button); expect(save).toHaveBeenCalledTimes(1)
  rerender(<StickyBar actions={actions(true, false)} />); fireEvent.click(button); expect(save).toHaveBeenCalledTimes(1)
  rerender(<StickyBar actions={actions(false, true)} />); fireEvent.click(button); expect(save).toHaveBeenCalledTimes(1)
  expect(button.querySelectorAll('svg')).toHaveLength(1)
  expect(button.querySelector('svg.lucide-loader-circle')).not.toBeNull()
  expect(button.getAttribute('aria-busy')).toBe('true')
})

it('左欄の配布は緑と印を保ち、保管・切り戻しは副操作、削除だけを赤文字にする', () => {
  const distribute = vi.fn(), archive = vi.fn(), rollback = vi.fn(), clear = vi.fn(), blocked = vi.fn(), remove = vi.fn()
  render(<StickyBar destructive={<>
    <Button variant="primary" onClick={distribute}><Upload aria-hidden="true" />アカウントへ配る</Button>
    <Button variant="danger" onClick={archive}>アーカイブする</Button>
    <Button variant="danger-outline" onClick={rollback}>この移行を切り戻す</Button>
    <Button variant="text" onClick={clear}><X aria-hidden="true" />選ぶのをやめる</Button>
    <Button variant="danger" disabled onClick={blocked}>別の移行を切り戻す</Button>
    <Button variant="danger">公開を取り消す</Button>
    <Button variant="danger" onClick={remove}><Upload aria-hidden="true" />削除する</Button>
    <Button variant="danger" aria-label="フォルダを削除する" icon={<Upload aria-hidden="true" />} />
  </>} actions={<Button>キャンセル</Button>} />)
  const send = screen.getByRole('button', { name: 'アカウントへ配る' })
  expect(send.getAttribute('data-variant')).toBe('primary')
  expect(send.querySelector('svg.lucide-upload')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'アーカイブする' }).getAttribute('data-variant')).toBe('secondary')
  expect(screen.getByRole('button', { name: 'この移行を切り戻す' }).getAttribute('data-variant')).toBe('secondary')
  expect(screen.getByRole('button', { name: '削除する' }).getAttribute('data-variant')).toBe('text')
  expect(screen.getByRole('button', { name: '公開を取り消す' }).getAttribute('data-variant')).toBe('secondary')
  const clearButton = screen.getByRole('button', { name: '選ぶのをやめる' })
  expect(clearButton.getAttribute('data-variant')).toBe('text')
  expect(clearButton.querySelector('svg.lucide-x')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'フォルダを削除する', exact: true }).textContent).toBe('フォルダを削除する')
  expect(screen.getByRole('button', { name: '削除する' }).querySelector('svg')).toBeNull()
  fireEvent.click(clearButton); fireEvent.click(screen.getByRole('button', { name: '別の移行を切り戻す' })); fireEvent.click(screen.getByRole('button', { name: '削除する' }))
  expect(clear).toHaveBeenCalledTimes(1); expect(blocked).not.toHaveBeenCalled(); expect(remove).toHaveBeenCalledTimes(1)
  fireEvent.click(send); fireEvent.click(screen.getByRole('button', { name: 'アーカイブする' })); fireEvent.click(screen.getByRole('button', { name: 'この移行を切り戻す' }))
  expect(distribute).toHaveBeenCalledTimes(1); expect(archive).toHaveBeenCalledTimes(1); expect(rollback).toHaveBeenCalledTimes(1)
})

it('保存中と完了の表示を保ち、完了後に共通の保存印へ戻る', () => {
  vi.useFakeTimers()
  const actions = (done: boolean) => <Button variant="primary" busy={false} done={done}><Check aria-hidden="true" />保存する</Button>
  const { rerender } = render(<StickyBar actions={actions(false)} />)
  const button = screen.getByRole('button')
  rerender(<StickyBar actions={actions(true)} />)
  expect(button.textContent).toBe('保存しました'); expect(button.querySelectorAll('svg')).toHaveLength(1)
  expect(button.querySelector('svg.lucide-check')).not.toBeNull()
  act(() => { vi.advanceTimersByTime(1300) })
  expect(button.textContent).toBe('保存する'); expect(button.querySelector('svg.lucide-check')).not.toBeNull()
})

it('分割した帯も同じ印、インラインの別用途は渡された印を保つ', () => {
  const action = <Button variant="primary"><Check aria-hidden="true" />保存する</Button>
  const { rerender } = render(<StickyBar split={{ trailingWidth: '380px' }} actions={action} />)
  expect(screen.getByRole('button').querySelector('svg.lucide-check')).not.toBeNull()
  rerender(<StickyBar presentation="account-registration" actions={action} />)
  expect(screen.getByRole('button').querySelector('svg.lucide-check')).not.toBeNull()
})

it('明示した保存印と印なしの指定は、保存の既定より優先する', () => {
  render(<StickyBar actions={<><Button variant="primary" icon={<Save aria-hidden="true" />}>変更を保存</Button><Button variant="primary" icon={null}>保存する</Button></>} />)
  expect(screen.getByRole('button', { name: '変更を保存' }).querySelectorAll('svg.lucide-save')).toHaveLength(1)
  expect(screen.getByRole('button', { name: '保存する' }).querySelectorAll('svg')).toHaveLength(0)
})

it('入力理由は帯の下段へ増やさず、操作の並び・属性・押せない条件を保つ', () => {
  const activate = vi.fn()
  const { container, rerender } = render(<StickyBar actions={<><Button disabled disabledReason="名前を入れてください">キャンセル</Button><Button variant="primary" disabled disabledReason="名前を入れてください" data-probe="save" onClick={activate}>保存する</Button></>} />)
  const actions = container.querySelector('[data-sticky-actions]')!
  expect(actions.querySelectorAll('button')).toHaveLength(2)
  expect(actions.querySelector('[role="status"]')).toBeNull()
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('名前を入れてください')).toBeNull()
  const save = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  expect(save.dataset.probe).toBe('save')
  expect(save.getAttribute('aria-description')).toBe('名前を入れてください')
  expect(save.getAttribute('title')).toBe('名前を入れてください')
  fireEvent.click(save); expect(activate).not.toHaveBeenCalled()
  rerender(<StickyBar actions={<Button variant="primary" onClick={activate}>保存する</Button>} />)
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('button')); expect(activate).toHaveBeenCalledOnce()
})

it('隠れた操作の入力理由を帯へ取り出さず、権限理由もinlineへ変えない', () => {
  render(<StickyBar actions={<><span hidden><Button disabled disabledReason="隠れた入力理由">隠れた操作</Button></span><Button lockedReason="管理者だけが使えます">設定する</Button></>} />)
  expect(screen.queryByRole('status')).toBeNull()
  const button = screen.getByRole('button', { name: '設定する' })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.focus(button)
  expect(screen.getByRole('tooltip').textContent).toBe('管理者だけが使えます')
})

it('権限ありの PermissionGatedButton でも入力理由を帯の下へ出さず属性に残す', () => {
  render(<StickyBar actions={<PermissionGatedButton allowed disabled disabledReason="名前を入力してください。">下書きとして保存</PermissionGatedButton>} />)
  const draft = screen.getByRole('button', { name: '下書きとして保存' }) as HTMLButtonElement
  expect(draft.disabled).toBe(true)
  expect(draft.getAttribute('aria-description')).toBe('名前を入力してください。')
  expect(draft.title).toBe('名前を入力してください。')
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('名前を入力してください。')).toBeNull()
})
