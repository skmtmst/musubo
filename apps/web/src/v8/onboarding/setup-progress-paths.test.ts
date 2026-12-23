// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { styleApi } from '@/lib/api/helpers/styles'
import { API_MUTATION_SUCCEEDED } from '@/lib/api/transport/mutation-events'
import { affectsSetupProgress } from './setup-progress-paths'

/*
  実際の API の関数で保存し、保存の合図に載る道で、はじめの設定の札を読み直すかを確かめる。
  道を手で書かないので、API の道が変わった時もここで気づく。
*/

let paths: string[] = []
const record = (event: Event) => { paths.push((event as CustomEvent<{ path?: string }>).detail?.path ?? '') }

beforeEach(() => {
  paths = []
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'content-type': 'application/json' } })))
  window.addEventListener(API_MUTATION_SUCCEEDED, record)
})
afterEach(() => {
  window.removeEventListener(API_MUTATION_SUCCEEDED, record)
  vi.unstubAllGlobals()
})

async function savedPath(save: () => Promise<unknown>): Promise<string> {
  paths = []
  await save()
  expect(paths).toHaveLength(1)
  return paths[0]
}

describe('進み具合が見ていない保存では札を読み直さない', () => {
  it.each([
    ['スタイル別画面の予約の担当の変更', () => styleApi.saveRestaurantStaff('acc-1', 'r-1', 1, 'staff-1')],
    ['教室の参加方法の変更', () => styleApi.saveParticipation('acc-1', 'eb-1', 'online')],
    ['キャンセル待ちの参加方法の変更', () => styleApi.saveWaitlistParticipation('acc-1', 'w-1', 1, 'online')],
    ['アカウントのフォルダ移動', () => api.lineAccountFolders.move('acc-1', 'folder-1')],
    ['アカウントの並び順の変更', () => api.lineAccounts.updateOrder([{ id: 'acc-1', displayOrder: 2 }])],
    ['アカウントの親子の変更', () => api.lineAccounts.updateHierarchy([{ id: 'acc-1', parentLineAccountId: null }] as never)],
    ['アカウントのタグの付け替え', () => api.lineAccountTags.replace('acc-1', ['tag-1'])],
  ] as const)('%s', async (_name, save) => {
    const path = await savedPath(save)
    expect(path.startsWith('/api/')).toBe(true)
    expect(affectsSetupProgress(path)).toBe(false)
  })
})

describe('進み具合が見ている保存では札を読み直す', () => {
  it.each([
    ['アカウントの追加', () => api.lineAccounts.create({} as never)],
    ['アカウントの更新（予約ページを含む）', () => api.lineAccounts.update('acc-1', { liffId: 'liff-1' } as never)],
    ['アカウントの停止', () => api.lineAccounts.deactivate('acc-1', '理由')],
    ['アカウントの稼働', () => api.lineAccounts.activate('acc-1', '理由')],
    ['アカウントの保管', () => api.lineAccounts.archive('acc-1')],
    ['アカウントを戻す', () => api.lineAccounts.restore('acc-1')],
    ['アカウントの削除', () => api.lineAccounts.delete('acc-1')],
    ['接続の確認', () => api.lineAccounts.verifyConnection({} as never)],
    ['スタイルの保存', () => styleApi.save('acc-1', {} as never)],
    ['初期設定の適用', () => styleApi.activate('acc-1', [])],
    ['初期設定の用意', () => styleApi.ensureStarterItems('acc-1', 1)],
    ['会員の登録', () => styleApi.saveMember('acc-1', 'friend-1', {} as never)],
  ] as const)('%s', async (_name, save) => {
    const path = await savedPath(save)
    expect(affectsSetupProgress(path)).toBe(true)
  })
})
