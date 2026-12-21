import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({ default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a> }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
import CreatePage from './create-page'

const paint = (aside?: React.ReactNode) =>
  renderToStaticMarkup(
    <CreatePage title="試しの作成" parent={['一覧', '/items']} onSave={async () => {}} aside={aside}>
      <p>中身</p>
    </CreatePage>,
  )

describe('保存の共通処理は作成型を使う', () => {
  it('題と本文・フッターは作成型が持ち、頭の寸法を上書きしない', () => {
    const html = paint()
    expect(html).toContain('data-page-template="create"')
    expect(html).toContain('data-template-region="heading"')
    expect(html).toContain('data-template-region="footer"')
    expect(html).toContain('中身')
    expect(html).toContain('保存する')
    expect(html).not.toContain('data-design="Head"')
    expect(html).not.toContain('data-design="Crumb"')
    expect(html).not.toContain('data-create-variant')
  })

  it('キャンセルの行き先を残す', () => {
    const html = paint()
    expect(html).toContain('href="/items"')
    expect(html).toContain('キャンセル')
  })

  it('右欄の配置は作成型へ渡し、狭幅では自動で畳む', () => {
    const html = paint(<div>プレビュー内容</div>)
    expect(html).toContain('data-template-region="preview"')
    expect(html).toContain('data-preview-narrow="hidden"')
    expect(html).toContain('プレビュー内容')
    expect(html).not.toContain('xl:w-[390px]')
  })
})
