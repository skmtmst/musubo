/*
 * src/v8/rich-menus/errors.ts の試験。元の app/rich-menus/rich-menu-errors.ts と同じ仕様
 * （権限・不存在・競合・混雑を次の行動が分かる文にする／操作ごとに別の文／
 * 内部のエラー文をそのまま出さない）を関数呼び出しで検証する。
 * 中身を変えるときは両方を揃える。
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '@/lib/api'
import { richMenuError, richMenuErrorAll, type RichMenuAction } from './errors'

const ACTIONS: RichMenuAction[] = ['load', 'reorder', 'delete', 'unpublish', 'externalDelete', 'import']

describe('V8 リッチメニューのエラー表示', () => {
  it('APIの内部エラーを画面へそのまま出さない', () => {
    const internal = new Error('D1_ERROR: no such column: rich_menu_groups.sort_order')
    for (const action of ACTIONS) {
      expect(richMenuError(internal, action)).not.toContain('D1_ERROR')
    }
    expect(richMenuError(new ApiError(500, 'LINE 公式アカウントの状態取得に失敗しました: 500'), 'load'))
      .not.toContain('状態取得に失敗しました:')
  })

  it('権限・不存在・競合・混雑を次の行動が分かる文にする', () => {
    expect(richMenuError(new ApiError(403, 'Forbidden'), 'load')).toBe('このLINEアカウントのリッチメニューを操作する権限がありません。')
    expect(richMenuError(new ApiError(404, 'Not Found'), 'reorder')).toContain('一覧を読み直してください。')
    expect(richMenuError(new ApiError(409, 'Conflict'), 'reorder')).toContain('一覧を読み直してから')
    expect(richMenuError(new ApiError(429, 'Too Many Requests'), 'import')).toContain('混み合っています')
  })

  it('削除の競合は「使用中」と言い、ほかの競合とは分ける', () => {
    expect(richMenuError(new ApiError(409, 'Conflict'), 'delete')).toContain('使用中のため削除できませんでした')
    expect(richMenuError(new ApiError(409, 'Conflict'), 'externalDelete')).toContain('使用中のため削除できませんでした')
    expect(richMenuError(new ApiError(409, 'Conflict'), 'unpublish')).not.toContain('使用中')
  })

  it('一覧・並び替え・削除・取り下げ・LINEからの削除・取り込みを別の文にする', () => {
    const texts = ACTIONS.map((action) => richMenuError(new Error('network'), action))
    expect(new Set(texts).size).toBe(ACTIONS.length)
    expect(richMenuError(new Error('network'), 'load')).toContain('リッチメニューを読み込めませんでした。')
    expect(richMenuError(new Error('network'), 'import')).toContain('LINE上のリッチメニューを取り込めませんでした。')
  })

  it('複製は専用の文（競合は読み直しを促す）', () => {
    expect(richMenuErrorAll(new ApiError(409, 'Conflict'), 'duplicate')).toContain('複製がほかの操作と重なりました')
    expect(richMenuErrorAll(new Error('network'), 'duplicate')).toBe('リッチメニューを複製できませんでした。もう一度お試しください。')
    expect(richMenuErrorAll(new ApiError(403, 'Forbidden'), 'load')).toBe(richMenuError(new ApiError(403, 'Forbidden'), 'load'))
  })
})


describe('LINE読取の理由の言い分け', () => {
  it.each([
    [new ApiError(500, 'API error: 500', 'INVALID_LINE_ACCESS_TOKEN'), 'LINE連携の認証情報を確認できません。連携の設定を確認してください。'],
    [new ApiError(500, 'API error: 500', 'LINE_RATE_LIMITED'), 'LINEへの問い合わせが集中しています。少し待ってから、もう一度読み込んでください。'],
    [new ApiError(429), '管理画面への操作が集中しています。少し待ってから、もう一度読み込んでください。'],
    [new ApiError(403, 'Forbidden'), 'このLINEアカウントのメニューを見る権限がありません。オーナーか管理者に頼んでください。'],
    [new Error('D1_ERROR: private-token'), 'LINE上のメニューを読み込めませんでした。LINE公式アカウントの連携状態を確認し、もう一度読み込んでください。'],
  ])('LINE読取の理由は安全な案内へ変換する（%s）', (error, expected) => {
    expect(richMenuError(error, 'externalLoad')).toBe(expected)
  })
})
