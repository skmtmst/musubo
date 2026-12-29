import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './errors'
import { registerStepUpHost, withStepUpWindow } from './step-up-window'

const refused = () => new ApiError(401, '本人確認してください', 'STEP_UP_REQUIRED')
let off = () => {}
afterEach(() => off())

describe('本人確認の窓を持たない操作', () => {
  it('断られたら窓を出し、確認票を付けて1回だけやり直す', async () => {
    const gate = vi.fn(async () => 'grant'); off = registerStepUpHost(gate)
    const run = vi.fn(async (token?: string) => { if (!token) throw refused(); return token })
    await expect(withStepUpWindow('data.export', '書き出し・保存', run)).resolves.toBe('grant')
    expect(gate).toHaveBeenCalledTimes(1); expect(run).toHaveBeenCalledTimes(2)
  })
  it('通った時とほかの失敗では窓を出さず、同じ送信をやり直さない', async () => {
    const gate = vi.fn(async () => 'grant'); off = registerStepUpHost(gate)
    await expect(withStepUpWindow('broadcast.send', '一括配信を送る', async () => 'ok')).resolves.toBe('ok')
    const run = vi.fn(async () => { throw new ApiError(500, 'だめ') })
    await expect(withStepUpWindow('broadcast.send', '一括配信を送る', run)).rejects.toMatchObject({ status: 500 })
    expect(gate).not.toHaveBeenCalled(); expect(run).toHaveBeenCalledTimes(1)
  })
  it('窓を閉じた時と、窓が置けない画面では、断られた理由を返す', async () => {
    const run = vi.fn(async () => { throw refused() })
    await expect(withStepUpWindow('data.export', '書き出し・保存', run)).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
    off = registerStepUpHost(async () => null)
    await expect(withStepUpWindow('data.export', '書き出し・保存', run)).rejects.toMatchObject({ code: 'STEP_UP_REQUIRED' })
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('同時に断られても、窓は1つだけ出す', async () => {
    let answer = (_: string | null) => {}
    const gate = vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve })); off = registerStepUpHost(gate)
    const run = async (token?: string) => { if (!token) throw refused(); return token }
    const both = Promise.all([withStepUpWindow('data.export', '保存', run), withStepUpWindow('data.export', '保存', run)])
    await vi.waitFor(() => expect(gate).toHaveBeenCalled()); await Promise.resolve(); answer('grant')
    await expect(both).resolves.toEqual(['grant', 'grant']); expect(gate).toHaveBeenCalledTimes(1)
  })
})
