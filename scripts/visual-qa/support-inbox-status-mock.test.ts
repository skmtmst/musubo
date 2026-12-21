import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, test } from 'vitest'

type InboxItem = { id: string; status: string }
let child: ChildProcess
let baseUrl: string

beforeAll(async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') return reject(new Error('空きポートを確認できませんでした'))
      server.close(error => error ? reject(error) : resolve(address.port))
    })
  })
  baseUrl = `http://127.0.0.1:${port}`
  child = spawn(process.execPath, [fileURLToPath(new URL('./mock-api.mjs', import.meta.url))], {
    env: { ...process.env, PORT: String(port) }, stdio: 'ignore',
  })
  for (let attempt = 0; attempt < 250; attempt++) {
    try { if ((await fetch(`${baseUrl}/__mock-fingerprint`)).ok) return } catch { /* 起動待ち */ }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('撮影用APIが起動しませんでした')
}, 15_000)

afterAll(() => { child?.kill('SIGTERM') })

async function inbox(status?: string): Promise<InboxItem[]> {
  const query = new URLSearchParams({ channel: 'email' })
  if (status !== undefined) query.set('status', status)
  const response = await fetch(`${baseUrl}/api/support/inbox?${query}`)
  expect(response.status).toBe(200)
  return (await response.json() as { data: { items: InboxItem[] } }).data.items
}

test('未解決と各状態は、全件から該当する行だけを返す', async () => {
  const all = await inbox('all')
  expect(all.length).toBeGreaterThan(0)
  expect(all.some(item => item.status === 'resolved')).toBe(true)
  expect(await inbox('open')).toEqual(all.filter(item => item.status !== 'resolved'))
  expect(await inbox()).toEqual(await inbox('open'))
  for (const status of ['unread', 'in_progress', 'on_hold', 'resolved']) {
    expect(await inbox(status)).toEqual(all.filter(item => item.status === status))
  }
})

test('ダッシュボード用の集計は状態選択の影響を受けない', async () => {
  await inbox('resolved')
  const response = await fetch(`${baseUrl}/api/support/inbox`)
  const body = await response.json() as { data: { items: unknown[]; summary: { total: number } } }
  expect(body.data.items.length).toBeGreaterThan(0)
  expect(body.data.summary.total).toBe(5)
})
