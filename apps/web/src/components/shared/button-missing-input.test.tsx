// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Button from './button'
import Dialog, { DialogActions } from './dialog'
import StickyBar from './sticky-bar'

afterEach(cleanup)

/* 入力不足の「押せる保存」（missingInput）は渡した画面だけに効く。渡さない画面の押せない形と理由の1行は変えない。 */
it('missingInput を渡さない時は、押せない形と理由の1行が今までと同じ', () => {
  const view = render(<Button variant="primary" disabled disabledReason="テンプレート名を入力してください。">保存して公開</Button>)
  const before = view.container.innerHTML
  view.rerender(<Button variant="primary" disabled disabledReason="テンプレート名を入力してください。" missingInput={undefined}>保存して公開</Button>)
  expect(view.container.innerHTML).toBe(before)
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('テンプレート名を入力してください。')
})

/*
 * 押し下げで欄の焦点を外すと、欄の赤字（焦点が外れた時に出す）が先に出て下の帯がずれ、離した所がボタンの外になって押しが消える。
 * 入力不足の間だけ押し下げの既定の動き（焦点の移動）を止める。そろった後・押せない形・渡さない画面は今までどおり。
 */
it('入力不足の押せる保存は、押し下げで打っている欄の焦点を外さない（欄の赤字でボタンがずれて押しが消えるのを防ぐ）', () => {
  const save = vi.fn(), check = vi.fn(), ownMouseDown = vi.fn()
  const view = render(<><input aria-label="テンプレート名" /><Button variant="primary" onClick={save} onMouseDown={ownMouseDown} missingInput={{ reason: 'テンプレート名を入れてください。', onPress: check }}>保存して公開</Button></>)
  const button = screen.getByRole('button', { name: '保存して公開' })
  /* fireEvent は既定の動きを止められた時に false を返す。 */
  expect(fireEvent.mouseDown(button)).toBe(false)
  expect(ownMouseDown).toHaveBeenCalledOnce()
  fireEvent.click(button)
  expect(check).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  /* そろった後は普通のボタン（押し下げの既定の動きは止めない）。 */
  view.rerender(<><input aria-label="テンプレート名" /><Button variant="primary" onClick={save} onMouseDown={ownMouseDown} missingInput={{ reason: null, onPress: check }}>保存して公開</Button></>)
  expect(fireEvent.mouseDown(button)).toBe(true)
  /* 押せない形（保存中など）と、missingInput を渡さないボタンも今までどおり。 */
  view.rerender(<Button variant="primary" busy onClick={save} missingInput={{ reason: 'テンプレート名を入れてください。', onPress: check }}>保存して公開</Button>)
  expect(fireEvent.mouseDown(screen.getByRole('button'))).toBe(true)
  view.rerender(<Button variant="primary" onClick={save}>保存して公開</Button>)
  expect(fireEvent.mouseDown(screen.getByRole('button'))).toBe(true)
})

it('入力が足りない間も押せる形で置き、押すと保存を呼ばずに欄の検査と「保存できません」の1行を出す', () => {
  const save = vi.fn(), check = vi.fn()
  const view = render(<Button variant="primary" onClick={save} missingInput={{ reason: 'テンプレート名・画像を入れてください。', onPress: check }}>保存して公開</Button>)
  const button = screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
  expect(button.disabled).toBe(false)
  expect(button.getAttribute('aria-disabled')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled()
  expect(check).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toBe('保存できません。テンプレート名・画像を入れてください。')
  expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
  /* 入れた分だけ1行が減り、全部そろうと消えて、次は保存を呼ぶ。 */
  view.rerender(<Button variant="primary" onClick={save} missingInput={{ reason: '画像を入れてください。', onPress: check }}>保存して公開</Button>)
  expect(screen.getByRole('alert').textContent).toBe('保存できません。画像を入れてください。')
  view.rerender(<Button variant="primary" onClick={save} missingInput={{ reason: null, onPress: check }}>保存して公開</Button>)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(button.hasAttribute('aria-describedby')).toBe(false)
  fireEvent.click(button)
  expect(save).toHaveBeenCalledOnce()
  expect(check).toHaveBeenCalledOnce()
  /* もう一度空にしても、押すまでは1行を出さない。 */
  view.rerender(<Button variant="primary" onClick={save} missingInput={{ reason: '画像を入れてください。', onPress: check }}>保存して公開</Button>)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('権限・処理中・ほかの押せない理由は入力不足より先に効き、欄の検査も1行も出さない', () => {
  const save = vi.fn(), check = vi.fn()
  const missing = { reason: 'シナリオ名を入力してください。', onPress: check }
  const view = render(<Button variant="primary" onClick={save} lockedReason="管理者に頼んでください。" missingInput={missing}>この方式で保存する</Button>)
  const button = screen.getByRole('button') as HTMLButtonElement
  expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(button)
  view.rerender(<Button variant="primary" onClick={save} busy missingInput={missing}>この方式で保存する</Button>)
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  view.rerender(<Button variant="primary" onClick={save} disabled disabledReason="読み込み中です。" missingInput={missing}>この方式で保存する</Button>)
  expect(button.disabled).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('読み込み中です。')
  fireEvent.click(button)
  expect(save).not.toHaveBeenCalled()
  expect(check).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('ページの下の帯でも押せる形のまま、押した後の1行を操作の次の行に出す', () => {
  const save = vi.fn(), check = vi.fn()
  render(<StickyBar actions={<><Button>キャンセル</Button><Button variant="primary" onClick={save} missingInput={{ reason: 'テンプレート名・本文を入れてください。', onPress: check }}>保存して公開</Button></>} />)
  const button = screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
  expect(button.disabled).toBe(false)
  expect(button.getAttribute('aria-description')).toBeNull()
  fireEvent.click(button)
  const line = screen.getByRole('alert')
  expect(line.textContent).toBe('保存できません。テンプレート名・本文を入れてください。')
  expect(line.hasAttribute('data-missing-input')).toBe(true)
  expect(line.closest('[data-sticky-actions]')).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
  expect(check).toHaveBeenCalledOnce()
})

it('同じ画面の押せる保存を続けて押しても「保存できません」は最後に押した方の1行だけ', () => {
  const draft = vi.fn(), save = vi.fn(), check = vi.fn()
  const missing = { reason: 'シナリオ名を入力してください。', onPress: check }
  render(<StickyBar actions={<><Button onClick={draft} missingInput={missing}>あとで決める（下書きとして保存）</Button><Button variant="primary" onClick={save} missingInput={missing}>この方式で保存する</Button></>} />)
  fireEvent.click(screen.getByRole('button', { name: 'あとで決める（下書きとして保存）' }))
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'この方式で保存する' }))
  const lines = screen.getAllByRole('alert')
  expect(lines).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'この方式で保存する' }).getAttribute('aria-describedby')).toBe(lines[0].id)
  expect(screen.getByRole('button', { name: 'あとで決める（下書きとして保存）' }).hasAttribute('aria-describedby')).toBe(false)
  expect(check).toHaveBeenCalledTimes(2)
  expect(draft).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled()
})

/* 故障検出：フォームの中の送信ボタン（type=submit）でも、入力不足の間は本物のクリックで送信しない。 */
it('フォームの送信ボタンでも、入力不足の押せる保存は本物のクリックでフォームを送信しない', () => {
  const submitted = vi.fn(), save = vi.fn(), check = vi.fn()
  const form = (reason: string | null) => (
    <form onSubmit={(event) => { event.preventDefault(); submitted() }}>
      <input aria-label="名前" />
      <Button type="submit" variant="primary" onClick={save} missingInput={{ reason, onPress: check }}>保存して公開</Button>
    </form>
  )
  const view = render(form('テンプレート名を入れてください。'))
  const button = screen.getByRole('button', { name: '保存して公開' }) as HTMLButtonElement
  act(() => { button.click() })
  expect(check).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  expect(submitted).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toBe('保存できません。テンプレート名を入れてください。')
  /* 対照：入力がそろえば同じ本物のクリックで送信が起きる（この試験が送信を見分けられることの確かめ）。 */
  view.rerender(form(null))
  act(() => { button.click() })
  expect(save).toHaveBeenCalledOnce()
  expect(submitted).toHaveBeenCalledOnce()
})

it('Dialog の confirmMissingInput と DialogActions の両方で、中央のボタン列に閉じ込めずフッター全幅の段に出し、権限・busy・無効理由を保つ', () => {
  const confirm = vi.fn(), check = vi.fn(), cancel = vi.fn()
  const view = render(
    <Dialog open modal={false} title="予約を入れる" onCancel={cancel} onConfirm={confirm} confirmLabel="予約を入れる" footerLead="ステップ 1" confirmMissingInput={{ reason: 'お名前を入れてください。', onPress: check }} />,
  )
  const submit = screen.getByRole('button', { name: '予約を入れる' }) as HTMLButtonElement
  fireEvent.click(submit)
  expect(confirm).not.toHaveBeenCalled()
  expect(check).toHaveBeenCalledTimes(1)
  const dialogAlert = screen.getByRole('alert')
  expect(dialogAlert.textContent).toBe('保存できません。お名前を入れてください。')
  expect(dialogAlert.parentElement?.hasAttribute('data-dialog-actions')).toBe(true)
  expect(submit.parentElement?.contains(dialogAlert)).toBe(false)
  expect(submit.getAttribute('aria-describedby')).toBe(dialogAlert.id)

  /* 権限ロック・処理中・ほかの押せない理由は confirmMissingInput より先に効く。 */
  view.rerender(<Dialog open modal={false} title="予約を入れる" onCancel={cancel} onConfirm={confirm} confirmLabel="予約を入れる" confirmLockedReason="権限がありません。" confirmMissingInput={{ reason: 'お名前を入れてください。', onPress: check }} />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button', { name: '予約を入れる' }).getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: '予約を入れる' }))
  expect(check).toHaveBeenCalledTimes(1)

  view.rerender(<Dialog open modal={false} title="予約を入れる" onCancel={cancel} onConfirm={confirm} confirmLabel="予約を入れる" busy confirmMissingInput={{ reason: 'お名前を入れてください。', onPress: check }} />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect((screen.getByRole('button', { name: '処理中…' }) as HTMLButtonElement).disabled).toBe(true)

  view.rerender(<Dialog open modal={false} title="予約を入れる" onCancel={cancel} onConfirm={confirm} confirmLabel="予約を入れる" confirmDisabled confirmDisabledReason="この曜日は休みです。" confirmMissingInput={{ reason: 'お名前を入れてください。', onPress: check }} />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('この曜日は休みです。')

  /* DialogActions（leadingAction あり）でも同じく中央列の外・フッター全幅の段へ出す。 */
  const upload = vi.fn(), checkFiles = vi.fn()
  view.rerender(
    <Dialog open modal={false} title="ファイルを入れる" onCancel={cancel} footer={
      <DialogActions leadingAction={<span>0件を選択中</span>}>
        <Button variant="primary" onClick={upload} missingInput={{ reason: 'ファイルを入れてください。', onPress: checkFiles }}>0件を登録する</Button>
      </DialogActions>
    } />,
  )
  const uploadBtn = screen.getByRole('button', { name: '0件を登録する' })
  fireEvent.click(uploadBtn)
  expect(upload).not.toHaveBeenCalled()
  expect(checkFiles).toHaveBeenCalledOnce()
  const actionsAlert = screen.getByRole('alert')
  expect(actionsAlert.textContent).toBe('保存できません。ファイルを入れてください。')
  expect(actionsAlert.parentElement?.hasAttribute('data-dialog-actions')).toBe(true)
  expect(uploadBtn.parentElement?.contains(actionsAlert)).toBe(false)
  expect(uploadBtn.getAttribute('aria-describedby')).toBe(actionsAlert.id)
})

/* 押すボタンが保存でない窓は、頭の言葉（prefix）を渡す。未指定は「保存できません。」のまま。読み上げは同じ1行を指す。 */
it('missingInput の prefix を渡したボタンは、その頭の言葉で1行を出し、渡さないボタンは「保存できません。」のまま', () => {
  const view = render(<Button variant="primary" missingInput={{ reason: '失効させるカードを選んでください。', prefix: '失効できません。', onPress: vi.fn() }}>失効させる</Button>)
  const button = screen.getByRole('button', { name: '失効させる' })
  fireEvent.click(button)
  const line = screen.getByRole('alert')
  expect(line.textContent).toBe('失効できません。失効させるカードを選んでください。')
  expect(button.getAttribute('aria-describedby')).toBe(line.id)
  view.unmount()
  render(<Button variant="primary" missingInput={{ reason: 'お名前を入れてください。', onPress: vi.fn() }}>保存</Button>)
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  expect(screen.getByRole('alert').textContent).toBe('保存できません。お名前を入れてください。')
})

it('Dialog の confirmMissingInput の prefix はフッター全幅の1行と読み上げに渡り、渡さない窓は「保存できません。」のまま', () => {
  const view = render(<Dialog open modal={false} title="旧特典を決める" onCancel={vi.fn()} onConfirm={vi.fn()} confirmLabel="決める" confirmMissingInput={{ reason: '旧特典を選んでください。', prefix: '決められません。', onPress: vi.fn() }} />)
  const submit = screen.getByRole('button', { name: '決める' })
  fireEvent.click(submit)
  const line = screen.getByRole('alert')
  expect(line.textContent).toBe('決められません。旧特典を選んでください。')
  expect(line.parentElement?.hasAttribute('data-dialog-actions')).toBe(true)
  expect(submit.getAttribute('aria-describedby')).toBe(line.id)
  view.unmount()
  render(<Dialog open modal={false} title="予約を入れる" onCancel={vi.fn()} onConfirm={vi.fn()} confirmLabel="予約を入れる" confirmMissingInput={{ reason: 'お名前を入れてください。', onPress: vi.fn() }} />)
  fireEvent.click(screen.getByRole('button', { name: '予約を入れる' }))
  expect(screen.getByRole('alert').textContent).toBe('保存できません。お名前を入れてください。')
})
