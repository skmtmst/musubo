// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import LinkedText from './linked-text'

afterEach(cleanup)
const hrefs = (text: string) => { cleanup(); render(<p data-testid="t"><LinkedText text={text} /></p>); expect(screen.getByTestId('t').textContent).toBe(text); return screen.queryAllByRole('link').map((link) => link.getAttribute('href')) }

it('https と http のURLだけを、文の終わりの記号を除いてリンクにする', () => {
  expect(hrefs('地図は https://example.com/a?b=1&c=2。前回（http://example.org/x）です')).toEqual(['https://example.com/a?b=1&c=2', 'http://example.org/x'])
  expect(hrefs('javascript:alert(1) data:text/html,x ftp://example.com www.example.com')).toEqual([])
})
it('別のタブで開き、開いた先に musubo の情報を渡さない', () => {
  render(<LinkedText text="https://example.com" />)
  const link = screen.getByRole('link')
  expect([link.getAttribute('target'), link.getAttribute('rel')?.includes('noopener'), link.getAttribute('rel')?.includes('noreferrer')]).toEqual(['_blank', true, true])
})
