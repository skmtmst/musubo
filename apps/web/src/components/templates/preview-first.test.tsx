// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
import { DetailColumns } from './detail-columns'
afterEach(cleanup)
it('右欄を開いてもスマホの見本を設定と操作より先に読む', () => {
  const { container, rerender } = render(<DetailColumns asideLabel="見本と設定" expanded={false} onExpandedChange={vi.fn()} preview={<p>スマホの見本</p>} aside={<p>設定内容</p>}>宛先</DetailColumns>)
  const check = () => {
    const aside = container.querySelector('aside')!
    expect(aside.textContent).toBe('スマホの見本設定内容')
  }
  check()
  const expand = vi.fn()
  rerender(<DetailColumns asideLabel="見本と設定" expanded={false} onExpandedChange={expand} preview={<p>スマホの見本</p>} aside={<p>設定内容</p>}>宛先</DetailColumns>)
  fireEvent.click(screen.getByRole('button', { name: '見本と設定' }))
  expect(expand).toHaveBeenCalledWith(true)
  rerender(<DetailColumns asideLabel="見本と設定" expanded onExpandedChange={expand} preview={<p>スマホの見本</p>} aside={<p>設定内容</p>}>宛先</DetailColumns>)
  check()
})

it('補助情報がなく見本だけの場合も、右欄と狭幅の開閉入口を出す', () => {
  const expand = vi.fn()
  const { container } = render(<DetailColumns asideLabel="見本を見る" expanded={false} onExpandedChange={expand} preview={<p>見本だけ</p>} aside={null}>本文</DetailColumns>)
  expect(container.querySelector('aside')?.textContent).toBe('見本だけ')
  fireEvent.click(screen.getByRole('button', { name: '見本を見る' }))
  expect(expand).toHaveBeenCalledWith(true)
})
