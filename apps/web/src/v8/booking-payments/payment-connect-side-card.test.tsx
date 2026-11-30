// @vitest-environment happy-dom
import { expect, it } from 'vitest'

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
