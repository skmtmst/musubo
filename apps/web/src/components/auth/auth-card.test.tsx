// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import AuthCard from './auth-card'

afterEach(cleanup)

const show = (flow: 'login' | 'passkey' | 'code' | 'enroll' | 'form') =>
  render(<AuthCard title="題" description={null} applicationFlow={flow}><p>中身</p></AuthCard>).container

describe('ログインのカードのむすぼん', () => {
  it.each(['login', 'passkey', 'code'] as const)('%s では絵を出し、読み上げには含めない', flow => {
    const mascot = show(flow).querySelector('[data-auth-mascot]')
    expect(mascot?.getAttribute('aria-hidden')).toBe('true')
    const images = [...(mascot?.querySelectorAll('img') ?? [])]
    expect(images.length).toBe(flow === 'login' ? 2 : 1)
    for (const image of images) expect(existsSync(resolve(__dirname, '../../../public', `.${image.getAttribute('src')}`))).toBe(true)
  })
  it.each(['enroll', 'form'] as const)('%s には出さない', flow => {
    expect(show(flow).querySelector('[data-auth-mascot]')).toBeNull()
  })
})
