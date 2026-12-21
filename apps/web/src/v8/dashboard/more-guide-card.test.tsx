// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { MoreGuideCard } from './more-guide-card'
import { moreGuideSteps } from '@/v8/onboarding/public/more-guide/index'

afterEach(() => { cleanup(); window.localStorage.clear() })

describe('もっと使いこなすのカード', () => {
  it('済んだ数と4つの行を出し、まだの行だけ［開く］でその画面へ移る（ガイドは付けない）', () => {
    const steps = moreGuideSteps({ friendAddUrl: true, couponPublished: false, visitStampCard: true, reviewRequest: false }, null)
    render(<MoreGuideCard accountId="acc-1" steps={steps} />)
    expect(screen.getByRole('heading', { name: 'もっと使いこなす' })).toBeTruthy()
    expect(screen.getByText('2 / 4 済み')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'クーポンを作ってリッチメニューに出すを開く' }).getAttribute('href')).toBe('/coupons')
    expect(screen.getByRole('link', { name: '口コミのお願いを送るを開く' }).getAttribute('href')).toBe('/restaurant-test/line-followup')
    expect(screen.queryByRole('link', { name: '友だち追加URLを作るを開く' })).toBeNull()
  })
  it('畳むと店ごとに覚え、全部済んだらカードを出さない', () => {
    const steps = moreGuideSteps({ friendAddUrl: false, couponPublished: false, visitStampCard: false, reviewRequest: false }, null)
    const view = render(<MoreGuideCard accountId="acc-1" steps={steps} />)
    fireEvent.click(screen.getByRole('button', { name: /畳む/ }))
    expect(window.localStorage.getItem('lh:v8:more-guide-folded:acc-1')).toBe('1')
    view.unmount()
    const done = moreGuideSteps({ friendAddUrl: true, couponPublished: true, visitStampCard: true, reviewRequest: true }, null)
    const { container } = render(<MoreGuideCard accountId="acc-1" steps={done} />)
    expect(container.textContent).toBe('')
  })
})
