// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const place = vi.hoisted(() => ({ pathname: '/friends' }))
vi.mock('next/navigation', () => ({ usePathname: () => place.pathname }))
vi.mock('next/dynamic', () => ({ default: () => ({ screen: here, away }: { screen: string; away: boolean }) => <p>{away ? '出さない' : '出す'}：{here}</p> }))

import { MusubotHost } from './host'

afterEach(cleanup)

describe('むすぼんを出す画面', () => {
  it.each([['/friends', '出す'], ['/hq/support', '出す'], ['/rich-menus', '出さない'], ['/rich-menus/edit', '出さない'], ['/hq/rich-menus', '出さない'], ['/getting-started/rich-menu', '出さない']])('%s では%s', async (pathname, expected) => {
    place.pathname = pathname
    render(<MusubotHost surface="desktop" />)
    expect(await screen.findByText(`${expected}：${pathname}`, undefined, { timeout: 5000 })).toBeTruthy()
  })
})
