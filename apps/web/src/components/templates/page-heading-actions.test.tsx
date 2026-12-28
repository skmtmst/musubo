// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Button, { CsvActionButton } from '@/components/shared/button'
import CopyTextButton from '@/components/shared/copy-text-button'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import { PageHeading } from './page-frame'
import { CreatePage } from './create-page'
import { RowMenu } from '@/components/shared/row-actions'
import { useEffect, useState } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

afterEach(cleanup)

it('題の右に主操作と文字の副操作を1つ置き、残りの操作をメニューから実行する', async () => {
  const extra = vi.fn()
  const { container } = render(<PageHeading title="テスト" actions={<>
    <Button>CSVで書き出す</Button>
    <Button variant="primary">作る</Button>
    <Button onClick={extra}>複製する</Button>
  </>} />)
  expect(screen.getByRole('button', { name: 'CSVで書き出す' }).getAttribute('data-variant')).toBe('text')
  expect(screen.getByRole('button', { name: '作る' }).getAttribute('data-variant')).toBe('primary')
  expect(screen.queryByRole('button', { name: '複製する' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'その他の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '複製する' }))
  expect(extra).toHaveBeenCalledOnce()
  await waitFor(() => expect(container.querySelector('[data-page-heading-actions] [aria-expanded="true"]')).toBeNull())
})

it('権限付きの主操作も副操作の右に置き、権限が無ければ実行しない', () => {
  const create = vi.fn()
  const { container } = render(<PageHeading title="一覧" actions={<><PermissionGatedButton allowed={false} variant="primary" onClick={create}>作る</PermissionGatedButton><Button>CSVで書き出す</Button></>} />)
  const controls = [...container.querySelectorAll('[data-page-heading-actions] button')]
  expect(controls.map(button => button.textContent)).toEqual(['CSVで書き出す', '作る'])
  fireEvent.click(controls[1])
  expect(create).not.toHaveBeenCalled()
})

it('属性付きの包みの非表示・操作・読み上げを保つ', () => {
  const click = vi.fn()
  render(<PageHeading title="テスト" actions={<><span hidden><Button variant="primary">秘密の操作</Button></span><div role="group" aria-label="まとめ" onClick={click}><Button>読む</Button></div></>} />)
  expect(screen.queryByRole('button', { name: '秘密の操作' })).toBeNull()
  expect(screen.getByRole('group', { name: 'まとめ' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '読む' }))
  expect(click).toHaveBeenCalledOnce()
})

it('帯の非同期保存は二重実行を防ぎ、失敗を表示して再試行できる', async () => {
  let fail!: (reason: Error) => void
  const save = vi.fn(() => new Promise<void>((_, reject) => { fail = reject }))
  render(<CreatePage title="作る" dirty={false} footerActions={<><Button>キャンセル</Button><Button onClick={save}>下書きを保存</Button><Button variant="primary">保存する</Button></>}>本文</CreatePage>)
  const item = screen.getByRole('button', { name: '下書きを保存' })
  fireEvent.click(item); fireEvent.click(item)
  expect(save).toHaveBeenCalledOnce()
  await act(async () => { fail(new Error('保存に失敗')) })
  expect(await screen.findByRole('alert')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '下書きを保存' }))
  expect(save).toHaveBeenCalledTimes(2)
  await act(async () => { fail(new Error('保存に失敗')) })
})

it('既存のメニューの開閉制御とラベル、危険な操作の色を保つ', async () => {
  const change = vi.fn()
  function Fixture() {
    const [open, setOpen] = useState(false)
    return <PageHeading title="テスト" actions={<><Button>読む</Button><Button variant="primary">作る</Button><Button variant="danger">削除する</Button><RowMenu label="固有の操作" open={open} onOpenChange={value => { change(value); setOpen(value) }} items={[{ id: 'existing', label: '履歴を見る', onSelect() {} }]} /></>} />
  }
  render(<Fixture />)
  fireEvent.click(screen.getByRole('button', { name: '固有の操作' }))
  expect(change).toHaveBeenCalledWith(true)
  expect(await screen.findByRole('menuitem', { name: '履歴を見る' })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: '削除する' }).className).toContain('textDanger')
})

it('非表示の主操作を数えず、非同期成功後は自分のメニューへ焦点を戻す', async () => {
  let finish!: () => void
  const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const { container } = render(<PageHeading title="テスト" actions={<><Button variant="primary" hidden>隠れた作成</Button><Button variant="primary">作る</Button><Button>読む</Button><Button onClick={save}>下書きを保存</Button><Button hidden>隠れた補助</Button></>} />)
  expect(screen.getByRole('button', { name: '作る' })).toBeTruthy()
  const trigger = screen.getByRole('button', { name: 'その他の操作' })
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('menuitem', { name: '下書きを保存' }))
  expect(screen.queryByRole('menuitem', { name: '隠れた補助' })).toBeNull()
  await act(async () => { finish() })
  await waitFor(() => expect(container.querySelector('[aria-expanded="true"]')).toBeNull())
  expect(document.activeElement).toBe(trigger)
})

it('作成の保存帯は取消と下書きと保存を保ち、無効条件も守る', async () => {
  const draft = vi.fn(), save = vi.fn(), cancel = vi.fn()
  const { container } = render(<CreatePage title="作る" footerActions={<>
    <Button onClick={cancel}>キャンセル</Button><Button onClick={draft} disabled>下書きを保存</Button><Button variant="primary" onClick={save}>保存する</Button>
  </>}><label>名前<input /></label></CreatePage>)
  expect(container.querySelector('[data-sticky-actions]')?.textContent).toBe('キャンセル下書きを保存保存する')
  const item = screen.getByRole('button', { name: '下書きを保存' })
  expect((item as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(item)
  expect(draft).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  expect(save).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
  expect(cancel).toHaveBeenCalledOnce()
})

it('移した入力不足の操作は名前・説明・titleを保ち、解除後にだけ実行する', async () => {
  const save = vi.fn()
  function Fixture() {
    const [name, setName] = useState('')
    return <CreatePage title="作る" footerActions={<>
      <Button>キャンセル</Button>
      <Button disabled={!name} disabledReason={!name ? '名前を入れてください' : undefined} title={!name ? '名前が必要です' : undefined} onClick={save}>下書きを保存</Button>
      <Button variant="primary">保存する</Button>
    </>}><label>名前<input value={name} onChange={event => setName(event.target.value)} /></label></CreatePage>
  }
  render(<Fixture />)
  const item = screen.getByRole('button', { name: '下書きを保存', exact: true }) as HTMLButtonElement
  expect(item.disabled).toBe(true)
  expect(item.title).toBe('名前が必要です')
  expect(item.getAttribute('aria-description')).toBe('名前を入れてください')
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByText('名前を入れてください')).toBeNull()
  expect(item.hasAttribute('data-permission-locked')).toBe(false)
  fireEvent.click(item)
  expect(save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '会員' } })
  const enabled = screen.getByRole('button', { name: '下書きを保存' }) as HTMLButtonElement
  expect(enabled.disabled).toBe(false)
  expect(enabled.title).toBe('')
  expect(enabled.hasAttribute('aria-description')).toBe(false)
  fireEvent.click(enabled)
  expect(save).toHaveBeenCalledOnce()
})

it('移した権限の操作は焦点と説明を保ち、hrefと内部操作を起動しない', async () => {
  const select = vi.fn()
  render(<CreatePage title="作る" footerActions={<>
    <Button>キャンセル</Button>
    <Button href="/tags/new" lockedReason="管理者に頼んでください" aria-label="別の下書きを保存" onClick={select}>下書きを保存</Button>
    <Button variant="primary">保存する</Button>
  </>}>本文</CreatePage>)
  const item = screen.getByRole('button', { name: '別の下書きを保存' }) as HTMLButtonElement
  expect(item.disabled).toBe(false)
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.hasAttribute('href')).toBe(false)
  expect(item.querySelector('button,a')).toBeNull()
  const reason = document.getElementById(item.getAttribute('aria-describedby')!)!
  expect(reason.textContent).toBe('管理者に頼んでください')
  expect(reason.hidden).toBe(true)
  act(() => item.focus())
  expect(document.activeElement).toBe(item)
  expect(screen.getByRole('tooltip').textContent).toBe('管理者に頼んでください')
  for (const key of ['Enter', ' ']) expect(fireEvent.keyDown(item, { key })).toBe(false)
  fireEvent.click(item)
  expect(select).not.toHaveBeenCalled()
})

it('その他の操作は通常色で、危険な操作だけ危険色を使う', async () => {
  render(<PageHeading title="一覧" actions={<><Button>読む</Button><Button variant="primary">作る</Button><Button textTone="accent">表示を変える</Button><Button variant="danger">削除する</Button></>} />)
  fireEvent.click(screen.getByRole('button', { name: 'その他の操作' }))
  expect((await screen.findByRole('menuitem', { name: '表示を変える' })).className).toContain('textInk')
  expect(screen.getByRole('menuitem', { name: '削除する' }).className).toContain('textDanger')
})


it('見出しのCSVを文字の副操作にそろえ、本文のCSVと書き出す動きは保つ', () => {
  const exportCsv = vi.fn()
  render(<><PageHeading title="記録" actions={<CsvActionButton onClick={exportCsv} />} /><CsvActionButton aria-label="本文のCSV" /></>)
  const csv = screen.getByRole('button', { name: 'CSVで書き出す', exact: true })
  expect(csv.getAttribute('data-variant')).toBe('text')
  expect(screen.getByRole('button', { name: '本文のCSV' }).getAttribute('data-variant')).toBe('secondary')
  fireEvent.click(csv)
  expect(exportCsv).toHaveBeenCalledOnce()
})

it('見出しのコピーを文字の副操作にそろえ、写す値と成功の表示を保つ', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  render(<PageHeading title="詳細" actions={<CopyTextButton variant="secondary" value="https://example.test/ref/one" label="URLをコピー" aria-label="URLをコピー" />} />)
  const copy = screen.getByRole('button', { name: 'URLをコピー', exact: true })
  expect(copy.getAttribute('data-variant')).toBe('text')
  fireEvent.click(copy)
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://example.test/ref/one'))
  expect(await screen.findByText('コピーしました')).toBeTruthy()
})

it('コピーがその他の操作に入っても、取得中は二重に写さず成功後にメニューを閉じる', async () => {
  let finish!: (value: string) => void
  const getValue = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  render(<PageHeading title="詳細" actions={<><Button>QRコードを表示</Button><CopyTextButton variant="secondary" getValue={getValue} label="URLをコピー" aria-label="URLをコピー" /><Button variant="primary">保存する</Button></>} />)
  expect(screen.queryByRole('button', { name: 'URLをコピー', exact: true })).toBeNull()
  const trigger = screen.getByRole('button', { name: 'その他の操作' })
  fireEvent.click(trigger)
  const copy = await screen.findByRole('menuitem', { name: 'URLをコピー' })
  fireEvent.click(copy); fireEvent.click(copy)
  expect(getValue).toHaveBeenCalledOnce()
  expect(writeText).not.toHaveBeenCalled()
  await act(async () => { finish('https://example.test/ref/two') })
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://example.test/ref/two'))
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'URLをコピー' })).toBeNull())
  expect(document.activeElement).toBe(trigger)
})

it('見出しのCSVの権限とコピーの無効条件を、文字の副操作でも保つ', () => {
  const exportCsv = vi.fn(), writeText = vi.fn()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const { rerender } = render(<PageHeading title="記録" actions={<CsvActionButton lockedReason="管理者に頼んでください" onClick={exportCsv} />} />)
  const csv = screen.getByRole('button', { name: 'CSVで書き出す' })
  expect(csv.getAttribute('data-variant')).toBe('text')
  expect(csv.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(csv); expect(exportCsv).not.toHaveBeenCalled()
  rerender(<PageHeading title="記録" actions={<CopyTextButton disabled value="secret" variant="secondary" aria-label="記録をコピー" />} />)
  const copy = screen.getByRole('button', { name: '記録をコピー' }) as HTMLButtonElement
  expect(copy.getAttribute('data-variant')).toBe('text')
  expect(copy.disabled).toBe(true)
  fireEvent.click(copy); expect(writeText).not.toHaveBeenCalled()
})


it('その他の操作のコピーが失敗した時はメニューに全文と失敗の案内を残す', async () => {
  const writeText = vi.fn().mockRejectedValue(new Error('clipboard denied'))
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  render(<PageHeading title="詳細" actions={<><Button>QRコードを表示</Button><CopyTextButton value="https://example.test/ref/fallback" aria-label="URLをコピー" /></>} />)
  const trigger = screen.getByRole('button', { name: 'その他の操作' })
  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('menuitem', { name: 'URLをコピー' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect((screen.getByRole('textbox', { name: 'URLをコピー' }) as HTMLInputElement).value).toBe('https://example.test/ref/fallback')
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(writeText).toHaveBeenCalledOnce()
})

it('メニューへ移した押せる保存（保存して続けて作る）は、入力不足で押すとメニューを閉じて下の操作帯に1行だけ出し、メニュー内に通知を残さない', async () => {
  const save = vi.fn(), another = vi.fn()
  function Fixture() {
    const [name, setName] = useState('')
    const [invalid, setInvalid] = useState(false)
    const missing = {
      reason: name.trim() ? null : 'タグ名を入れてください。',
      onPress: () => {
        setInvalid(true)
        document.getElementById('fixture-tag-name')?.focus()
      },
    }
    return (
      <CreatePage
        title="タグのひな形を作る"
        dirty={false}
        footerActions={
          <>
            <Button>キャンセル</Button>
            <Button missingInput={missing} onClick={another}>保存して続けて作る</Button>
            <Button variant="primary" missingInput={missing} onClick={save}>保存する</Button>
          </>
        }
      >
        <label htmlFor="fixture-tag-name">タグ名</label>
        <input id="fixture-tag-name" aria-invalid={invalid || undefined} value={name} onChange={event => { setName(event.target.value); setInvalid(false) }} />
      </CreatePage>
    )
  }
  const { container } = render(<Fixture />)
  const trigger = screen.getByRole('button', { name: '作成・編集のその他の操作' })
  fireEvent.click(trigger)
  const item = await screen.findByRole('menuitem', { name: '保存して続けて作る' })
  fireEvent.click(item)
  expect(another).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  expect(trigger.getAttribute('aria-expanded')).not.toBe('true')
  expect(document.querySelector('[role="menu"]:not([data-closing])')).toBeNull()
  const alerts = screen.getAllByRole('alert')
  expect(alerts).toHaveLength(1)
  expect(alerts[0].textContent).toBe('保存できません。タグ名を入れてください。')
  expect(container.querySelector('[data-sticky-actions]')?.contains(alerts[0])).toBe(true)
  expect(document.activeElement).toBe(screen.getByLabelText('タグ名'))
  expect(screen.getByLabelText('タグ名').getAttribute('aria-invalid')).toBe('true')

  /* メニューが閉じたまま入力すると操作帯の1行も消え、その後にメニューから押せば本来の保存を実行する。 */
  fireEvent.change(screen.getByLabelText('タグ名'), { target: { value: '定期購入' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(trigger)
  const readyItem = await screen.findByRole('menuitem', { name: '保存して続けて作る' })
  expect(readyItem.hasAttribute('aria-describedby')).toBe(false)
  fireEvent.click(readyItem)
  expect(another).toHaveBeenCalledOnce()
})

it('下部操作帯が false → true → false と切り替わっても本文を再マウントせず、入力値と焦点を保つ', () => {
  let mountCount = 0
  function ChildForm() {
    const [draft, setDraft] = useState('')
    useEffect(() => {
      mountCount += 1
    }, [])
    return (
      <label>
        下書き入力
        <input value={draft} onChange={event => setDraft(event.target.value)} />
      </label>
    )
  }

  const footer = (
    <>
      <Button>キャンセル</Button>
      <Button variant="primary">保存する</Button>
    </>
  )

  const { rerender } = render(
    <CreatePage title="設定" dirty={false} footerActions={null}>
      <ChildForm />
    </CreatePage>,
  )

  expect(mountCount).toBe(1)
  const input = screen.getByRole('textbox', { name: '下書き入力' }) as HTMLInputElement
  act(() => input.focus())
  fireEvent.change(input, { target: { value: '編集途中の下書き' } })
  expect(input.value).toBe('編集途中の下書き')
  expect(document.activeElement).toBe(input)

  rerender(
    <CreatePage title="設定" dirty={false} footerActions={footer}>
      <ChildForm />
    </CreatePage>,
  )
  expect(mountCount).toBe(1)
  expect(screen.getByRole('textbox', { name: '下書き入力' })).toBe(input)
  expect(input.value).toBe('編集途中の下書き')
  expect(document.activeElement).toBe(input)
  expect(screen.getByRole('button', { name: '保存する' })).toBeTruthy()

  rerender(
    <CreatePage title="設定" dirty={false} footerActions={null}>
      <ChildForm />
    </CreatePage>,
  )
  expect(mountCount).toBe(1)
  expect(screen.getByRole('textbox', { name: '下書き入力' })).toBe(input)
  expect(input.value).toBe('編集途中の下書き')
  expect(document.activeElement).toBe(input)
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
})

it('下部操作帯が無いときは見出しの入力不足ボタンを未描画の操作帯へ吸収せず、帯が消えたら古い通知も消す', () => {
  const onHeadingMissing = vi.fn()
  const onFooterMissing = vi.fn()
  const headingButton = (
    <Button variant="primary" missingInput={{ reason: '名前を入れてください。', onPress: onHeadingMissing }}>
      公開する
    </Button>
  )
  const footerButton = (
    <Button variant="primary" missingInput={{ reason: 'タグ名を入れてください。', onPress: onFooterMissing }}>
      保存する
    </Button>
  )

  const { container, rerender } = render(
    <CreatePage title="設定" dirty={false} actions={headingButton} footerActions={null}>
      <label>名前<input /></label>
    </CreatePage>,
  )

  fireEvent.click(screen.getByRole('button', { name: '公開する' }))
  expect(onHeadingMissing).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toBe('保存できません。名前を入れてください。')

  rerender(
    <CreatePage title="設定" dirty={false} footerActions={footerButton}>
      <label>名前<input /></label>
    </CreatePage>,
  )
  fireEvent.click(screen.getByRole('button', { name: '保存する' }))
  expect(onFooterMissing).toHaveBeenCalledOnce()
  const footerAlert = screen.getByRole('alert')
  expect(footerAlert.textContent).toBe('保存できません。タグ名を入れてください。')
  expect(container.querySelector('[data-sticky-actions]')?.contains(footerAlert)).toBe(true)

  rerender(
    <CreatePage title="設定" dirty={false} footerActions={null}>
      <label>名前<input /></label>
    </CreatePage>,
  )
  expect(screen.queryByRole('alert')).toBeNull()

  rerender(
    <CreatePage title="設定" dirty={false} footerActions={footerButton}>
      <label>名前<input /></label>
    </CreatePage>,
  )
  expect(screen.queryByRole('alert')).toBeNull()
})

it('クラス名だけの包みに収めた単一の副操作と主操作も、文字の副操作と主操作にそろえる', () => {
  const reorder = vi.fn()
  render(
    <PageHeading
      title="アカウント"
      actions={
        <div className="head-actions-wrap">
          <Button variant="secondary" onClick={reorder}>並び順と親子を変更する</Button>
          <Button variant="primary" href="/accounts/new">LINEアカウントを登録</Button>
        </div>
      }
    />,
  )
  const secondary = screen.getByRole('button', { name: '並び順と親子を変更する' })
  expect(secondary.getAttribute('data-variant')).toBe('text')
  expect(screen.getByRole('link', { name: 'LINEアカウントを登録' }).getAttribute('data-variant')).toBe('primary')
  expect(screen.queryByRole('button', { name: 'その他の操作' })).toBeNull()
  fireEvent.click(secondary)
  expect(reorder).toHaveBeenCalledOnce()
})

it('子コンポーネント内のCSV操作も、見出しでは文字の副操作になりボタン並び指定では副ボタンを保つ', () => {
  function NestedCsvAction() {
    return (
      <span className="csv-wrap">
        <CsvActionButton onClick={() => undefined}>CSVで書き出す</CsvActionButton>
      </span>
    )
  }
  const { rerender } = render(<PageHeading title="会員一覧" actions={<NestedCsvAction />} />)
  expect(screen.getByRole('button', { name: 'CSVで書き出す' }).getAttribute('data-variant')).toBe('text')

  rerender(<PageHeading title="友だち" actionsPresentation="buttons" actions={<NestedCsvAction />} />)
  expect(screen.getByRole('button', { name: 'CSVで書き出す' }).getAttribute('data-variant')).toBe('secondary')
})
