// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import GlobalError from './global-error'

vi.mock('@/lib/client-error-reporting', () => ({ reportClientRuntimeError: async () => undefined }))

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear() })

describe('全体のエラー画面の［もう一度試す］', () => {
  it.each([['ChunkLoadError', 1, 0], ['TypeError', 0, 1]] as const)('%s：画面ごと開き直す %i回・作り直す %i回', (name, reloads, resets) => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const reset = vi.fn()
    sessionStorage.setItem('lh_chunk_reloaded_at', String(Date.now()))
    render(<GlobalError error={Object.assign(new Error('x'), { name })} reset={reset} />)
    fireEvent.click(screen.getByRole('button', { name: 'もう一度試す' }))
    expect(reload).toHaveBeenCalledTimes(reloads)
    expect(reset).toHaveBeenCalledTimes(resets)
  })

  it('部品を読めなかった時は1回だけ自動で開き直し、くり返さない', () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = Object.assign(new Error('x'), { name: 'ChunkLoadError' })
    render(<GlobalError error={error} reset={vi.fn()} />); cleanup()
    render(<GlobalError error={error} reset={vi.fn()} />)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
