// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Button from './button'
import FolderPanel from './folder-panel'
import IconButton from './icon-button'
import { permissionLockControlClass } from './permission-lock-tip'
import { RowMenu, RowQuickAction } from './row-actions'

afterEach(cleanup)

const REASON = '閲覧のみのため変更できません'

describe('Button と permission-lock-tip の共通化', () => {
  it('Button の権限ロックは focus 後の scroll・hover・touch・aria-describedby 結合・count・busy・href 除去を保つ', async () => {
    const click = vi.fn()
    const focus = vi.fn()
    const { rerender } = render(
      <>
        <p id="extra-desc">補助の説明</p>
        <Button
          href="/settings"
          external
          lockedReason={REASON}
          aria-describedby="extra-desc"
          count={3}
          onClick={click}
          onFocus={focus}
        >
          設定を変える
        </Button>
      </>,
    )

    const button = screen.getByRole('button', { name: '設定を変える 3件の条件' }) as HTMLButtonElement
    expect(screen.queryByRole('link')).toBeNull()
    expect(button.hasAttribute('href')).toBe(false)
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.hasAttribute('data-permission-locked')).toBe(true)
    expect(button.hasAttribute('data-no-name-tip')).toBe(true)
    expect(screen.getByLabelText('3件の条件').textContent).toBe('3')

    const ids = (button.getAttribute('aria-describedby') ?? '').split(' ')
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe('extra-desc')
    expect(document.getElementById(ids[1])?.textContent).toBe(REASON)

    // hover で表示・非表示
    fireEvent.pointerEnter(button, { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip').textContent).toBe(REASON)
    fireEvent.pointerLeave(button, { pointerType: 'mouse' })
    expect(screen.queryByRole('tooltip')).toBeNull()

    // focus 後の scroll で消えても次フレームで描き直す
    act(() => button.focus())
    expect(focus).toHaveBeenCalledTimes(1)
    fireEvent.scroll(window)
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe(REASON))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.blur(button)

    // touch で表示し、クリックを止める
    fireEvent.pointerDown(button, { pointerType: 'touch' })
    expect(screen.getByRole('tooltip').textContent).toBe(REASON)
    fireEvent.click(button)
    expect(click).not.toHaveBeenCalled()

    // busy と併用しても焦点を保ち、aria-busy を出す
    rerender(
      <>
        <p id="extra-desc">補助の説明</p>
        <Button busy lockedReason={REASON} aria-describedby="extra-desc" count={3}>
          設定を変える
        </Button>
      </>,
    )
    const busyButton = screen.getByRole('button') as HTMLButtonElement
    expect(busyButton.disabled).toBe(false)
    expect(busyButton.getAttribute('aria-busy')).toBe('true')

    // 一度ロックが外れてから再ロックされても、古い吹き出しが出たままにならない
    rerender(<Button>設定を変える</Button>)
    expect(screen.queryByRole('tooltip')).toBeNull()
    rerender(<Button lockedReason={REASON}>設定を変える</Button>)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('IconButton・RowQuickAction・RowMenu・FolderPanel はロック時だけ共通の権限灰色クラスを付ける', () => {
    const { rerender } = render(
      <>
        <IconButton aria-label="印の操作" lockedReason={REASON}>
          <span>印</span>
        </IconButton>
        <RowQuickAction label="配る" ariaLabel="項目を配る" lockedReason={REASON} />
        <RowMenu label="行の操作" items={[]} lockedReason={REASON} />
        <FolderPanel
          rows={[{ id: 'all', label: 'すべて', kind: 'all', count: 1 }]}
          activeId="all"
          onSelect={() => {}}
          addFolderLabel="フォルダを追加する"
          addFolderLockedReason={REASON}
        />
      </>,
    )

    expect(permissionLockControlClass).toBeTruthy()
    for (const name of ['印の操作', '項目を配る', '行の操作', 'フォルダを追加する']) {
      const button = screen.getByRole('button', { name })
      expect(button.hasAttribute('data-permission-locked')).toBe(true)
      expect(button.className.split(/\s+/)).toContain(permissionLockControlClass)
    }

    rerender(
      <>
        <IconButton aria-label="印の操作">
          <span>印</span>
        </IconButton>
        <RowQuickAction label="配る" ariaLabel="項目を配る" />
        <RowMenu label="行の操作" items={[]} />
        <FolderPanel
          rows={[{ id: 'all', label: 'すべて', kind: 'all', count: 1 }]}
          activeId="all"
          onSelect={() => {}}
          addFolderLabel="フォルダを追加する"
          onAddFolder={() => {}}
        />
      </>,
    )

    for (const name of ['印の操作', '項目を配る', '行の操作', 'フォルダを追加する']) {
      const button = screen.getByRole('button', { name })
      expect(button.hasAttribute('data-permission-locked')).toBe(false)
      expect(button.className.split(/\s+/)).not.toContain(permissionLockControlClass)
    }
  })
})
