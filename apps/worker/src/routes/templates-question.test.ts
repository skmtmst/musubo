import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js'

const mocks = vi.hoisted(() => ({
  getTemplatesWithUsageCount: vi.fn(),
  getTemplateSendCounts: vi.fn(),
  getTemplateById: vi.fn(),
  getTemplateUsage: vi.fn(),
  createTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  saveTemplateDraft: vi.fn(),
  publishTemplate: vi.fn(),
  hasTemplateDraft: vi.fn().mockReturnValue(false),
  deleteTemplate: vi.fn(),
  getCarouselTapTotals: vi.fn(),
}))

vi.mock('@line-crm/db', async original => ({ ...await original<typeof import('@line-crm/db')>(), ...mocks }))

const accountAccess = vi.hoisted(() => ({
  canAccessAllLineAccounts: vi.fn(),
  getVisibleLineAccountScope: vi.fn(),
}))
vi.mock('../services/account-access.js', () => accountAccess)

import { templates } from './templates.js'

const question = {
  text: '続けますか？',
  tapMode: 'single' as const,
  choices: [
    { label: 'はい', behavior: 'none' as const },
    { label: 'いったん止めたい', behavior: 'form' as const, url: 'https://example.test/form' },
  ],
}

function app() {
  const hono = new Hono<Env>()
  hono.use('*', async (c, next) => {
    c.set('staff', { id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false })
    await next()
  })
  hono.route('/', templates)
  return hono
}

const bindings = { DB: {} as D1Database } as Env['Bindings']
let store: SqliteD1

beforeEach(() => {
  vi.clearAllMocks()
  store = createTestD1()
  bindings.DB = store.db
  mocks.getCarouselTapTotals.mockResolvedValue(new Map())
  mocks.getTemplateSendCounts.mockResolvedValue(new Map())
  accountAccess.canAccessAllLineAccounts.mockResolvedValue(true)
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: false,
  })
  mocks.createTemplate.mockImplementation(async (_db, input) => ({
    id: 'question-1',
    name: input.name,
    category: input.category,
    message_type: input.messageType,
    message_content: input.messageContent,
    question_json: input.questionJson,
    question_status: input.questionStatus,
    carousel_actions_json: null,
    carousel_tap_limit_mode: 'none',
    carousel_tap_limit_text: null,
    folder_id: null,
    created_at: '2026-08-29T12:00:00+09:00',
    updated_at: '2026-08-29T12:00:00+09:00',
    line_account_id: 'account-1',
  }))
})

afterEach(() => store.raw.close())

describe('question templates', () => {
  it('stores the existing scenario question contract and keeps drafts out of accidental sending', async () => {
    const response = await app().request('/api/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: 'account-1',
        name: '継続の意思をうかがう',
        category: '定期便',
        messageType: 'flex',
        messageContent: '壊れたFlexを送らない',
        question,
        questionStatus: 'draft',
      }),
    }, bindings)

    expect(response.status).toBe(201)
    expect(mocks.createTemplate).toHaveBeenCalledWith(bindings.DB, expect.objectContaining({
      messageType: 'text',
      messageContent: '続けますか？',
      questionJson: JSON.stringify(question),
      questionStatus: 'draft',
    }))
    expect(await response.json()).toMatchObject({
      success: true,
      data: { question, questionStatus: 'draft' },
    })
  })

  it('rejects a question whose choice has no label', async () => {
    const response = await app().request('/api/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: 'account-1',
        name: '不完全な質問',
        category: '定期便',
        messageType: 'text',
        messageContent: '続けますか？',
        question: { ...question, choices: [{ label: '', behavior: 'none' }] },
        questionStatus: 'published',
      }),
    }, bindings)

    expect(response.status).toBe(422)
    expect(mocks.createTemplate).not.toHaveBeenCalled()
  })

  it('rejects a malformed choice as an input error instead of returning an internal error', async () => {
    const response = await app().request('/api/templates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accountId: 'account-1',
        name: '壊れた選択肢',
        category: '定期便',
        messageType: 'text',
        messageContent: '続けますか？',
        question: { ...question, choices: [{}] },
        questionStatus: 'published',
      }),
    }, bindings)

    expect(response.status).toBe(422)
    expect(mocks.createTemplate).not.toHaveBeenCalled()
  })

  it('returns question and publication state in the list contract', async () => {
    mocks.getTemplatesWithUsageCount.mockResolvedValue({ items: [{
      id: 'question-1',
      name: '継続の意思をうかがう',
      category: '定期便',
      message_type: 'text',
      message_content: '続けますか？',
      question_json: JSON.stringify(question),
      question_status: 'published',
      folder_id: null,
      usage_count: 0,
      created_at: '2026-08-29T12:00:00+09:00',
      updated_at: '2026-08-29T12:00:00+09:00',
      line_account_id: 'account-1',
    }], total: 1 })

    const response = await app().request('/api/templates', {}, bindings)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      success: true,
      data: [{ question, questionStatus: 'published' }],
    })
  })
})

it('複数の共通アクションを選択肢のJSONへ保存し、別アカウントの参照は拒否する', async () => {
  store.raw.exec(`INSERT INTO tags(id,name,line_account_id,created_at) VALUES('tag-own','対象','account-1','2026-12-09'),('tag-other','別店','other','2026-12-09');
    INSERT INTO notification_rules(id,name,event_type,conditions,channels,line_account_id,is_active,version) VALUES('rule','担当者','message_received','{}','["dashboard"]','account-1',1,2);`)
  const q = { ...question, choices: [{ label: 'はい', behavior: 'action', actions: [
    { actionType: 'notify_staff', config: { notificationRuleId: 'rule', notificationRuleVersion: 2, message: '回答を確認してください' }, onFailure: 'stop' },
    { actionType: 'tag', config: { op: 'add', tagIds: ['tag-own'] }, onFailure: 'continue' },
  ] }] }
  const send = () => app().request('/api/templates', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ accountId: 'account-1', name: '質問', messageType: 'text', messageContent: '質問', question: q }) }, bindings)
  const saved = await send()
  expect(saved.status).toBe(201)
  expect(JSON.parse(mocks.createTemplate.mock.calls[0][1].questionJson).choices[0].actions).toEqual(q.choices[0].actions)
  q.choices[0].actions[1].config.tagIds = ['tag-other']
  const rejected = await send()
  expect(rejected.status).toBe(422)
  expect(mocks.createTemplate).toHaveBeenCalledTimes(1)
})
