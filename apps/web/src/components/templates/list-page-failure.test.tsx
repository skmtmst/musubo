// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ListPage } from './list-page'
import ListState from '@/components/shared/list-state'

afterEach(cleanup)
it('主一覧の失敗は本文に一度だけ出し、見出しと読み直す操作を残す', () => {
  const retry = vi.fn()
  const { container, rerender } = render(<ListPage title="ウェビナー"
    failure={<ListState kind="error" onRetry={retry} />}
    stats={<p>集計の失敗</p>} notice={<p>フォルダの失敗</p>}
    folders={<p>フォルダ</p>} toolbar={<button>検索</button>}
    pagination={<p>ページ送り</p>} overlays={<span>別の窓</span>}>
    <ListState kind="error" />
  </ListPage>)
  expect(screen.getByRole('heading', { level: 1, name: 'ウェビナー' })).toBeTruthy()
  expect(container.querySelectorAll('[data-list-state=error]')).toHaveLength(1)
  expect(screen.getAllByRole('button')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button'))
  expect(retry).toHaveBeenCalledOnce()
  for (const text of ['集計の失敗', 'フォルダの失敗', 'フォルダ', 'ページ送り']) expect(screen.queryByText(text)).toBeNull()
  expect(screen.getByText('別の窓')).toBeTruthy()
  rerender(<ListPage title="ウェビナー" stats={<p>集計</p>}><p>一覧</p></ListPage>)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('集計')).toBeTruthy()
  expect(screen.getByText('一覧')).toBeTruthy()
})
