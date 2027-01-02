// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NORMAL_MUSUBO_CONDITION, type MusuboConditionDefinition } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import BillingConditionEditor from './billing-condition-editor'

let host: HTMLDivElement
let root: Root
const onSave = vi.fn(async (_condition: MusuboConditionDefinition) => {})

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  onSave.mockClear()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function editInput(label: string, value: string) {
  const fieldLabel = [...host.querySelectorAll('label')].find((item) => item.textContent?.includes(label))
  const input = fieldLabel?.htmlFor ? document.getElementById(fieldLabel.htmlFor) as HTMLInputElement | null : null
  expect(input).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input!.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('運営の利用条件編集', () => {
  it('料金の初期値と割引対象を示し、変更後の料金を保存する', async () => {
    await act(async () => { root.render(<BillingConditionEditor conditions={[{ ...NORMAL_MUSUBO_CONDITION }]} canWrite onSave={onSave} />) })
    expect(host.textContent).toContain('¥5,900')
    expect(host.textContent).toContain('¥19,300')
    expect(host.textContent).toContain('LINEアカウント基本料金のみ（固定）')
    await act(async () => { editInput('LINE 1個目の基本料金', '5000') })
    expect(host.textContent).toContain('¥5,000')
    const save = [...host.querySelectorAll('button')].find((button) => button.textContent === '変更を保存')!
    await act(async () => { save.click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ schedule: expect.objectContaining({ firstLineYen: 5000, headquartersYen: 5500, linkedAccountSlotYen: 3300 }) }))
  })

  const special: MusuboConditionDefinition & { conditionKey: string } = { ...NORMAL_MUSUBO_CONDITION, id: 'special', conditionKey: 'special', internalName: '1年間無料', status: 'inactive' }
  const render = (props: Partial<React.ComponentProps<typeof BillingConditionEditor>> = {}) => act(async () => {
    root.render(<BillingConditionEditor conditions={[special]} canWrite onSave={onSave} {...props} />)
  })
  const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!
  const button = (label: string) => [...host.querySelectorAll('button')].find((item) => item.textContent === label)!

  it('切り替えを押すと、その場で有効として保存する', async () => {
    await render()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    await act(async () => { toggle().click() })
    expect(onSave).toHaveBeenCalledOnce()
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ id: 'special', status: 'active', internalName: '1年間無料' }))
  })

  it('保存していない変更がある間は切り替えず、先に保存してもらう', async () => {
    await render()
    await act(async () => { editInput('名称（運営用）', '半年無料') })
    expect(host.textContent).toContain('保存していない変更があります')
    await act(async () => { toggle().click() })
    expect(onSave).not.toHaveBeenCalled()
    await act(async () => { button('変更を保存').click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ internalName: '半年無料', status: 'inactive' }))
  })

  it('通常条件と閲覧のみの人では切り替えない', async () => {
    await render({ conditions: [{ ...NORMAL_MUSUBO_CONDITION, conditionKey: 'normal' }] })
    await act(async () => { toggle().click() })
    await render({ canWrite: false, lockedReason: '閲覧のみです。' })
    await act(async () => { toggle().click(); button('変更を保存').click() })
    expect(onSave).not.toHaveBeenCalled()
  })

  it('切り替えに失敗したら、押した所の近くに知らせて元のまま残す', async () => {
    onSave.mockRejectedValueOnce(new Error('down'))
    await render()
    await act(async () => { toggle().click() })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('切り替えられませんでした')
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })

  it('新しい条件は［保存する］の時にまとめて決まる', async () => {
    await render({ conditions: [{ ...special, id: 'new-condition', status: 'active' }] })
    await act(async () => { toggle().click() })
    expect(onSave).not.toHaveBeenCalled()
    await act(async () => { button('保存する').click() })
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ status: 'inactive' }))
  })

  it('まだ保存していない条件は「有効」と見せない', async () => {
    await render({ conditions: [{ ...special, id: 'new-condition', internalName: '', status: 'active' }, special] })
    expect(host.textContent).toContain('未保存')
    expect(host.textContent).toContain('名称を入れると保存できます。')
  })

  it('有効でも期限が過ぎていれば、選べない理由を出す', async () => {
    await render({ conditions: [{ ...special, status: 'active', approvalUseUntil: '2020-01-01' }] })
    expect(host.textContent).toContain('「承認に使える期限」が過ぎているので、承認の時に選べません。')
  })

  it('書き換えた後に別の条件を選ぶと、移る前に確かめる', async () => {
    await render({ conditions: [special, { ...special, id: 'other', conditionKey: 'other', internalName: '60日無料' }] })
    await act(async () => { editInput('名称（運営用）', '半年無料') })
    await act(async () => { host.querySelector<HTMLInputElement>('input[value="other"]')!.click() })
    expect(host.querySelector('#editor-heading')?.textContent).toBe('半年無料')
    expect(document.querySelector('[role="alertdialog"],[role="dialog"]')).toBeTruthy()
  })

  it('ほかの人の変更とぶつかったら、読み直すボタンを出す', async () => {
    const onReload = vi.fn()
    onSave.mockRejectedValueOnce(new ApiError(409, 'conflict'))
    await render({ onReload })
    await act(async () => { toggle().click() })
    await act(async () => { button('読み直す').click() })
    expect(onReload).toHaveBeenCalledWith('special')
  })

  it('閲覧のみの人は欄に入力できない', async () => {
    await render({ canWrite: false, lockedReason: '閲覧のみです。' })
    expect(host.querySelector('fieldset[disabled] input')).toBeTruthy()
  })
})
