// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import ProjectFormDialog from './project-form-dialog'

/**
 * プロジェクトを作る V8（板 ）。
 * - 外枠に  を付ける
 * - 名前が空でも押せ、保存せずに不足欄を知らせる
 * 完全切り替えのため 管理画面 の分岐は持たない。
 */
const fixture = vi.hoisted(() => ({ submit: vi.fn() }))

beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

function openCreate() {
  render(<ProjectFormDialog open project={null} onSubmit={fixture.submit} onCancel={() => undefined} />)
}

describe('プロジェクトを作る V8（W7Z57）', () => {
  it('名前が空でも押せ、入力欄を知らせてから正しい名前で保存する', () => {
    openCreate()
    expect(document.querySelector('[data-design-node="W7Z57"]')).toBeTruthy()
    const create = screen.getByRole('button', { name: '＋ 作って開く' }) as HTMLButtonElement
    expect(create.disabled).toBe(false)
    fireEvent.click(create)
    expect(fixture.submit).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'プロジェクト名' }).getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('保存できません。赤い枠の欄を確認してください。')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('例：春の感謝祭 2周年'), { target: { value: '秋の企画' } })
    expect(create.disabled).toBe(false)
    fireEvent.click(create)
    expect(fixture.submit).toHaveBeenCalledWith({ name: '秋の企画', description: '' })
  })
})
