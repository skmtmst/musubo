// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => ({ create: [] as Array<Record<string, unknown>>, onDraft: null as null | (() => void), search: '' }))

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(seen.search) }))
vi.mock('@/v8/rich-menus/list', () => ({ default: () => <div data-testid="list">一覧</div> }))
vi.mock('@/v8/rich-menu-edit/detail', () => ({ default: ({ onDraft }: { onDraft?: () => void }) => { seen.onDraft = onDraft ?? null; return <div data-testid="detail">詳細</div> } }))
vi.mock('../../v8/rich-menus/new/create', () => ({ default: (props: Record<string, unknown>) => { seen.create.push(props); return <div data-testid="create">作る手順</div> } }))

import NewRichMenuPage from './new/page'
import RichMenuEditPage from './edit/page'

afterEach(() => { cleanup(); seen.create.length = 0; seen.onDraft = null; seen.search = '' })

describe('リッチメニューを作る・直す手順は窓で出す', () => {
  it('/rich-menus/new は、一覧の上に作る窓を出す', () => {
    render(<NewRichMenuPage />)
    expect(screen.getByTestId('list')).toBeTruthy()
    expect(seen.create.at(-1)).toMatchObject({ presentation: 'dialog' })
  })

  it('直す手順（step 付き）は、公開済みなら詳細の上に窓を出し、閉じる先は詳細', () => {
    seen.search = 'id=rmg-1&step=buttons'
    render(<RichMenuEditPage />)
    expect(screen.getByTestId('detail')).toBeTruthy()
    expect(screen.queryByTestId('list')).toBeNull()
    expect(seen.create.at(-1)).toMatchObject({ presentation: 'dialog', editGroupId: 'rmg-1', initialStep: 'buttons', closeHref: '/rich-menus/edit?id=rmg-1' })
  })

  it('下書き（見せる詳細が無い）と分かったら、下を一覧に替え、閉じる先も一覧にする', () => {
    seen.search = 'id=rmg-draft&step=shape'
    render(<RichMenuEditPage />)
    act(() => { seen.onDraft?.() })
    expect(screen.getByTestId('list')).toBeTruthy()
    expect(screen.queryByTestId('detail')).toBeNull()
    expect(seen.create.at(-1)).toMatchObject({ presentation: 'dialog', closeHref: '/rich-menus' })
  })

  it('step が無ければ詳細だけを出す（窓は出さない）', () => {
    seen.search = 'id=rmg-1'
    render(<RichMenuEditPage />)
    expect(screen.getByTestId('detail')).toBeTruthy()
    expect(screen.queryByTestId('create')).toBeNull()
    expect(seen.onDraft).toBeNull()
  })
})
