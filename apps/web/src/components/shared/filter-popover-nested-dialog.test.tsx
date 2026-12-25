// @vitest-environment happy-dom
/*
 * 絞り込みの浮き窓の中の選ぶ欄から窓を開いても、浮き窓は閉じず、選んだ値が欄に入る。
 * 中の窓の Escape・中の窓を押すことでは浮き窓を閉じない。中の窓を閉じると焦点は押した欄へ戻る。
 * 浮き窓と関係なく開いた窓では、浮き窓は閉じる。
 */
import React, { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FilterPopover } from './filter-popover'
import EntitySelect from './entity-select'
import Dialog from './dialog'
import Drawer from './drawer'
import ActionMenu from './action-menu'
import MenuPortal from './menu-portal'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
afterEach(() => { cleanup() })

function Example({ unrelated = false }: { unrelated?: boolean }) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  return <>
    <FilterPopover open={open} onClose={() => setOpen(false)} label="絞り込み"
      trigger={<button onClick={() => setOpen((now) => !now)}>絞り込み</button>}
      actions={<button onClick={() => setOpen(false)}>閉じる</button>}>
      <EntitySelect aria-label="担当で絞り込む" noun="担当者" size="full" value={value} onChange={setValue}
        options={[{ value: '', label: 'すべて' }, { value: 'u1', label: '山田' }]} />
    </FilterPopover>
    <Dialog open={unrelated} onClose={() => {}} title="関係ない窓"><p>関係ない窓</p></Dialog>
    <output data-testid="value">{value}</output>
  </>
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const popover = () => screen.queryByRole('button', { name: '担当で絞り込む' })
const picker = () => screen.getAllByRole('dialog').find((dialog) => within(dialog).queryByRole('radio', { name: '山田' }))

it('中の欄から窓を開いて選ぶと、浮き窓は残り、値が入り、焦点は欄へ戻る', async () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  const field = popover()!
  fireEvent.pointerDown(field)
  fireEvent.click(field)
  await flush()
  expect(popover()).toBeTruthy()
  const window = picker()!
  fireEvent.pointerDown(within(window).getByRole('radio', { name: '山田' }))
  fireEvent.click(within(window).getByRole('radio', { name: '山田' }))
  fireEvent.click(within(window).getByRole('button', { name: /^選択する/ }))
  await flush()
  expect(screen.getByTestId('value').textContent).toBe('u1')
  expect(popover()).toBeTruthy()
  expect(document.activeElement).toBe(popover())
})

it('中の窓の Escape は中の窓だけを閉じ、もう一度の Escape で浮き窓を閉じる', async () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  fireEvent.click(popover()!)
  await flush()
  expect(picker()).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await flush()
  expect(picker()).toBeUndefined()
  expect(popover()).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await flush()
  expect(popover()).toBeNull()
})

it('浮き窓と関係なく開いた窓では、浮き窓は閉じる', async () => {
  const { rerender } = render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  expect(popover()).toBeTruthy()
  await flush()
  rerender(<Example unrelated />)
  await flush()
  expect(popover()).toBeNull()
})


it('独立: 中の窓の背景を押すと窓だけ閉じ、浮き窓と焦点を保つ', async () => {
  render(<Example />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  fireEvent.click(popover()!)
  await flush()
  const window = picker()!
  const backdrop = window.parentElement!
  expect(backdrop.getAttribute('role')).toBe('presentation')
  fireEvent.pointerDown(backdrop)
  fireEvent.mouseDown(backdrop)
  await flush()
  expect(picker()).toBeUndefined()
  expect(popover()).toBeTruthy()
  expect(document.activeElement).toBe(popover())
})

/* 窓を描く場所は実画面と同じ。中の欄の窓は浮き窓の中に、関係のない窓は浮き窓の外（兄弟）に描く。 */
function ModalExample({ mode }: { mode: 'async' | 'stopped-async' | 'drawer' | 'svg' | 'sibling' }) {
  const [open,setOpen] = useState(false)
  const [modal,setModal] = useState(false)
  const inside = mode === 'drawer' || mode === 'svg'
  const window = mode === 'drawer'
    ? <Drawer open={modal} title="引き出し" onClose={()=>setModal(false)}><button>内容</button></Drawer>
    : <Dialog open={modal} title="別の窓" onClose={()=>setModal(false)}><button>内容</button></Dialog>
  return <>
    <FilterPopover open={open} onClose={()=>setOpen(false)} label="絞り込み" trigger={<button onClick={()=>setOpen(true)}>絞り込み</button>} actions={null}>
      <button onClick={(event)=>{
        if (mode === 'stopped-async') event.stopPropagation()
        if (mode === 'async' || mode === 'stopped-async') void Promise.resolve().then(()=>setModal(true))
        else setModal(true)
      }}>中の操作{mode === 'svg' ? <svg aria-hidden="true" width="16" height="16"><path data-testid="icon-target" d="M0 0L16 16" /></svg> : null}</button>
      {inside ? window : null}
    </FilterPopover>
    {inside ? null : window}
  </>
}

it('浮き窓の外に描いた窓は、浮き窓の中を押して開いても浮き窓を閉じる', async () => {
  render(<ModalExample mode="sibling" />)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  fireEvent.click(screen.getByRole('button',{name:'中の操作'}))
  await flush()
  expect(screen.getByRole('dialog',{name:'別の窓'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'中の操作'})).toBeNull()
})

it('独立: 関係ない窓がマイクロタスクから開いた時は直前の押下を使わず浮き窓を閉じる', async () => {
  render(<ModalExample mode="async" />)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  await act(async ()=>{fireEvent.click(screen.getByRole('button',{name:'中の操作'})); await Promise.resolve()})
  await flush()
  expect(screen.getByRole('dialog',{name:'別の窓'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'中の操作'})).toBeNull()
})

it('独立: 同じ浮き窓の中のSVGを押して開く窓も残る', async () => {
  render(<ModalExample mode="svg" />)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  fireEvent.click(screen.getByTestId('icon-target'))
  await flush()
  expect(screen.getByRole('dialog',{name:'別の窓'})).toBeTruthy()
  expect(screen.getByRole('button',{name:'中の操作'})).toBeTruthy()
})

it('独立: 内側の引き出しは浮き窓を残し、Escapeは引き出しだけを閉じる', async () => {
  render(<ModalExample mode="drawer" />)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  const button=screen.getByRole('button',{name:'中の操作'})
  button.focus()
  fireEvent.click(button)
  await flush()
  expect(screen.getByRole('dialog',{name:'引き出し'})).toBeTruthy()
  expect(screen.getByRole('button',{name:'中の操作'})).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body,{key:'Escape'})
  await flush()
  expect(screen.queryByRole('dialog',{name:'引き出し'})).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button',{name:'中の操作'}))
})

it('独立: 行の操作メニューから窓を開くと操作メニューは閉じる', async () => {
  function Row() {
    const [open,setOpen]=useState(false)
    const [modal,setModal]=useState(false)
    const anchor=useRef<HTMLButtonElement>(null)
    return <>
      <button ref={anchor} onClick={()=>setOpen(true)}>行の操作</button>
      <ActionMenu open={open} anchorRef={anchor} onClose={()=>setOpen(false)} items={[{id:'assign',label:'担当者を変更する',onSelect:()=>setModal(true)}]} />
      <Dialog open={modal} onClose={()=>setModal(false)} title="担当者の変更"><button>選ぶ</button></Dialog>
    </>
  }
  render(<Row/>)
  fireEvent.click(screen.getByRole('button',{name:'行の操作'}))
  fireEvent.click(screen.getByRole('menuitem',{name:'担当者を変更する'}))
  await flush()
  expect(screen.getByRole('dialog',{name:'担当者の変更'})).toBeTruthy()
  expect(screen.queryByRole('menuitem',{name:'担当者を変更する'})).toBeNull()
})

it('独立: 操作と無関係な引き出しをプログラムで開くと浮き窓は閉じる', async () => {
  function ExampleDrawer({ unrelated }: { unrelated: boolean }) {
    const [open,setOpen]=useState(false)
    return <>
      <FilterPopover open={open} onClose={()=>setOpen(false)} label="絞り込み" trigger={<button onClick={()=>setOpen(true)}>絞り込み</button>} actions={null}><button>絞り込みの中</button></FilterPopover>
      <Drawer open={unrelated} title="関係ない引き出し" onClose={()=>{}}><button>内容</button></Drawer>
    </>
  }
  const view=render(<ExampleDrawer unrelated={false}/>)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  await flush()
  view.rerender(<ExampleDrawer unrelated />)
  await flush()
  expect(screen.getByRole('dialog',{name:'関係ない引き出し'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'絞り込みの中'})).toBeNull()
})


it('独立: 浮き窓から開いた別の器の中で窓を開いても、両方の器を保つ', async () => {
  function Nested() {
    const [open,setOpen]=useState(false)
    const [inner,setInner]=useState(false)
    const [modal,setModal]=useState(false)
    const anchor=useRef<HTMLButtonElement>(null)
    return <>
      <FilterPopover open={open} onClose={()=>setOpen(false)} label="絞り込み" trigger={<button onClick={()=>setOpen(true)}>絞り込み</button>} actions={null}>
        <button ref={anchor} onClick={()=>setInner(true)}>次の器</button>
        <MenuPortal open={inner} getAnchor={()=>anchor.current} onClose={()=>setInner(false)}><button onClick={()=>setModal(true)}>窓を開く</button>
          <Dialog open={modal} onClose={()=>setModal(false)} title="中の窓"><button>内容</button></Dialog>
        </MenuPortal>
      </FilterPopover>
    </>
  }
  render(<Nested />)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  fireEvent.click(screen.getByRole('button',{name:'次の器'}))
  await flush()
  fireEvent.click(screen.getByRole('button',{name:'窓を開く'}))
  await flush()
  expect(screen.getByRole('dialog',{name:'中の窓'})).toBeTruthy()
  expect(screen.getByRole('button',{name:'次の器'})).toBeTruthy()
  expect(screen.getByRole('button',{name:'窓を開く'})).toBeTruthy()
})

it('浮き窓の中に描いた窓は、押した後に Promise から開いても浮き窓を残す', async () => {
  function Inner() {
    const [open, setOpen] = useState(false)
    const [modal, setModal] = useState(false)
    return <FilterPopover open={open} onClose={() => setOpen(false)} label="絞り込み" trigger={<button onClick={() => setOpen(true)}>絞り込み</button>} actions={null}>
      <button onClick={() => { void Promise.resolve().then(() => setModal(true)) }}>中の操作</button>
      <Dialog open={modal} title="中の窓" onClose={() => setModal(false)}><button>内容</button></Dialog>
    </FilterPopover>
  }
  render(<Inner />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '中の操作' })); await Promise.resolve() })
  await flush()
  expect(screen.getByRole('dialog', { name: '中の窓' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '中の操作' })).toBeTruthy()
})

it('浮き窓の中に描いた引き出しも、押した後に Promise から開いても浮き窓を残す', async () => {
  function InnerDrawer() {
    const [open, setOpen] = useState(false)
    const [modal, setModal] = useState(false)
    return <FilterPopover open={open} onClose={() => setOpen(false)} label="絞り込み" trigger={<button onClick={() => setOpen(true)}>絞り込み</button>} actions={null}>
      <button onClick={() => { void Promise.resolve().then(() => setModal(true)) }}>中の操作</button>
      <Drawer open={modal} title="中の引き出し" onClose={() => setModal(false)}><button>内容</button></Drawer>
    </FilterPopover>
  }
  render(<InnerDrawer />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '中の操作' })); await Promise.resolve() })
  await flush()
  expect(screen.getByRole('dialog', { name: '中の引き出し' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '中の操作' })).toBeTruthy()
})

it('浮き窓の中で伝わるのを止めた押下のあと、Promise から外の窓が開いても浮き窓を閉じる', async () => {
  function Stopped() {
    const [open, setOpen] = useState(false)
    const [modal, setModal] = useState(false)
    return <>
      <FilterPopover open={open} onClose={() => setOpen(false)} label="絞り込み" trigger={<button onClick={() => setOpen(true)}>絞り込み</button>} actions={null}>
        <button onClick={(event) => { event.stopPropagation(); void Promise.resolve().then(() => setModal(true)) }}>中の操作</button>
      </FilterPopover>
      <Dialog open={modal} title="別の窓" onClose={() => setModal(false)}><button>内容</button></Dialog>
    </>
  }
  render(<Stopped />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '中の操作' })); await Promise.resolve() })
  await flush()
  expect(screen.getByRole('dialog', { name: '別の窓' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '中の操作' })).toBeNull()
})


it('独立: 伝播を止めたクリックの後のマイクロタスクから関係ない窓を開いても、直前の押下で浮き窓を残さない', async () => {
  render(<ModalExample mode="stopped-async" />)
  fireEvent.click(screen.getByRole('button',{name:'絞り込み'}))
  await act(async ()=>{fireEvent.click(screen.getByRole('button',{name:'中の操作'})); await Promise.resolve()})
  await flush()
  expect(screen.getByRole('dialog',{name:'別の窓'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'中の操作'})).toBeNull()
})

function OpenTogether() {
  const [open, setOpen] = useState(false)
  return <FilterPopover open={open} onClose={() => setOpen(false)} label="絞り込み"
    trigger={<button onClick={() => setOpen(true)}>絞り込みと窓を一緒に開く</button>}>
    <EntitySelect aria-label="担当で絞り込む" noun="担当者" size="full" value="" onChange={() => {}} defaultOpen
      options={[{ value: '', label: 'すべて' }, { value: 'u1', label: '山田' }]} />
  </FilterPopover>
}

it('浮き窓と中の選ぶ窓が同じ描画で開いても、浮き窓は残る', async () => {
  render(<OpenTogether />)
  fireEvent.click(screen.getByRole('button', { name: '絞り込みと窓を一緒に開く' }))
  await flush()
  expect(picker()).toBeTruthy()
  expect(popover()).toBeTruthy()
})

function ReopenWhileLeaving() {
  const [open, setOpen] = useState(false)
  const [inner, setInner] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={anchor} onClick={() => { setOpen(true); setInner(true) }}>浮き窓と窓を開く</button>
    <button onClick={() => setOpen(false)}>浮き窓だけ閉じる</button>
    <MenuPortal open={open} exitDuration={80} getAnchor={() => anchor.current} onClose={() => setOpen(false)}>
      <p>閉じかけでも残る中身</p>
      <Dialog open={inner} onClose={() => setInner(false)} title="中に描いた窓"><p>中に描いた窓</p></Dialog>
    </MenuPortal>
  </>
}

it('閉じかけの浮き窓を中の窓ごともう一度開いても、浮き窓は残る', async () => {
  render(<ReopenWhileLeaving />)
  fireEvent.click(screen.getByRole('button', { name: '浮き窓と窓を開く' }))
  await flush()
  expect(screen.getByText('中に描いた窓', { selector: 'p' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '浮き窓だけ閉じる', hidden: true }))
  fireEvent.click(screen.getByRole('button', { name: '浮き窓と窓を開く', hidden: true }))
  await flush()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)) })
  expect(screen.getByText('閉じかけでも残る中身')).toBeTruthy()
})

function Level({ depth, max }: { depth: number; max: number }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={anchor} onClick={() => setOpen(true)}>{`${depth}段目を開く`}</button>
    <MenuPortal open={open} getAnchor={() => anchor.current} onClose={() => setOpen(false)}>
      <p>{`${depth}段目の中身`}</p>
      {depth < max ? <Level depth={depth + 1} max={max} /> : null}
    </MenuPortal>
  </>
}

const pressOutside = (target: Element = document.body) => act(async () => { target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
const shown = (text: string) => screen.queryByText(text) !== null

it('3段重ねの浮き窓は、外側を押すたびにいちばん上から1枚ずつ閉じる', async () => {
  render(<Level depth={1} max={3} />)
  for (const depth of [1, 2, 3]) { fireEvent.click(screen.getByRole('button', { name: `${depth}段目を開く` })); await flush() }
  expect([shown('1段目の中身'), shown('2段目の中身'), shown('3段目の中身')]).toEqual([true, true, true])
  await pressOutside(); await flush()
  expect([shown('1段目の中身'), shown('2段目の中身'), shown('3段目の中身')]).toEqual([true, true, false])
  await pressOutside(); await flush()
  expect([shown('1段目の中身'), shown('2段目の中身')]).toEqual([true, false])
  await pressOutside(); await flush()
  expect(shown('1段目の中身')).toBe(false)
})

it('3段重ねで1段目の中を押すと、いちばん上だけ閉じ、もう1回で2段目が閉じて1段目は残る', async () => {
  render(<Level depth={1} max={3} />)
  for (const depth of [1, 2, 3]) { fireEvent.click(screen.getByRole('button', { name: `${depth}段目を開く` })); await flush() }
  await pressOutside(screen.getByText('1段目の中身')); await flush()
  expect([shown('1段目の中身'), shown('2段目の中身'), shown('3段目の中身')]).toEqual([true, true, false])
  await pressOutside(screen.getByText('1段目の中身')); await flush()
  expect([shown('1段目の中身'), shown('2段目の中身')]).toEqual([true, false])
})

it('窓の中で重ねた浮き窓も、窓の中（浮き窓の外）を押すたびに上から1枚ずつ閉じ、窓は残る', async () => {
  render(<Dialog open onClose={() => {}} title="重ねを試す窓"><p>窓の本文</p><Level depth={1} max={2} /></Dialog>)
  await flush()
  for (const depth of [1, 2]) { fireEvent.click(screen.getByRole('button', { name: `${depth}段目を開く` })); await flush() }
  expect([shown('1段目の中身'), shown('2段目の中身')]).toEqual([true, true])
  await pressOutside(screen.getByText('窓の本文')); await flush()
  expect([shown('1段目の中身'), shown('2段目の中身')]).toEqual([true, false])
  await pressOutside(screen.getByText('窓の本文')); await flush()
  expect(shown('1段目の中身')).toBe(false)
  expect(shown('窓の本文')).toBe(true)
})
