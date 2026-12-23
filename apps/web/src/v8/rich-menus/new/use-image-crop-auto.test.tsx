// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* 元の画像の大きさは URL ごとに決め、画像づくりは止めたり進めたりできるようにする。 */
const images = vi.hoisted(() => ({ sizes: new Map<string, { w: number; h: number }>(), gates: [] as Array<() => void>, hold: false }))
vi.mock('./image-crop-encode', async (original) => ({
  ...await original<typeof import('./image-crop-encode')>(),
  loadSourceImage: vi.fn(async (url: string) => { const size = images.sizes.get(url)!; return { naturalWidth: size.w, naturalHeight: size.h } }),
  renderCroppedImage: vi.fn(async (_img: unknown, rect: { w: number; h: number }, dims: { width: number; height: number }, meta: { name: string }) => {
    if (images.hold) await new Promise<void>((resolve) => images.gates.push(resolve))
    return { file: new File([`${dims.width}x${dims.height}:${Math.round(rect.w)}`], meta.name, { type: 'image/png' }), softened: false }
  }),
}))
import { useImageCrop } from './use-image-crop'

const LARGE = { width: 2500, height: 1686 }
const SMALL = { width: 2500, height: 843 }
let next = 0
function picked(name: string, size: { w: number; h: number }) {
  const file = new File(['x'], name, { type: 'image/png' })
  const url = `blob:${name}-${next++}`
  images.sizes.set(url, size)
  vi.mocked(URL.createObjectURL).mockReturnValueOnce(url)
  return file
}
beforeEach(() => {
  images.sizes.clear(); images.gates.length = 0; images.hold = false
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(), revokeObjectURL: vi.fn() }))
})
afterEach(() => { vi.unstubAllGlobals() })

function mount(dims = LARGE) {
  const commits: Array<{ index: number; body: string }> = []
  const errors: string[] = []
  const onCommit = async (index: number, file: File) => { commits.push({ index, body: await file.text() }) }
  const hook = renderHook(({ size }) => useImageCrop({ dims: size, onCommit, onError: (text) => errors.push(text), onRepick: () => {} }), { initialProps: { size: dims } })
  return { hook, commits, errors }
}

it('形を変えると、画像のあるタブを全部その形で決め直す', async () => {
  const { hook, commits } = mount()
  await act(async () => { await hook.result.current.start(0, picked('tab1.png', { w: 3000, h: 2400 })) })
  await act(async () => { await hook.result.current.start(1, picked('tab2.png', { w: 3000, h: 2400 })) })
  commits.length = 0
  await act(async () => { hook.rerender({ size: SMALL }) })
  await act(async () => { await Promise.resolve() })
  expect(commits.map((item) => item.index)).toEqual([0, 1])
  expect(commits.every((item) => item.body.startsWith('2500x843:'))).toBe(true)
})

it('画像を作っている途中で枠から除くと、作りかけの画像を枠へ入れない', async () => {
  const { hook, commits } = mount()
  images.hold = true
  let pending!: Promise<void>
  await act(async () => { pending = hook.result.current.start(0, picked('slow.png', { w: 3000, h: 2400 })) })
  await act(async () => { hook.result.current.forget(0) })
  await act(async () => { images.gates.splice(0).forEach((release) => release()); await pending })
  expect(commits).toEqual([])
})

it('真ん中の範囲でも引き伸ばしすぎる画像は自動で決めず、理由と別の画像を選ぶ形を開く', async () => {
  const { hook, commits } = mount()
  await act(async () => { await hook.result.current.start(0, picked('wide.png', { w: 1200, h: 200 })) })
  expect(commits).toEqual([])
  expect(hook.result.current.open?.index).toBe(0)
  expect(hook.result.current.stretchProblem).toContain('約8.4倍')
  await act(async () => { await hook.result.current.use() })
  expect(commits).toEqual([])
})

it('元の画像の幅の決まりの中で広げるだけなら、自動で決める', async () => {
  const { hook, commits } = mount()
  await act(async () => { await hook.result.current.start(0, picked('ok.png', { w: 1200, h: 900 })) })
  expect(commits.map((item) => item.index)).toEqual([0])
  expect(hook.result.current.open).toBeNull()
  expect(hook.result.current.stretchProblem).toBeNull()
})

it('形を変えた時、前のタブが引き伸ばしすぎになっても、後ろのタブは最後まで決め直し、理由は前のタブで開く', async () => {
  const { hook, commits } = mount(SMALL)
  await act(async () => { await hook.result.current.start(0, picked('wide-tab1.png', { w: 1200, h: 400 })) })
  await act(async () => { await hook.result.current.start(1, picked('tab2.png', { w: 2500, h: 1686 })) })
  expect(commits.map((item) => item.index)).toEqual([0, 1])
  commits.length = 0
  await act(async () => { hook.rerender({ size: LARGE }) })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(commits.map((item) => item.index)).toEqual([1])
  expect(commits[0].body.startsWith('2500x1686:')).toBe(true)
  expect(hook.result.current.open?.index).toBe(0)
  expect(hook.result.current.stretchProblem).not.toBeNull()
})

it('前の画像づくりが先に終わっても、あとの画像づくりが終わるまで処理中のままにする', async () => {
  const { hook } = mount()
  images.hold = true
  let first!: Promise<void>
  let second!: Promise<void>
  await act(async () => { first = hook.result.current.start(0, picked('slow1.png', { w: 3000, h: 2400 })) })
  await act(async () => { second = hook.result.current.start(0, picked('slow2.png', { w: 3000, h: 2400 })) })
  expect(images.gates).toHaveLength(2)
  await act(async () => { images.gates.shift()!(); await first })
  expect(hook.result.current.working).toBe(true)
  await act(async () => { images.gates.shift()!(); await second })
  expect(hook.result.current.working).toBe(false)
})
