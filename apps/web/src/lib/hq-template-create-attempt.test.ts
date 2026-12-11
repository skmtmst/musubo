import { tapActionLiffUrl } from './tap-actions'
import { hqRichMenuDefinitionFromSeed } from './hq-rich-menu-create'
import { describe, expect, it } from 'vitest'
import { emptyLayout } from '@line-crm/shared'
import { clearCreationAttempt, clearEditorDraft, creationStorageKey, editorDraftStorageKey, loadCreationAttempt, loadEditorDraft, persistCreationAttempt, persistEditorDraft } from './hq-template-create-attempt'

const scope = { tenantId: 'tenant-a', actorId: 'owner' }
const attempt = { requestId: 'request-123', distribute: true, input: { type: 'tag' as const, name: '来店', definition: { schemaVersion: 1 as const, tag: { name: '来店' }, folders: [] } } }
function storage() {
  const rows = new Map<string, string>()
  return { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value) }, removeItem: (key: string) => { rows.delete(key) } }
}
describe('HQ creation receipt storage', () => {
  it('tenant・本人・種別で分離し、同じ依頼だけ再保存と消去を許す', () => {
    const s = storage(); persistCreationAttempt(s, scope, 'tag', attempt)
    expect(loadCreationAttempt(s, scope, 'tag')).toEqual(attempt)
    expect(loadCreationAttempt(s, { ...scope, tenantId: 'tenant-b' }, 'tag')).toBeNull()
    expect(loadCreationAttempt(s, { ...scope, actorId: 'other' }, 'tag')).toBeNull()
    expect(loadCreationAttempt(s, scope, 'form')).toBeNull()
    expect(() => persistCreationAttempt(s, scope, 'tag', { ...attempt, requestId: 'different' })).toThrow()
    expect(() => clearCreationAttempt(s, scope, 'tag', 'different')).toThrow()
    persistCreationAttempt(s, scope, 'tag', attempt); clearCreationAttempt(s, scope, 'tag', attempt.requestId)
    expect(loadCreationAttempt(s, scope, 'tag')).toBeNull()
  })
  it('分類付きの未確定依頼を復元する', () => {
    const s=storage(), item={...attempt,input:{...attempt.input,folderId:'folder-a'}}
    persistCreationAttempt(s,scope,'tag',item); expect(loadCreationAttempt(s,scope,'tag')).toEqual(item)
  })
  it('認証値等の未定義フィールドを保存しない', () => {
    const s = storage()
    expect(() => persistCreationAttempt(s, scope, 'tag', { ...attempt, token: 'fixture-not-a-secret' } as typeof attempt)).toThrow()
    expect(() => persistCreationAttempt(s, scope, 'tag', { ...attempt, input: { ...attempt.input, authorization: 'fixture' } } as typeof attempt)).toThrow()
    expect(loadCreationAttempt(s, scope, 'tag')).toBeNull()
  })
  it('店舗画面と同じタグ連動設定を含む作成依頼を保存する', () => {
    const s = storage()
    const item = { requestId: 'request-canonical-tag', distribute: false, input: { type: 'tag' as const, name: '来店', definition: { schemaVersion: 1 as const, tag: {
      name: '来店', color: '#3B82F6', description: null, folderId: null, isStarred: false, manualAssignmentAllowed: true,
      reapplyPolicy: 'first_only' as const, linkedEnabled: true, mileage: { self: 10, referrer: 0, multiplier: null, priority: 0 },
      actions: [{ id: 'message_1', type: 'send_message', params: { delayMinutes: 0, cancelIfTagRemoved: true, content: 'ご来店ありがとうございます' }, onFailure: 'stop' as const }],
    }, folders: [] } } }
    persistCreationAttempt(s, scope, 'tag', item)
    expect(loadCreationAttempt(s, scope, 'tag')).toEqual(item)
  })
  it('店と同じ6種類の素材（クーポン・リッチメッセージ）を含むテンプレートの作成依頼を保存し、知らない種類は保存しない', () => {
    const template = { id: 'hq-authored-message', name: '冬の10%オフ', category: 'general', messageType: 'text' as const, messageContent: '', carouselActionsJson: null, carouselTapLimitMode: 'none' as const, carouselTapLimitText: null, questionJson: null, questionStatus: 'draft' as const }
    const item = (asset: unknown) => ({ requestId: 'request-asset', distribute: true, input: { type: 'template' as const, name: '冬の10%オフ', definition: { schemaVersion: 1 as const, template, media: [], asset } } })
    for (const asset of [{ kind: 'coupon', payload: { description: '割引', startsAt: '2026-12-01', endsAt: '2026-12-31' } }, { kind: 'rich_message', payload: { baseUrl: 'https://img.test/r', tapAreas: [] } }]) {
      const s = storage()
      persistCreationAttempt(s, scope, 'template', item(asset) as never)
      expect(loadCreationAttempt(s, scope, 'template')).toEqual(item(asset))
    }
    expect(() => persistCreationAttempt(storage(), scope, 'template', item({ kind: 'unknown', payload: {} }) as never)).toThrow()
    expect(() => persistCreationAttempt(storage(), scope, 'template', item({ kind: 'coupon', payload: [] }) as never)).toThrow()
  })
  it('店舗画面と同じ回答フォームのレイアウトを含む作成依頼を保存する', () => {
    const s = storage(), layout = emptyLayout()
    layout.sections[0].blocks.push({ id: 'answer_1', kind: 'input', type: 'text', name: 'answer', label: '回答', required: true })
    const item = { requestId: 'request-canonical-form', distribute: false, input: { type: 'form' as const, name: 'アンケート', definition: { schemaVersion: 1 as const, form: {
      name: 'アンケート', description: null, fields: [{ name: 'answer', label: '回答', type: 'text' as const, required: true }], layout,
      on_submit_tag_id: null, on_submit_scenario_id: null, save_to_metadata: true,
    } } } }
    persistCreationAttempt(s, scope, 'form', item)
    expect(loadCreationAttempt(s, scope, 'form')).toEqual(item)
  })
  it.each([
    ['template', { schemaVersion: 1, template: { id: 'template-main', name: 'お礼', category: 'general', messageType: 'text', messageContent: 'ありがとう', carouselActionsJson: null, carouselTapLimitMode: 'none', carouselTapLimitText: null, questionJson: null, questionStatus: 'draft' }, media: [] }],
    ['rich_menu', { schemaVersion: 1, richMenu: { id: 'rich-menu-main', name: 'メニュー', chatBarText: 'メニュー', size: 'large', defaultPageId: 'page-1', pages: [{ id: 'page-1', name: 'メイン', imageR2Key: 'hq-templates/tenant-a/menu.png', areas: [] }] } }],
    ['form', { schemaVersion: 1, form: { name: 'アンケート', description: null, fields: [{ name: 'answer', label: '回答', type: 'text', required: true }], layout: null, on_submit_tag_id: null, on_submit_scenario_id: null, save_to_metadata: true } }],
  ] as const)('%s の未確定依頼も種類ごとの保存領域へ復元する', (type, definition) => {
    const s = storage()
    const item = { requestId: `request-${type}`, distribute: false, input: { type, name: 'ひな形', definition } }
    persistCreationAttempt(s, scope, type, item)
    expect(loadCreationAttempt(s, scope, type)).toEqual(item)
    expect(loadCreationAttempt(s, scope, type === 'form' ? 'template' : 'form')).toBeNull()
  })
  it.each(['text', 'template'] as const)('%sタップのシナリオ参照を未確定依頼へ保存する', intent => {
    const s = storage()
    const area = intent === 'text'
      ? { id: 'area-1', bounds: { x: 0, y: 0, width: 2500, height: 1686 }, actionType: 'message' as const, actionData: { text: '案内を見る' }, intent, scenarioId: 'source-scenario' }
      : { id: 'area-1', bounds: { x: 0, y: 0, width: 2500, height: 1686 }, actionType: 'postback' as const, actionData: {}, intent, templateId: 'source-template', scenarioId: 'source-scenario' }
    const item = { requestId: `request-${intent}`, distribute: false, input: { type: 'rich_menu' as const, name: 'メニュー', definition: { schemaVersion: 1 as const, richMenu: { id: 'rich-menu-main', name: 'メニュー', chatBarText: 'メニュー', size: 'large' as const, defaultPageId: 'page-1', pages: [{ id: 'page-1', name: 'メイン', imageR2Key: 'hq-templates/tenant-a/menu.png', areas: [area] }] } } } }
    persistCreationAttempt(s, scope, 'rich_menu', item)
    expect(loadCreationAttempt(s, scope, 'rich_menu')).toEqual(item)
  })
  it('URLタップや不正なIDのシナリオ参照は未確定依頼へ保存しない', () => {
    const s = storage()
    const definition = { schemaVersion: 1 as const, richMenu: { id: 'rich-menu-main', name: 'メニュー', chatBarText: 'メニュー', size: 'large' as const, defaultPageId: 'page-1', pages: [{ id: 'page-1', name: 'メイン', imageR2Key: 'hq-templates/tenant-a/menu.png', areas: [{ id: 'area-1', bounds: { x: 0, y: 0, width: 2500, height: 1686 }, actionType: 'uri' as const, actionData: { uri: 'https://example.com' }, intent: 'url' as const, scenarioId: 'source-scenario' }] }] } }
    expect(() => persistCreationAttempt(s, scope, 'rich_menu', { requestId: 'request-url', distribute: false, input: { type: 'rich_menu', name: 'メニュー', definition } })).toThrow()
    const textDefinition = { ...definition, richMenu: { ...definition.richMenu, pages: [{ ...definition.richMenu.pages[0], areas: [{ ...definition.richMenu.pages[0].areas[0], intent: 'text' as const, actionType: 'message' as const, actionData: { text: '案内' }, scenarioId: 'invalid id' }] }] } }
    expect(() => persistCreationAttempt(s, scope, 'rich_menu', { requestId: 'request-invalid-id', distribute: false, input: { type: 'rich_menu', name: 'メニュー', definition: textDefinition } })).toThrow()
  })
  it('別scopeのコピー・破損・過大データを破棄して新規作成せず停止する', () => {
    const s = storage(); persistCreationAttempt(s, scope, 'tag', attempt)
    const key = creationStorageKey(scope, 'tag'), other = creationStorageKey({ ...scope, tenantId: 'tenant-b' }, 'tag')
    s.setItem(other, s.getItem(key)!)
    expect(() => loadCreationAttempt(s, { ...scope, tenantId: 'tenant-b' }, 'tag')).toThrow()
    for (const raw of ['{broken', 'x'.repeat(32_001)]) { s.setItem(key, raw); expect(() => loadCreationAttempt(s, scope, 'tag')).toThrow(); expect(s.getItem(key)).toBe(raw) }
  })
})
describe('HQ create editor draft (H-18原文の一時下書き）', () => {
  const draft = { kind: 'message', name: '人工の下書き', messageType: 'text', messageContent: '人工の本文' }
  it('所属・種別・タブで分離し、保存・読込・消去ができる', () => {
    const s = storage()
    persistEditorDraft(s, scope, 'template', 'message', draft)
    expect(loadEditorDraft(s, scope, 'template', 'message')).toEqual(draft)
    expect(loadEditorDraft(s, { ...scope, tenantId: 'tenant-b' }, 'template', 'message')).toBeNull()
    expect(loadEditorDraft(s, scope, 'template', 'coupon')).toBeNull()
    expect(loadEditorDraft(s, scope, 'form', 'message')).toBeNull()
    clearEditorDraft(s, scope, 'template', 'message')
    expect(loadEditorDraft(s, scope, 'template', 'message')).toBeNull()
  })
  it('破損・別所属・過大な下書きは捨てて本機能を止めない', () => {
    const s = storage()
    const key = editorDraftStorageKey(scope, 'template', 'message')
    persistEditorDraft(s, scope, 'template', 'message', draft)
    s.setItem(key, '{broken')
    expect(loadEditorDraft(s, scope, 'template', 'message')).toBeNull()
    expect(s.getItem(key)).toBeNull()
    persistEditorDraft(s, scope, 'template', 'message', { ...draft, messageContent: 'x'.repeat(300_000) })
    expect(s.getItem(key)).toBeNull()
  })
  it('置き場が使えなくても例外にせず本機能を止めない', () => {
    const broken = { getItem: () => { throw new Error('unavailable') }, setItem: () => { throw new Error('unavailable') }, removeItem: () => { throw new Error('unavailable') } }
    expect(loadEditorDraft(broken, scope, 'template', 'message')).toBeNull()
    expect(() => persistEditorDraft(broken, scope, 'template', 'message', draft)).not.toThrow()
    expect(() => clearEditorDraft(broken, scope, 'template', 'message')).not.toThrow()
  })
})

describe('一時下書きの失敗時は古い内容を復元しない', () => {
  const draft = { kind: 'message', name: '架空の旧入力', messageContent: '旧本文' }
  it.each(['oversize', 'invalid', 'write', 'serialize', 'mismatch'])('%sでも旧記録を破棄して失敗を返す', mode => {
    const s = storage()
    persistEditorDraft(s, scope, 'template', 'message', draft)
    const next = { ...draft, name: '架空の最新入力', messageContent: '最新本文' }
    if (mode === 'oversize') next.messageContent = 'x'.repeat(300_000)
    if (mode === 'invalid') next.name = 'x'.repeat(201)
    if (mode === 'serialize') Object.assign(next, { circular: next })
    const port = { ...s, setItem: (key: string, value: string) => {
      if (mode === 'write') throw new Error('artificial quota')
      if (mode !== 'mismatch') s.setItem(key, value)
    } }
    const saved = persistEditorDraft(port, scope, 'template', 'message', next)
    expect(loadEditorDraft(s, scope, 'template', 'message')).toBeNull()
    expect(saved).toBe(false)
  })
})

it('壊れた途中入力の構造は復元せず、失敗を知らせる', () => {
  const s = storage(), key = editorDraftStorageKey(scope, 'template', 'research')
  s.setItem(key, JSON.stringify({ version: 1, ...scope, type: 'template', kind: 'research', draft: { kind: 'research', name: '架空の破損入力', payload: {}, editorState: { questions: null } } }))
  let notified = false
  expect(loadEditorDraft(s, scope, 'template', 'research', () => { notified = true })).toBeNull()
  expect(notified).toBe(true)
  expect(s.getItem(key)).toBeNull()
})

it.each(['all', 'store', 'tag'] as const)('生成した統括メニューの表示設定を保存・復元できる: %s', audience => {
  const definition = hqRichMenuDefinitionFromSeed({ name: '案内', chatBarText: '開く', size: 'large', defaultPageId: 'page', displayOrder: 7, displayAudience: audience, displayTagName: '会員', defaultOpen: true, folderId: null,
    pages: [{ id: 'page', name: 'トップ', imageR2Key: 'hq-templates/image.png', areas: [] }] })
  const item = { requestId: 'request-menu', distribute: false, input: { type: 'rich_menu' as const, name: '案内', definition } }
  const port = storage()
  persistCreationAttempt(port, scope, 'rich_menu', item)
  expect(loadCreationAttempt(port, scope, 'rich_menu')).toEqual(item)
})

it.each([{ displayOrder: -1 }, { displayAudience: 'unknown' }, { defaultOpen: 'yes' }, { displayAudience: 'tag', displayTagName: '' }, { token: 'fixture' }])('統括メニューの不正な表示設定は保存しない: %j', patch => {
  const definition = hqRichMenuDefinitionFromSeed({ name: '案内', chatBarText: '開く', size: 'large', defaultPageId: 'page', displayOrder: 0, displayAudience: 'all', displayTagName: '', defaultOpen: true, folderId: null, pages: [{ id: 'page', name: 'トップ', imageR2Key: 'image.png', areas: [] }] })
  Object.assign(definition.richMenu, patch)
  expect(() => persistCreationAttempt(storage(), scope, 'rich_menu', { requestId: 'request-menu', distribute: false, input: { type: 'rich_menu', name: '案内', definition } })).toThrow()
})

it.each(['booking', 'booking_history', 'visit_stamp'] as const)('統括メニューのLIFF参照を生成したまま保存できる: %s', kind => {
  const definition = hqRichMenuDefinitionFromSeed({ name: '案内', chatBarText: '開く', size: 'large', defaultPageId: 'page', displayOrder: 0, displayAudience: 'all', displayTagName: '', defaultOpen: true, folderId: null,
    pages: [{ id: 'page', name: 'トップ', imageR2Key: 'image.png', areas: [{ id: 'area', boundsX: 0, boundsY: 0, boundsWidth: 2500, boundsHeight: 1686, actionType: 'uri', intent: 'url', actionData: { uri: tapActionLiffUrl('sample', kind, 'target') } }] }] })
  expect(definition.richMenu.pages[0].areas[0].intent).toBe(kind)
  const item = { requestId: 'request-menu', distribute: false, input: { type: 'rich_menu' as const, name: '案内', definition } }
  const port = storage()
  persistCreationAttempt(port, scope, 'rich_menu', item)
  expect(loadCreationAttempt(port, scope, 'rich_menu')).toEqual(item)
})
