/*
 * 画面確認の見本の API の差し込み候補（GET /api/interpolation/candidates）が、
 * 本物の口と同じ形（InterpolationCandidatesResponse）を返すか。
 * 無いと［差し込む］の窓の中が「候補を読み込めませんでした」になり、撮った絵で候補が見えない。
 */
import { describe, expect, it } from 'vitest'
import type { InterpolationCandidate, InterpolationCandidatesResponse } from '../../packages/shared/src/interpolation-catalog'
// @ts-expect-error 画面確認用のスクリプトは素のJS。型定義は持たない。
import { interpolationCandidatesRead } from './mock-interpolation.mjs'
// @ts-expect-error 画面確認用のスクリプトは素のJS。型定義は持たない。
import { COMMON_VARS, FRIEND_FIELDS } from './fixtures.mjs'

type Result = { status: number; body: { success: boolean; data?: InterpolationCandidatesResponse; error?: string; code?: string } }
const read = (query: string): Result => interpolationCandidatesRead('GET', '/api/interpolation/candidates', new URLSearchParams(query), { friendFields: FRIEND_FIELDS, commonVars: COMMON_VARS })
const CATEGORIES = ['name', 'friend_field', 'common_var', 'form_answer', 'reservation', 'date', 'store', 'special']
const TYPES = ['text', 'number', 'date', 'datetime', 'url', 'multi_select', 'attachment']

function expectCandidateShape(candidate: InterpolationCandidate, accountId: string) {
  expect(candidate.id.startsWith(`${accountId}:`), candidate.id).toBe(true)
  expect(candidate.token, candidate.id).toMatch(/^\{\{[^{}]+\}\}$/)
  expect(candidate.label.trim(), candidate.id).not.toBe('')
  expect(CATEGORIES, candidate.id).toContain(candidate.category)
  expect(TYPES, candidate.id).toContain(candidate.type)
  expect(candidate.source.accountId, candidate.id).toBe(accountId)
  expect(typeof candidate.perRecipient, candidate.id).toBe('boolean')
  if (candidate.disabledReason !== null) expect(candidate.disabledReason.message.trim(), candidate.id).not.toBe('')
  if (candidate.type === 'attachment') expect(candidate.example, candidate.id).toBeNull()
}

describe('画面確認の見本の API：差し込みの候補', () => {
  it('受信箱（chat・LINE）では本物の口と同じ形で、名前・店・予約・配信日・友だち情報・共通情報を返し、文字の候補は選べる', () => {
    const result = read('accountId=visual-qa-account&surface=chat&media=line')
    expect(result.status).toBe(200)
    const data = result.body.data!
    expect(data).toMatchObject({ accountId: 'visual-qa-account', surface: 'chat', media: 'line', targetAccountIds: ['visual-qa-account'], capabilities: { dateOffset: true, daysUntil: true } })
    for (const candidate of data.candidates) expectCandidateShape(candidate, 'visual-qa-account')
    expect(new Set(data.candidates.map(item => item.category))).toEqual(new Set(['name', 'store', 'reservation', 'date', 'friend_field', 'common_var']))
    expect(new Set(data.candidates.map(item => item.id)).size).toBe(data.candidates.length)
    expect(data.candidates.find(item => item.token === '{{name}}')).toMatchObject({ disabledReason: null, perRecipient: true })
    expect(data.candidates.filter(item => item.disabledReason === null).length).toBeGreaterThan(5)
  })

  it('本物の口と同じく、LINE 以外の媒体と本人別に解決できない送り先では選べない理由を付ける', () => {
    for (const candidate of read('accountId=visual-qa-account&surface=chat&media=email').body.data!.candidates) {
      expect(candidate.disabledReason?.code, candidate.id).toBe('unsupported_media')
    }
    const pending = read('accountId=visual-qa-account&surface=quick_send&media=line').body.data!.candidates.find(item => item.token === '{{name}}')
    expect(pending?.disabledReason?.code).toBe('resolver_pending')
  })

  it('本物の口と同じく、店・入力欄・媒体が無い時は 400、店でない配る先がある時は 409', () => {
    expect(read('accountId=visual-qa-account&surface=chat').status).toBe(400)
    expect(read('accountId=visual-qa-account&surface=unknown&media=line').status).toBe(400)
    const mismatch = read('accountId=visual-qa-account&surface=chat&media=line&targetAccountIds=other')
    expect(mismatch.status).toBe(409)
    expect(mismatch.body.code).toBe('INTERPOLATION_MAPPING_REQUIRED')
  })
})
