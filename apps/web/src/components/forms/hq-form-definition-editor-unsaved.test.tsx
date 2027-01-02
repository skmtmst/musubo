// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FormDefinition } from '@/lib/hq-templates-api'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/hq/templates',
  useSearchParams: () => new URLSearchParams(),
}))

import HqFormDefinitionEditor from './hq-form-definition-editor'

const BASE_DEFINITION: FormDefinition = {
  form: {
    id: 'hq-form-1',
    name: '来店アンケート',
    description: null,
    fields: [],
    on_submit_tag_id: null,
    on_submit_scenario_id: null,
  },
}

afterEach(cleanup)

describe('統括の回答フォーム編集の未保存確認', () => {
  it('編集中のキャンセル・リンク移動・タブ終了で確認を出し、残るを選ぶと入力を保つ', () => {
    const onCancel = vi.fn()
    render(
      <>
        <a href="/hq/templates">一覧リンク</a>
        <HqFormDefinitionEditor definition={BASE_DEFINITION} onCancel={onCancel} onSave={vi.fn()} />
      </>,
    )

    const nameInput = screen.getByLabelText(/フォーム名/) as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: '編集中のアンケート' } })

    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(onCancel).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
    expect(nameInput.value).toBe('編集中のアンケート')

    fireEvent.click(screen.getByRole('link', { name: '一覧リンク' }))
    expect(screen.getByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))

    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: '保存せずに閉じる' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('未編集のままなら確認を出さずにキャンセルできる', () => {
    const onCancel = vi.fn()
    render(<HqFormDefinitionEditor definition={BASE_DEFINITION} onCancel={onCancel} onSave={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
