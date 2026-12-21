import { getPageAction } from '@/test-utils/page-action'
import { pickAutomationTag } from '@/test-utils/automation-v8-interactions'
// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const createDraft = vi.hoisted(() => vi.fn())
const updateDraft = vi.hoisted(() => vi.fn())
const publishDraft = vi.hoisted(() => vi.fn())
const resources = vi.hoisted(() => vi.fn())
const getDraft = vi.hoisted(() => vi.fn())
const summaries = vi.hoisted(() => vi.fn())
const permission = vi.hoisted(() => ({ value: true }))
const listExisting = vi.hoisted(()=>vi.fn().mockResolvedValue({success:true,data:[]}))
vi.mock('./automation-dialogs', async importOriginal => {
  const actual = await importOriginal<typeof import('./automation-dialogs')>()
  return { ...actual, AutomationDialogs: (props: Parameters<typeof actual.AutomationDialogs>[0]) => {
    summaries(props.actionSummary)
    return <actual.AutomationDialogs {...props} />
  } }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account' }) }))
vi.mock('@/components/automations/use-common-action-permission', () => ({ useCanManageCommonActions: () => permission.value }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [{ id: 'tag', name: '予約希望' }] }) }, tagGroups: { ...actual.api.tagGroups, list: vi.fn().mockResolvedValue({ success: true, data: [] }) }, automations: {
    ...actual.api.automations,
    createDraftFromTemplate: createDraft,
    updateDraft,
    publishDraft,
    list: listExisting,
    draftResources: resources,
    getDraft,
    audiencePreview: vi.fn().mockResolvedValue({ success: true, data: { matched: 0, total: 0 } }),
  } } }
})

import { NewAutomationV8 } from './create'

beforeEach(() => {
  permission.value = true
  resources.mockReset().mockResolvedValue({ success: true, data: { tags: [{ id: 'tag', name: '予約希望' }], scenarios: [], commonActions: [] } })
  getDraft.mockReset()
  summaries.mockClear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/automations/new')
  vi.stubGlobal('sessionStorage', window.sessionStorage)
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

it('名前の誤りは欄だけに出し、処理の誤りは設定を開いて選ぶ欄へ移る', async () => {
  render(<NewAutomationV8 />)
  const save = getPageAction({ name: '下書きを保存' })
  fireEvent.click(save)
  const name = screen.getByRole('textbox', { name: '名前', exact: true })
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getAllByText('ルール名を入力してください')).toHaveLength(1)
  expect(createDraft).not.toHaveBeenCalled()

  fireEvent.change(name, { target: { value: '予約のお礼' } })
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  const tag = await screen.findByRole('button', { name: '自動化で付けるタグ：選択する' })
  await waitFor(() => expect(document.activeElement).toBe(tag))
  expect(tag.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getAllByText('付けるタグを選んでください')).toHaveLength(1)
  expect(createDraft).not.toHaveBeenCalled()
})

it('WEB-120: 名前を変えてキャンセルすると、入力を残して未保存を確認する', async () => {
  render(<NewAutomationV8 />)
  const name = screen.getByRole('textbox', { name: '名前', exact: true })
  fireEvent.change(name, { target: { value: '予約のお礼' } })
  fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
  expect(await screen.findByRole('dialog', { name: /保存していない変更/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
  expect((screen.getByRole('textbox', { name: '名前', exact: true }) as HTMLInputElement).value).toBe('予約のお礼')
})

it('WEB-120: 何も変えていないキャンセルは未保存の確認を出さない', () => {
  render(<NewAutomationV8 />)
  fireEvent.click(screen.getByRole('link', { name: 'キャンセル' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

it('既存ルールの取得失敗を重複なしとして隠さず、再取得する',async()=>{
 listExisting.mockRejectedValueOnce(new Error('fixture failure')).mockResolvedValue({success:true,data:[{id:'existing',eventType:'friend_added'}]})
 render(<NewAutomationV8/>)
 const error=await screen.findByText('既存のルールを読み込めませんでした')
 fireEvent.click(error.closest('[data-list-state="error"]')!.querySelector('button')!)
 await waitFor(()=>expect(screen.queryByText('既存のルールを読み込めませんでした')).toBeNull())
 expect(listExisting).toHaveBeenCalledTimes(2)
})


it('閲覧のみの人には保存と公開を出さず、入力した内容も送らない', async () => {
  permission.value = false
  render(<NewAutomationV8 />)
  expect(screen.queryByRole('button', { name: '下書きを保存' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'つくって動かす' })).toBeNull()
  expect(createDraft).not.toHaveBeenCalled()
})


it.each(['ready', 'loading', 'failed'] as const)('タグIDが空なら%sでも未選択を示し、保存を始めない', async state => {
  if (state === 'loading') resources.mockImplementationOnce(() => new Promise(() => {}))
  if (state === 'failed') resources.mockRejectedValueOnce(new Error('resources unavailable'))
  render(<NewAutomationV8 />)
  await waitFor(() => expect(resources).toHaveBeenCalledTimes(1))
  expect(screen.getByText('友だちになったら、タグ（未選択）を付けます。')).toBeTruthy()
  expect(summaries.mock.lastCall?.[0]).toBe('タグ（未選択）')
  fireEvent.change(screen.getByRole('textbox', { name: '名前', exact: true }), { target: { value: '未選択の確認' } })
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  expect(await screen.findByText('付けるタグを選んでください')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'この内容で動かし始めますか' })).toBeNull()
  expect(createDraft).not.toHaveBeenCalled()
})

it.each(['loading', 'failed', 'missing', 'empty-name', 'named'] as const)('保存済み非空IDを%sで未選択に読み替えず、確認へ同じ要約を渡す', async state => {
  if (state === 'loading') resources.mockImplementationOnce(() => new Promise(() => {}))
  else if (state === 'failed') resources.mockRejectedValueOnce(new Error('resources unavailable'))
  else resources.mockResolvedValueOnce({ success: true, data: { tags: state === 'missing' ? [] : [{ id: 'retained-tag', name: state === 'empty-name' ? '' : '予約希望' }], scenarios: [], commonActions: [] } })
  getDraft.mockResolvedValueOnce({ success: true, data: {
    id: 'summary-draft', draftVersionId: 'v1', name: 'タグの確認', description: null,
    eventType: 'friend_add', triggerConfig: {}, conditions: {},
    actions: [{ id: 'tag-step', type: 'add_tag', params: { tagId: 'retained-tag' }, onFailure: 'stop' }],
  } })
  window.history.replaceState(null, '', '/automations/new?draft=summary-draft')
  render(<NewAutomationV8 />)
  await waitFor(() => expect((screen.getByRole('textbox', { name: '名前', exact: true }) as HTMLInputElement).value).toBe('タグの確認'))
  const named = state === 'named'
  await waitFor(() => expect(summaries.mock.lastCall?.[0]).toBe(named ? 'タグ「予約希望」を付ける' : '選んだタグを付ける'))
  expect(screen.getByText(named ? '友だちになったら、タグ「予約希望」を付けます。' : '友だちになったら、タグを付けます。')).toBeTruthy()
  expect(screen.queryByText(/タグ（未選択）/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  const confirm = await screen.findByRole('dialog', { name: 'この内容で動かし始めますか' })
  expect(confirm.textContent).toContain(named ? 'タグ「予約希望」を付ける' : '選んだタグを付ける')
  expect(getDraft).toHaveBeenCalledWith('summary-draft', 'account')
  expect(createDraft).not.toHaveBeenCalled()
})

it.each(['ready', 'loading', 'failed'] as const)('シナリオIDが空なら%sでも未選択を示し、保存を始めない', async state => {
  if (state === 'loading') resources.mockImplementationOnce(() => new Promise(() => {}))
  if (state === 'failed') resources.mockRejectedValueOnce(new Error('resources unavailable'))
  getDraft.mockResolvedValueOnce({ success: true, data: {
    id: 'scenario-draft', draftVersionId: 'v1', name: 'シナリオの確認', description: null,
    eventType: 'friend_add', triggerConfig: {}, conditions: {},
    actions: [{ id: 'scenario-step', type: 'start_scenario', params: {}, onFailure: 'stop' }],
  } })
  window.history.replaceState(null, '', '/automations/new?draft=scenario-draft')
  render(<NewAutomationV8 />)
  await waitFor(() => expect((screen.getByRole('textbox', { name: '名前', exact: true }) as HTMLInputElement).value).toBe('シナリオの確認'))
  expect(screen.getByText('友だちになったら、シナリオ（未選択）を始めます。')).toBeTruthy()
  expect(summaries.mock.lastCall?.[0]).toBe('シナリオ（未選択）')
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  expect(await screen.findByText('始めるシナリオを選んでください')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'この内容で動かし始めますか' })).toBeNull()
  expect(createDraft).not.toHaveBeenCalled()
})

it.each(['ready', 'loading', 'failed'] as const)('共通アクションIDが空なら%sでも未選択を示し、保存を始めない', async state => {
  if (state === 'loading') resources.mockImplementationOnce(() => new Promise(() => {}))
  if (state === 'failed') resources.mockRejectedValueOnce(new Error('resources unavailable'))
  getDraft.mockResolvedValueOnce({ success: true, data: {
    id: 'common-action-draft', draftVersionId: 'v1', name: '共通アクションの確認', description: null,
    eventType: 'friend_add', triggerConfig: {}, conditions: {},
    actions: [{ id: 'common-action-step', type: 'common_action', params: {}, onFailure: 'stop' }],
  } })
  window.history.replaceState(null, '', '/automations/new?draft=common-action-draft')
  render(<NewAutomationV8 />)
  await waitFor(() => expect((screen.getByRole('textbox', { name: '名前', exact: true }) as HTMLInputElement).value).toBe('共通アクションの確認'))
  expect(screen.getByText('友だちになったら、共通アクション（未選択）を実行します。')).toBeTruthy()
  expect(summaries.mock.lastCall?.[0]).toBe('共通アクション（未選択）')
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  expect(await screen.findByText('使う共通アクションを選んでください')).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'この内容で動かし始めますか' })).toBeNull()
  expect(createDraft).not.toHaveBeenCalled()
})

it.each(['loading', 'failed', 'missing', 'empty-name', 'named'] as const)('保存済みシナリオ非空IDを%sで未選択に読み替えず、確認へ同じ要約を渡す', async state => {
  if (state === 'loading') resources.mockImplementationOnce(() => new Promise(() => {}))
  else if (state === 'failed') resources.mockRejectedValueOnce(new Error('resources unavailable'))
  else resources.mockResolvedValueOnce({ success: true, data: { tags: [], scenarios: state === 'missing' ? [] : [{ id: 'retained-scenario', name: state === 'empty-name' ? '' : '来店フォロー' }], commonActions: [] } })
  getDraft.mockResolvedValueOnce({ success: true, data: {
    id: 'scenario-draft', draftVersionId: 'v1', name: 'シナリオの確認', description: null,
    eventType: 'friend_add', triggerConfig: {}, conditions: {},
    actions: [{ id: 'scenario-step', type: 'start_scenario', params: { scenarioId: 'retained-scenario' }, onFailure: 'stop' }],
  } })
  window.history.replaceState(null, '', '/automations/new?draft=scenario-draft')
  render(<NewAutomationV8 />)
  await waitFor(() => expect((screen.getByRole('textbox', { name: '名前', exact: true }) as HTMLInputElement).value).toBe('シナリオの確認'))
  const named = state === 'named'
  await waitFor(() => expect(summaries.mock.lastCall?.[0]).toBe(named ? 'シナリオ「来店フォロー」を始める' : 'シナリオを始める'))
  expect(screen.getByText(named ? '友だちになったら、シナリオ「来店フォロー」を始めます。' : '友だちになったら、シナリオを始めます。')).toBeTruthy()
  expect(screen.queryByText(/シナリオ（未選択）/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  const confirm = await screen.findByRole('dialog', { name: 'この内容で動かし始めますか' })
  expect(confirm.textContent).toContain(named ? 'シナリオ「来店フォロー」を始める' : 'シナリオを始める')
  expect(getDraft).toHaveBeenCalledWith('scenario-draft', 'account')
  expect(createDraft).not.toHaveBeenCalled()
})

it.each(['loading', 'failed', 'missing', 'empty-name', 'named'] as const)('保存済み共通アクション非空IDを%sで未選択に読み替えず、確認へ同じ要約を渡す', async state => {
  if (state === 'loading') resources.mockImplementationOnce(() => new Promise(() => {}))
  else if (state === 'failed') resources.mockRejectedValueOnce(new Error('resources unavailable'))
  else resources.mockResolvedValueOnce({ success: true, data: { tags: [], scenarios: [], commonActions: state === 'missing' ? [] : [{ id: 'retained-common-action', name: state === 'empty-name' ? '' : '予約の案内' }] } })
  getDraft.mockResolvedValueOnce({ success: true, data: {
    id: 'common-action-draft', draftVersionId: 'v1', name: '共通アクションの確認', description: null,
    eventType: 'friend_add', triggerConfig: {}, conditions: {},
    actions: [{ id: 'common-action-step', type: 'common_action', params: { commonActionId: 'retained-common-action' }, onFailure: 'stop' }],
  } })
  window.history.replaceState(null, '', '/automations/new?draft=common-action-draft')
  render(<NewAutomationV8 />)
  await waitFor(() => expect((screen.getByRole('textbox', { name: '名前', exact: true }) as HTMLInputElement).value).toBe('共通アクションの確認'))
  const named = state === 'named'
  await waitFor(() => expect(summaries.mock.lastCall?.[0]).toBe(named ? '共通アクション「予約の案内」を実行' : '共通アクションを実行'))
  expect(screen.getByText(named ? '友だちになったら、共通アクション「予約の案内」を実行します。' : '友だちになったら、共通アクションを実行します。')).toBeTruthy()
  expect(screen.queryByText(/共通アクション（未選択）/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  const confirm = await screen.findByRole('dialog', { name: 'この内容で動かし始めますか' })
  expect(confirm.textContent).toContain(named ? '共通アクション「予約の案内」を実行' : '共通アクションを実行')
  expect(getDraft).toHaveBeenCalledWith('common-action-draft', 'account')
  expect(createDraft).not.toHaveBeenCalled()
})

it('題は機能名を入れた「オートメーションを作る」（自動応答と分ける）', () => {
  render(<NewAutomationV8 />)
  expect(screen.getByRole('heading', { name: 'オートメーションを作る', level: 1 })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'ルールを作る', level: 1 })).toBeNull()
})


it('タグ未選択の途中でも下書きだけ保存できる', async () => {
  createDraft.mockResolvedValueOnce({ success: true, data: { id: 'draft-partial', draftVersionId: 'v1' } })
  updateDraft.mockResolvedValueOnce({ success: true, data: { draftVersionId: 'v2' } })
  getDraft.mockImplementationOnce(() => new Promise(() => {}))
  render(<NewAutomationV8 />)
  fireEvent.change(screen.getByRole('textbox', { name: '名前', exact: true }), { target: { value: '途中の下書き' } })
  fireEvent.click(getPageAction({ name: '下書きを保存' }))
  await waitFor(() => expect(updateDraft).toHaveBeenCalledWith('draft-partial', 'account', expect.objectContaining({ actions: [expect.objectContaining({ type: 'add_tag', params: expect.objectContaining({ tagId: '' }) })] })))
  expect(screen.queryByRole('dialog', { name: 'この内容で動かし始めますか' })).toBeNull()
})

it('作成で入力不足のまま保存や公開を押すと保存できません＋赤枠＋欄へ移り、入力すると消えて保存できる', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  createDraft.mockResolvedValueOnce({ success: true, data: { id: 'draft-ok', draftVersionId: 'v1' } })
  updateDraft.mockResolvedValueOnce({ success: true, data: { draftVersionId: 'v2' } })
  getDraft.mockResolvedValueOnce({
    success: true,
    data: {
      id: 'draft-ok', draftVersionId: 'v2', name: '予約のお礼', description: null,
      eventType: 'friend_add', triggerConfig: {}, conditions: {},
      actions: [{ id: 'a1', type: 'add_tag', params: { tagId: 'tag' }, onFailure: 'stop' }],
    },
  })
  render(<NewAutomationV8 />)
  await waitFor(() => expect(resources).toHaveBeenCalledTimes(1))

  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。名前・付けるタグを入れてください。')
  const name = screen.getByRole('textbox', { name: '名前', exact: true })
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(createDraft).not.toHaveBeenCalled()

  fireEvent.change(name, { target: { value: '予約のお礼' } })
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。付けるタグを入れてください。')

  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  const tagButton = await screen.findByRole('button', { name: '自動化で付けるタグ：選択する' })
  await waitFor(() => expect(document.activeElement).toBe(tagButton))
  expect(tagButton.getAttribute('aria-invalid')).toBe('true')

  await pickAutomationTag('予約希望')
  expect(tagButton.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.querySelector('[data-missing-input]')).toBeNull()

  fireEvent.click(getPageAction({ name: '下書きを保存' }))
  await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1))
})

it('新規作成で不足理由があるときは下書き保存を押しても公開を押してもAPIが1回も呼ばれず確認窓も開かない', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  render(<NewAutomationV8 />)
  await waitFor(() => expect(resources).toHaveBeenCalledTimes(1))

  fireEvent.click(getPageAction({ name: '下書きを保存' }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。名前を入れてください。')
  expect(createDraft).not.toHaveBeenCalled()
  expect(updateDraft).not.toHaveBeenCalled()
  expect(publishDraft).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。名前・付けるタグを入れてください。')
  expect(screen.queryByRole('dialog', { name: 'この内容で動かし始めますか' })).toBeNull()
  expect(createDraft).not.toHaveBeenCalled()
  expect(updateDraft).not.toHaveBeenCalled()
  expect(publishDraft).not.toHaveBeenCalled()
})

it('下書きを仕上げる編集画面でもルール名を空にして下書き保存を押すと保存できません＋赤枠＋欄へ移り、入力後に消えて保存できる', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  window.history.replaceState(null, '', '/automations/drafts?id=edit-draft')
  getDraft.mockResolvedValueOnce({
    success: true,
    data: {
      id: 'edit-draft', draftVersionId: 'v1', name: '元のルール名', description: null,
      eventType: 'friend_add', triggerConfig: {}, conditions: {},
      actions: [{ id: 'a1', type: 'add_tag', params: { tagId: 'tag' }, onFailure: 'stop' }],
    },
  }).mockResolvedValueOnce({
    success: true,
    data: {
      id: 'edit-draft', draftVersionId: 'v2', name: '直したルール名', description: null,
      eventType: 'friend_add', triggerConfig: {}, conditions: {},
      actions: [{ id: 'a1', type: 'add_tag', params: { tagId: 'tag' }, onFailure: 'stop' }],
    },
  })
  updateDraft.mockResolvedValueOnce({ success: true, data: { draftVersionId: 'v2' } })
  render(<NewAutomationV8 draftId="edit-draft" chrome="draft" />)
  const name = await screen.findByRole('textbox', { name: 'ルール名', exact: true }) as HTMLInputElement
  await waitFor(() => expect(name.value).toBe('元のルール名'))

  fireEvent.change(name, { target: { value: '   ' } })
  fireEvent.click(getPageAction({ name: '下書きを保存' }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。ルール名を入れてください。')
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect(name.getAttribute('aria-invalid')).toBe('true')
  expect(updateDraft).not.toHaveBeenCalled()

  fireEvent.change(name, { target: { value: '直したルール名' } })
  expect(name.getAttribute('aria-invalid')).not.toBe('true')
  expect(document.querySelector('[data-missing-input]')).toBeNull()

  fireEvent.click(getPageAction({ name: '下書きを保存' }))
  await waitFor(() => expect(updateDraft).toHaveBeenCalledTimes(1))
})

it('作成・下書き編集で不足理由があるときは下書き保存を押しても公開を押してもAPIが1回も呼ばれず確認窓も開かない', async () => {
  Element.prototype.scrollIntoView = vi.fn()
  getDraft.mockResolvedValueOnce({
    success: true,
    data: {
      id: 'incomplete-notify', draftVersionId: 'v1', name: '', description: null,
      eventType: 'tag_change', triggerConfig: {}, conditions: {},
      actions: [{ id: 'a1', type: 'notify_staff', params: {}, onFailure: 'stop' }],
    },
  })
  window.history.replaceState(null, '', '/automations/drafts?id=incomplete-notify')
  render(<NewAutomationV8 draftId="incomplete-notify" chrome="draft" />)
  const name = await screen.findByRole('textbox', { name: 'ルール名', exact: true })

  fireEvent.click(getPageAction({ name: '下書きを保存' }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。ルール名・担当へ知らせる設定を入れてください。')
  await waitFor(() => expect(document.activeElement).toBe(name))
  expect(createDraft).not.toHaveBeenCalled()
  expect(updateDraft).not.toHaveBeenCalled()
  expect(publishDraft).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'つくって動かす', exact: true }))
  expect(document.querySelector('[data-missing-input]')?.textContent).toBe('保存できません。ルール名・きっかけのタグ・担当へ知らせる設定を入れてください。')
  expect(screen.queryByRole('dialog', { name: 'この内容で動かし始めますか' })).toBeNull()
  expect(createDraft).not.toHaveBeenCalled()
  expect(updateDraft).not.toHaveBeenCalled()
  expect(publishDraft).not.toHaveBeenCalled()
})
