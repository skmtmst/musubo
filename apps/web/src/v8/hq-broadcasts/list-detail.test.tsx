// @vitest-environment happy-dom
/*
 * 統括の一括配信の一覧と送ったあとの詳細を絵に合わせた所の動き。
 * 一覧：並び順（新しい順／古い順）・数の帯の平均の開封率（数えていない店があれば「—」）・
 * 配信日時は日時だけの1行（「予約」は状態の札だけ）・空のとき主ボタンは1つ。
 * 詳細：送るまでの段の帯（予約しない配信は「予約中」を省く・分かれ道の札）・配信した設定の「送り方」。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hq = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), activity: vi.fn(), recipients: vi.fn(),
  folders: vi.fn(async () => ({ success: true, data: [] })),
  approvalCandidates: vi.fn(async () => ({ success: true, data: [] })),
  approval: vi.fn(), updateFolder: vi.fn(), createFolder: vi.fn(), deleteFolder: vi.fn(async () => ({ success: true })),
}))
const heldFolderConfirm = vi.hoisted(() => ({ current: null as null | (() => unknown) }))
vi.mock('@/components/shared/confirm-dialog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/components/shared/confirm-dialog')>()
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => {
    if (props.open && props.description.startsWith('中の一括配信') && props.onConfirm) heldFolderConfirm.current = props.onConfirm
    return <actual.default {...props} />
  } }
})
const params = vi.hoisted(() => ({ value: new URLSearchParams() }))
vi.mock('@/lib/hq-broadcasts-api', () => ({ hqBroadcastsApi: hq }))
vi.mock('@/lib/staff-role', () => ({ useTenantWideAccess: () => true, useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => params.value }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))

import HqBroadcastList from './list'
import HqBroadcastDetail, { deliveryWayText } from './detail'

const target = (accountId: string, status: string, success: number, opened: number | null) => ({
  accountId, accountName: accountId, audienceCount: success, remaining: 1000, connected: true, paused: false, blockedReasons: [], excluded: false,
  broadcastId: `b-${accountId}`, failureReasons: [], status, version: 1, successCount: success, totalCount: success,
  openedCount: opened, clickedCount: opened == null ? null : 0, reactionCount: 0, retryableCount: 0, stopped: false,
})
const run = (id: string, title: string, targets: ReturnType<typeof target>[], extra: Record<string, unknown> = {}) => ({
  id, title, status: 'scheduled', version: 1, scheduledAt: null,
  input: { title, messageType: 'text', messageContent: '本文', audience: { kind: 'all' }, accountIds: [], accountTagIds: [], excludedAccountIds: [], requestId: id, scheduledAt: null },
  targets, ...extra,
})

beforeEach(() => {
  params.value = new URLSearchParams()
  document.documentElement.dataset.theme = 'v8'
  hq.folders.mockResolvedValue({ success: true, data: [] })
})
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })

describe('統括の一括配信の一覧（U4Eep0）', () => {
  it('新しい順（口の順）と古い順を入れ替える', async () => {
    hq.list.mockResolvedValue({ data: [run('r2', '新しい配信', [target('a', 'sent', 100, 50)]), run('r1', '古い配信', [target('a', 'sent', 100, 50)])] })
    render(<HqBroadcastList />)
    await screen.findByText('新しい配信')
    const titles = () => screen.getAllByRole('link').map((el) => el.textContent).filter((text) => text?.endsWith('配信'))
    expect(titles()).toEqual(['新しい配信', '古い配信'])
    fireEvent.click(screen.getByRole('button', { name: '並び' }))
    fireEvent.click(within(screen.getByRole('option', { name: '古い順' })).getByRole('button'))
    expect(titles()).toEqual(['古い配信', '新しい配信'])
    expect(screen.getByRole('button', { name: '並び' })).toBeTruthy()
  })

  it('平均の開封率は送った配信の開いた人÷届いた人。数えていない店があれば「—」', async () => {
    hq.list.mockResolvedValue({ data: [run('r1', 'A', [target('a', 'sent', 100, 50), target('b', 'sent', 100, 20)])] })
    render(<HqBroadcastList />)
    await screen.findByText('A')
    expect(screen.getByText('平均の開封率')).toBeTruthy()
    expect(screen.getByText('35')).toBeTruthy()
    cleanup()
    hq.list.mockResolvedValue({ data: [run('r1', 'B', [target('a', 'sent', 100, 50), target('b', 'sent', 100, null)])] })
    render(<HqBroadcastList />)
    await screen.findByText('B')
    expect(screen.getByText('まだ数えていません')).toBeTruthy()
  })

  it('配信日時の下に「予約」を重ねない（状態の札にあるので日時だけの1行）', async () => {
    hq.list.mockResolvedValue({ data: [run('r1', '予約した配信', [target('a', 'scheduled', 0, null)], { scheduledAt: '2026-09-10T01:00:00.000Z' })] })
    render(<HqBroadcastList />)
    const row = (await screen.findByText('予約した配信')).closest('tr')
    const cells = within(row as HTMLElement).getAllByRole('cell')
    expect(cells[1].textContent).toContain('予約中')
    expect(cells[3].textContent).not.toContain('予約')
  })

  it('まだ1件も無いときもフォルダの作成操作を残し、空一覧の入口からも作成できる', async () => {
    hq.list.mockResolvedValue({ data: [] })
    render(<HqBroadcastList />)
    await screen.findByText('一括配信はまだありません')
    expect(screen.getByRole('link', { name: '最初の一括配信を作る' }).getAttribute('href')).toBe('/hq/broadcasts/new')
    const folders = document.querySelector('aside[aria-label="フォルダ"]') as HTMLElement
    expect(within(folders).getByRole('link', { name: '配信を作る' }).getAttribute('href')).toBe('/hq/broadcasts/new')
    expect(document.querySelector('[data-template-region="toolbar"] a[href="/hq/broadcasts/new"]')).toBeTruthy()
    cleanup()
    hq.list.mockResolvedValue({ data: [run('r1', 'ある配信', [target('a', 'sent', 100, 50)])] })
    render(<HqBroadcastList />)
    await screen.findByText('ある配信')
    expect(screen.getAllByText('配信を作る').length).toBeGreaterThan(0)
  })

  it('100件を超える一括配信があるときは最後の行の日時＋ID（afterAt＋afterId）で続きを取り、途中で先頭が増減しても抜けなく表示する', async () => {
    const allRuns = Array.from({ length: 102 }, (_, index) => {
      const ts = new Date(Date.parse('2026-10-10T12:00:00.000Z') - index * 60_000).toISOString()
      return run(
        `r-${String(index + 1).padStart(3, '0')}`,
        index === 100 ? '101件目の過去配信' : index === 101 ? '102件目の過去配信' : `配信${index + 1}`,
        [target('a', 'sent', 10, 5)],
        { createdAt: ts },
      )
    })
    hq.list.mockImplementation(async (query?: { afterAt?: string; afterId?: string }) => {
      // 2ページ目取得時に先頭1件が削除されていても、境界キー（afterAt＋afterId）なら101件目を飛ばさない
      const live = query?.afterId ? allRuns.slice(1) : allRuns
      const filtered = query?.afterId && query.afterAt !== undefined
        ? live.filter((item) => {
            const at = (item as unknown as { createdAt: string }).createdAt
            return at < query.afterAt! || (at === query.afterAt! && item.id < query.afterId!)
          })
        : live
      const slice = filtered.slice(0, 100)
      const hasMore = filtered.length > 100
      const last = slice.at(-1) as (typeof allRuns)[number] | undefined
      return {
        success: true,
        data: slice,
        pagination: {
          total: live.length,
          limit: 100,
          cursor: 0,
          hasMore,
          nextCursor: hasMore ? '100' : null,
          nextKey: hasMore && last ? { at: (last as unknown as { createdAt: string }).createdAt, id: last.id } : null,
        },
      }
    })
    render(<HqBroadcastList />)
    await screen.findByText('配信1')
    expect(hq.list).toHaveBeenNthCalledWith(1)
    expect(hq.list).toHaveBeenNthCalledWith(2, {
      afterAt: (allRuns[99] as unknown as { createdAt: string }).createdAt,
      afterId: 'r-100',
    })
    fireEvent.change(screen.getByLabelText('タイトル・内容で探す'), { target: { value: '101件目の過去配信' } })
    expect(await screen.findByText('101件目の過去配信')).toBeTruthy()
  })

  it('5,000件を超えたときは「一覧は全部ではありません」と「続きを読む」を出し、未読行がある間は検索・フォルダで「該当なし」と言わない', async () => {
    const allRuns = Array.from({ length: 5002 }, (_, index) => {
      const ts = new Date(Date.parse('2026-10-10T12:00:00.000Z') - index * 1_000).toISOString()
      return run(
        `cap-${String(index + 1).padStart(4, '0')}`,
        index === 5001 ? '末尾5002件目の配信' : `配信${index + 1}`,
        [target('a', 'sent', 10, 5)],
        { createdAt: ts },
      )
    })
    hq.list.mockImplementation(async (query?: { afterAt?: string; afterId?: string }) => {
      const filtered = query?.afterId && query.afterAt !== undefined
        ? allRuns.filter((item) => {
            const at = (item as unknown as { createdAt: string }).createdAt
            return at < query.afterAt! || (at === query.afterAt! && item.id < query.afterId!)
          })
        : allRuns
      const slice = filtered.slice(0, 100)
      const hasMore = filtered.length > 100
      const last = slice.at(-1)
      return {
        success: true,
        data: slice,
        pagination: {
          total: allRuns.length,
          limit: 100,
          cursor: 0,
          hasMore,
          nextCursor: hasMore ? '100' : null,
          nextKey: hasMore && last ? { at: (last as unknown as { createdAt: string }).createdAt, id: last.id } : null,
        },
      }
    })
    render(<HqBroadcastList />)
    await screen.findByText('配信1')
    expect(hq.list).toHaveBeenCalledTimes(50)
    expect(await screen.findByText(/一覧は全部ではありません（5,000件まで表示中／全5,002件）/)).toBeTruthy()

    // 未読の5,002件目を探したとき、「該当なし」と断定せず「読み込み済みの範囲には一致する一括配信がありません」＋「続きを読む」を出す
    fireEvent.change(screen.getByLabelText('タイトル・内容で探す'), { target: { value: '末尾5002件目の配信' } })
    expect(await screen.findByText('読み込み済みの範囲には一致する一括配信がありません')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: '続きを読む' })[0]!)
    expect(await screen.findByText('末尾5002件目の配信')).toBeTruthy()
    expect(screen.queryByText(/一覧は全部ではありません/)).toBeNull()
  })
})

describe('統括の一括配信の詳細（M2tJM）', () => {
  it('URLに対象が無いときは詳細の内容を表示せず、一覧へ戻る案内を出す', async () => {
    params.value = new URLSearchParams()
    render(<HqBroadcastDetail />)
    expect(await screen.findByText('開く一括配信が指定されていません')).toBeTruthy()
    expect(screen.getByRole('link', { name: '一括配信の一覧へ戻る' })).toBeTruthy()
    expect(screen.queryByText('配信した設定')).toBeNull()
  })

  it('送ったあとは 下書き・送信中・送信済み の帯（予約しない配信は予約中を省く）と、一部の店が失敗した札', async () => {
    params.value = new URLSearchParams('id=r1')
    hq.get.mockResolvedValue({ data: run('r1', '送った配信', [target('a', 'sent', 100, 50), target('b', 'failed', 0, 0)]) })
    render(<HqBroadcastDetail />)
    const rail = await screen.findByRole('list', { name: '配信の状態' })
    const labels = within(rail).getAllByRole('listitem').map((item) => item.textContent)
    expect(labels).toEqual(['下書き', '送信中', '送信済み', '失敗あり'])
    expect(within(rail).getByText('送信済み').getAttribute('aria-current')).toBe('step')
    await waitFor(() => expect(screen.getByText('一斉配信（分割なし）')).toBeTruthy())
  })

  it('予約した配信は予約中の段を出す', async () => {
    params.value = new URLSearchParams('id=r2')
    hq.get.mockResolvedValue({ data: run('r2', '予約した配信', [target('a', 'scheduled', 0, null)], { scheduledAt: '2026-01-15T02:00:00.000Z' }) })
    render(<HqBroadcastDetail />)
    const rail = await screen.findByRole('list', { name: '配信の状態' })
    expect(within(rail).getByText('予約中').getAttribute('aria-current')).toBe('step')
    expect(screen.getByRole('heading', { name: '配信の設定' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '配信した設定' })).toBeNull()
    expect(screen.getByText('送る日時')).toBeTruthy()
    expect(screen.queryByText('送った日時')).toBeNull()
  })

  it('未送信の下書きでは「配信の設定」、送信済みでは「配信した設定」を表示する', async () => {
    hq.approval.mockResolvedValue({ success: true, data: { gate: { required: false, singleOperator: false, recipientCount: 0 }, approval: { status: 'not_required' } } })
    params.value = new URLSearchParams('id=r-draft')
    hq.get.mockResolvedValue({ data: run('r-draft', '下書きの配信', [target('a', 'prepared', 0, null)], { status: 'prepared', scheduledAt: '2026-01-15T02:00:00.000Z' }) })
    render(<HqBroadcastDetail />)
    expect(await screen.findByRole('heading', { name: '配信の設定' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '配信した設定' })).toBeNull()
    expect(screen.getByRole('complementary', { name: '配信の設定とメッセージ' })).toBeTruthy()
    expect(screen.getByText('送る日時')).toBeTruthy()
    cleanup()

    params.value = new URLSearchParams('id=r-sent')
    hq.get.mockResolvedValue({ data: run('r-sent', '送った配信', [target('a', 'sent', 100, 50)], { status: 'scheduled', scheduledAt: '2026-01-15T02:00:00.000Z' }) })
    render(<HqBroadcastDetail />)
    expect(await screen.findByRole('heading', { name: '配信した設定' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: '配信の設定' })).toBeNull()
    expect(screen.getByRole('complementary', { name: '配信した設定とメッセージ' })).toBeTruthy()
    expect(screen.getByText('送った日時')).toBeTruthy()
  })

  const startedCases = [
    { name: '一部送信済み・残り送信中', status: 'scheduled', targets: [target('a', 'sent', 100, 50), target('b', 'sending', 0, null)] },
    { name: '成功がまだ0人の送信中', status: 'scheduled', targets: [target('a', 'sending', 0, null)] },
    { name: '一部送信済みで途中停止', status: 'stopped', targets: [target('a', 'sent', 100, 50), { ...target('b', 'sending', 0, null), stopped: true }] },
    { name: 'アカウント側だけ停止', status: 'scheduled', targets: [target('a', 'sent', 100, 50), { ...target('b', 'sending', 0, null), stopped: true }] },
    { name: '送信前に停止', status: 'stopped', targets: [target('a', 'scheduled', 0, null)] },
    { name: '一部失敗・残り待機中', status: 'scheduled', targets: [target('a', 'partial_failed', 40, null), target('b', 'scheduled', 0, null)] },
    { name: '取り消した配信', status: 'cancelled', targets: [target('a', 'scheduled', 0, null)] },
  ]
  it.each(startedCases.flatMap(state => [null, '2026-01-15T02:00:00.000Z'].flatMap(scheduledAt =>
    [0, 30].map(minutes => ({ ...state, scheduledAt, minutes })))))('$name・日時$scheduledAt・分割$minutesでは未送信の予定と案内しない', async ({ name, status, targets, scheduledAt, minutes }) => {
    params.value = new URLSearchParams('id=started')
    const input = { ...run('started', name, targets).input, scheduledAt, stealthSpreadMinutes: minutes }
    hq.get.mockResolvedValue({ data: run('started', name, targets, { status, scheduledAt, input }) })
    render(<HqBroadcastDetail />)
    const aside = await screen.findByRole('complementary', { name: '配信の設定とメッセージ' })
    expect(within(aside).getByRole('heading', { name: '配信の設定' })).toBeTruthy()
    expect(within(aside).getByText('配信日時')).toBeTruthy()
    expect(within(aside).queryByText('送る日時')).toBeNull()
    expect(within(aside).queryByText('送った日時')).toBeNull()
    expect(within(aside).getByText(minutes ? '30分で分割' : '一斉配信（分割なし）')).toBeTruthy()
    expect(aside.textContent).not.toMatch(/すぐ送る|分けて送る/)
    expect(screen.queryByText(/に送る予定/)).toBeNull()
    if (!scheduledAt) expect(screen.getAllByText('即時配信').length).toBeGreaterThan(0)
  })

  it('除外中の送信済みアカウントがあっても、残る対象が未送信なら予定として案内する', async () => {
    params.value = new URLSearchParams('id=scheduled')
    hq.get.mockResolvedValue({ data: run('scheduled', '未送信の配信', [
      { ...target('a', 'sent', 100, 50), excluded: true }, target('b', 'scheduled', 0, null),
    ], { scheduledAt: '2026-01-15T02:00:00.000Z' }) })
    render(<HqBroadcastDetail />)
    const aside = await screen.findByRole('complementary', { name: '配信の設定とメッセージ' })
    expect(within(aside).getByText('送る日時')).toBeTruthy()
    expect(screen.getByText(/に送る予定/)).toBeTruthy()
  })

  it.each([null, '2026-01-15T02:00:00.000Z'].flatMap(scheduledAt =>
    [0, 30].map(minutes => ({ scheduledAt, minutes }))))('送信完了・日時$scheduledAt・分割$minutesは実績として案内する', async ({ scheduledAt, minutes }) => {
    params.value = new URLSearchParams('id=completed')
    const targets = [target('a', 'sent', 100, 50), target('b', 'sent', 200, 100)]
    const input = { ...run('completed', '送信完了', targets).input, scheduledAt, stealthSpreadMinutes: minutes }
    hq.get.mockResolvedValue({ data: run('completed', '送信完了', targets, { scheduledAt, input }) })
    render(<HqBroadcastDetail />)
    const aside = await screen.findByRole('complementary', { name: '配信した設定とメッセージ' })
    expect(within(aside).getByRole('heading', { name: '配信した設定' })).toBeTruthy()
    expect(within(aside).getByText('送った日時').nextElementSibling?.textContent)
      .toBe(scheduledAt ? '1月15日（木）11:00' : 'すぐに送信')
    expect(within(aside).getByText(minutes ? '30分で分割' : '一斉配信（分割なし）')).toBeTruthy()
    expect(aside.textContent).not.toMatch(/日時の指定なし|すぐ送る|分けて送る/)
    expect(screen.queryByText(/に送る予定/)).toBeNull()
  })

  it('送り方：分けて送る分数があればその分数', () => {
    expect(deliveryWayText({ stealthSpreadMinutes: 30 }, true)).toBe('30分で分割')
    expect(deliveryWayText({}, false)).toBe('すぐに全員へ')
  })

  it('承認待ちの下書きは見出しの状態札も配信の状態の帯に合わせて承認待ちを出し、取り消し後は下書きへ戻る', async () => {
    params.value = new URLSearchParams('id=r-pending')
    let approvalStatus: 'pending' | 'cancelled' = 'pending'
    hq.get.mockResolvedValue({ data: run('r-pending', '承認待ちの一括配信', [target('a', 'prepared', 0, null)], { status: 'prepared' }) })
    hq.approval.mockImplementation(async () => ({
      success: true,
      data: {
        gate: { required: true, singleOperator: false, recipientCount: 1500, threshold: 1000, operatorCount: 2 },
        viewer: { isApprover: false, canApprove: false, isRequester: approvalStatus === 'pending' },
        approval: { status: approvalStatus, requestedByStaffId: 's1', requestedAt: '2026-09-25T10:00:00+09:00', approverStaffId: 's2', note: null, decidedByStaffId: null, decidedAt: null, rejectReason: null, confirmedCount: 1500 },
      },
    }))
    ;(hq as Record<string, unknown>).cancelApproval = vi.fn(async () => {
      approvalStatus = 'cancelled'
      return { success: true, data: {} }
    })

    render(<HqBroadcastDetail />)
    const rail = await screen.findByRole('list', { name: '配信の状態' })
    await waitFor(() => expect(within(rail).getByText('承認待ち').getAttribute('aria-current')).toBe('step'))
    const titleRow = screen.getByRole('heading', { level: 1 }).parentElement as HTMLElement
    expect(within(titleRow).getByText('承認待ち')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '依頼を取り消す' }))
    await waitFor(() => expect(within(rail).getByText('下書き').getAttribute('aria-current')).toBe('step'))
    expect(within(titleRow).queryByText('承認待ち')).toBeNull()
    expect(within(titleRow).getByText('下書き')).toBeTruthy()
  })
})

it('閉じた統括配信フォルダの古い確定は削除しない', async () => {
  hq.folders.mockResolvedValue({ success: true, data: [{ id: 'f1', name: 'キャンペーン', revision: 1, item_count: 0, color: '#3b82f6' }] } as never)
  hq.list.mockResolvedValue({ data: [] }); hq.deleteFolder.mockClear()
  render(<HqBroadcastList />)
  fireEvent.click(await screen.findByRole('button', { name: 'フォルダ「キャンペーン」の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '削除する' }))
  const held = heldFolderConfirm.current!
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'キャンセル' }))
  await held()
  expect(hq.deleteFolder).not.toHaveBeenCalled()
})

it('統括配信のフォルダ削除前に環境を示す', async () => {
  hq.folders.mockResolvedValue({ success: true, data: [{ id: 'f1', name: 'キャンペーン', revision: 1, item_count: 0, color: '#3b82f6' }] } as never)
  hq.list.mockResolvedValue({ data: [] })
  render(<HqBroadcastList />)
  fireEvent.click(await screen.findByRole('button', { name: 'フォルダ「キャンペーン」の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '削除する' }))
  expect(screen.getByRole('alertdialog').textContent).toContain('環境')
})

it('統括のフォルダは色の保存に失敗しても窓を残し、再試行・読み直し後にも色が残る', async () => {
  let saved = { id: 'f1', name: 'キャンペーン', revision: 1, item_count: 0, color: '#3b82f6' }
  hq.folders.mockImplementation(async () => ({ success: true, data: [saved] } as never))
  hq.list.mockResolvedValue({ data: [] })
  hq.updateFolder.mockRejectedValueOnce(new Error('保存できませんでした')).mockImplementationOnce(async (id, name, version, color) => {
    saved = { ...saved, name, color, revision: version + 1 }
    return { success: true, data: saved }
  })
  render(<HqBroadcastList />)
  await screen.findByRole('button', { name: 'フォルダ「キャンペーン」の操作' })
  fireEvent.click(screen.getByRole('button', { name: 'フォルダ「キャンペーン」の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '色を変更する' }))
  const dialog = within(screen.getByRole('dialog', { name: 'フォルダを編集する' }))
  expect(screen.getAllByRole('radio')).toHaveLength(9) // フォルダ色は9色のみで、色なしは選べない。
  fireEvent.click(screen.getByRole('radio', { name: 'ピンク' }))
  fireEvent.click(dialog.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(dialog.getByRole('alert').textContent).toContain('保存できませんでした'))
  expect(dialog.getByRole('radio', { name: 'ピンク' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(dialog.getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(hq.updateFolder).toHaveBeenLastCalledWith('f1', 'キャンペーン', 1, '#ec4899')
  cleanup()
  render(<HqBroadcastList />)
  await screen.findByRole('button', { name: 'フォルダ「キャンペーン」の操作' })
  expect((document.querySelector('nav svg.lucide-folder') as SVGElement).style.color).toBe('#ec4899')
})

it('選ばれていない一括配信に架空の配信設定を出さない', async () => {
  params.value = new URLSearchParams()
  render(<HqBroadcastDetail />)
  expect(await screen.findByText('開く一括配信が指定されていません')).toBeTruthy()
  expect(screen.queryByRole('complementary', { name: '配信した設定とメッセージ' })).toBeNull()
  expect(screen.queryByText('テキスト 1通')).toBeNull()
})

it('対象を切り替えたら、前の一括配信の設定を読み込み中に残さない', async () => {
  hq.get.mockReset().mockResolvedValueOnce({ data: run('old-run', '前の配信', [target('a', 'sent', 10, 5)]) })
  params.value = new URLSearchParams('id=old-run')
  const view = render(<HqBroadcastDetail />)
  await screen.findByRole('heading', { name: /前の配信/ })
  let finish!: (response: { data: ReturnType<typeof run> }) => void
  hq.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  params.value = new URLSearchParams('id=new-run')
  view.rerender(<HqBroadcastDetail />)
  expect(screen.queryByRole('heading', { name: /前の配信/ })).toBeNull()
  expect(screen.queryByRole('complementary', { name: '配信した設定とメッセージ' })).toBeNull()
  finish({ data: run('new-run', '次の配信', [target('b', 'sent', 20, 10)]) })
  expect(await screen.findByRole('heading', { name: /次の配信/ })).toBeTruthy()
})
it('統括の一括配信のフォルダ名を編集中は移動前に確認する', async () => {
  window.history.replaceState(null, '', '/hq/broadcasts')
  hq.list.mockResolvedValue({ data: [run('r1', 'ある配信', [target('a', 'sent', 100, 50)])] })
  render(<><HqBroadcastList /><a href="/events">イベントへ</a></>)
  await screen.findByText('ある配信')
  fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'フォルダ名' }), { target: { value: '連絡' } })
  fireEvent.click(screen.getByRole('link', { name: 'イベントへ' }))
  expect(await screen.findByRole('dialog', { name: '保存していない変更があります' })).toBeTruthy()
})

it('統括のフォルダ窓をキャンセルすると確認は1回だけで閉じる', async () => {
  window.history.replaceState(null, '', '/hq/broadcasts')
  hq.list.mockResolvedValue({ data: [run('r1', 'ある配信', [target('a', 'sent', 100, 50)])] })
  render(<HqBroadcastList />)
  await screen.findByText('ある配信')
  fireEvent.click(screen.getByRole('button', { name: 'フォルダを追加' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'フォルダ名' }), { target: { value: '連絡' } })
  fireEvent.click(within(screen.getByRole('dialog', { name: 'フォルダを追加' })).getByRole('button', { name: 'キャンセル' }))
  expect(screen.getAllByRole('dialog', { name: '保存していない変更があります' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '保存せずに閉じる' }))
  expect(screen.queryByRole('dialog', { name: '保存していない変更があります' })).toBeNull()
  expect(screen.queryByRole('dialog', { name: 'フォルダを追加' })).toBeNull()
})


it('操作記録は未知の種類でも画面を開き、案内と既知の記録を表示する', async () => {
  params.value = new URLSearchParams('id=r1&tab=activity')
  hq.get.mockResolvedValue({ data: run('r1', '送った配信', [target('a', 'sent', 100, 50)]) })
  hq.activity.mockResolvedValue({ data: { rows: ['scheduled', 'constructor', 'toString', '__proto__', 'future'].map((action, index) => ({ id: String(index), accountId: 'a', actorId: 'staff', action, createdAt: '2026-11-26T00:00:00Z' })), nextCursor: null } })
  render(<HqBroadcastDetail />)
  const section = await screen.findByRole('region', { name: '記録' })
  await within(section).findByText('送信を予約した')
  expect(within(section).getAllByText('操作')).toHaveLength(4)
})

it('統括の一覧と詳細で結果不明の配信を失敗や送信済みとせず「確認が必要」と案内を出す', async () => {
  const mediaSpy = vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: false,
    media: '(max-width: 1280px)',
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaQueryList)
  try {
    const unknownTarget = {
      ...target('shop-a', 'needs_confirmation', 0, null),
      totalCount: 2,
      unknownCount: 2,
      failureReasons: [{ code: 'delivery_unknown', label: 'LINEの応答なし（届いたか確認が必要）', count: 2, retryable: false }],
    }
    const unknownRun = run('r-unknown', '確認が必要な一括配信', [unknownTarget])
    hq.list.mockResolvedValue({ data: [unknownRun] })
    render(<HqBroadcastList />)
    const listRow = (await screen.findByText('確認が必要な一括配信')).closest('tr')!
    expect(within(listRow).getByText('確認が必要')).toBeTruthy()
    expect(within(listRow).getByText('確認が必要なアカウント 1')).toBeTruthy()
    expect(within(listRow).queryByText(/失敗したアカウント/)).toBeNull()
    expect(within(listRow).queryByText('送信済み')).toBeNull()

    cleanup()
    params.value = new URLSearchParams('id=r-unknown')
    hq.get.mockResolvedValue({ data: unknownRun })
    render(<HqBroadcastDetail />)
    await screen.findByText('2件は届いたか確かめられませんでした。LINE の側で確かめてください。')
    const rail = screen.getByRole('list', { name: '配信の状態' })
    expect(within(rail).getByText('確認が必要')).toBeTruthy()
    expect(screen.getByText(/失敗 0 人・確認が必要 2 人/)).toBeTruthy()
    expect(screen.getByText('確認が必要な理由')).toBeTruthy()
    const storeRow = screen.getAllByText('shop-a').map((el) => el.closest('tr')).find(Boolean)!
    expect(within(storeRow).getByText('確認が必要')).toBeTruthy()
    expect(within(storeRow).queryByText('失敗')).toBeNull()

    cleanup()
    params.value = new URLSearchParams('id=r-unknown&tab=recipients')
    hq.recipients.mockResolvedValue({ data: { rows: [{ friendId: 'f1', displayName: '山田花子', state: 'unknown', sentAt: null, errorCode: 'record_failed' }], total: 1, nextCursor: null } })
    render(<HqBroadcastDetail />)
    await screen.findByText('山田花子')
    expect(screen.getByText('確認が必要（送達不明）')).toBeTruthy()
  } finally {
    mediaSpy.mockRestore()
  }
})

it('統括一覧の上の「届いた人数」には確認が必要な配信の確定分も含め、確認が必要な人数は別に出す', async () => {
  const needsCheckTarget = {
    ...target('shop-a', 'needs_confirmation', 100, null),
    totalCount: 101,
    unknownCount: 1,
    failureReasons: [{ code: 'delivery_unknown', label: 'LINEの応答なし（届いたか確認が必要）', count: 1, retryable: false }],
  }
  const sentTarget = target('shop-b', 'sent', 50, null)
  hq.list.mockResolvedValue({
    data: [
      run('r-needs-check', '100人確定＋1人不明', [needsCheckTarget]),
      run('r-sent', '通常の送信済み', [sentTarget]),
    ],
  })
  render(<HqBroadcastList />)
  await screen.findByText('100人確定＋1人不明')
  expect(screen.getByText('150人に届いた・確認が必要 1人')).toBeTruthy()
  expect(screen.getByText('失敗したアカウント 0件・確認が必要 1件')).toBeTruthy()
})
