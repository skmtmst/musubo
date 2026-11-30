// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { PaymentConnectSideCard } from './public/menu-payment/index'

afterEach(() => cleanup())

it('決済をつないでいない店の説明カードは、利用者が次に押す場所と結果を伝える', () => {
  render(<PaymentConnectSideCard />)
  const card = screen.getByRole('heading', { name: '決済をつないでいない店のとき' }).closest('section')
  const text = card?.textContent ?? ''
  expect(text).toContain('「お支払いをつなぐ」')
  expect(text).toContain('予約設定のお支払いへ進み')
  expect(text).toContain('先払いを受けられます')
  expect(text).not.toMatch(/押せない形|段は出さず|出します（|→/)
})

it('V8 の画面の文字に、作り手向けの「押せない形にしない」が出ない', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const root = join(__dirname, '..')
  const found: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (path.endsWith('.tsx') && !path.endsWith('.test.tsx')) {
        readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
          const head = line.trimStart()
          if (line.includes('押せない形にしない') && !head.startsWith('*') && !head.startsWith('//') && !head.startsWith('{/*')) found.push(`${path}:${index + 1}`)
        })
      }
    }
  }
  walk(root)
  expect(found).toEqual([])
})
