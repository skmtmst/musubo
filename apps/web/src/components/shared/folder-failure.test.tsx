// @vitest-environment happy-dom
/*
 * フォルダの保存・消すの失敗の言葉（2026-10-09 オーナー：理由が分からず「保存できませんでした」だけだった）と、
 * 窓の中の知らせが下のボタンに重ならない置き方（本文の中・ボタンの帯より前・窓が伸びる）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { ApiError, NETWORK_FAILURE_MESSAGE } from '@/lib/api'
import { describeFolderFailure } from './folder-failure'
import FolderEditorDialog from './folder-editor-dialog'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const here = dirname(fileURLToPath(import.meta.url))

describe('フォルダの失敗の言葉', () => {
  it('理由ごとに言い分け、次にすることを添える', () => {
    expect(describeFolderFailure(new ApiError(409, 'x', 'VERSION_CONFLICT')).message).toBe('ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、もう一度保存してください。入力した内容はそのまま残っています。')
    expect(describeFolderFailure(new ApiError(409, 'x', 'VERSION_CONFLICT'), 'delete')).toEqual({ kind: 'conflict', message: 'ほかの人が先にこのフォルダを変更しました。最新の内容を確かめてから、もう一度削除してください。' })
    const name = describeFolderFailure(new ApiError(409, 'x', 'FOLDER_NAME_CONFLICT'))
    expect(name.kind).toBe('name')
    expect(name.nameError).toBe('同じ名前のフォルダがあります。別の名前にしてください。')
    expect(describeFolderFailure(new ApiError(404, 'x', 'NOT_FOUND')).message).toBe('このフォルダはすでに削除されています。一覧で最新の状態を確かめてください。')
    expect(describeFolderFailure(new ApiError(422, 'x', 'INVALID_FOLDER_COLOR')).kind).toBe('color')
    expect(describeFolderFailure(new ApiError(403, 'x', 'FORBIDDEN')).message).toBe('フォルダを変える権限がありません。オーナーか管理者に頼んでください。')
    expect(describeFolderFailure(new TypeError('Failed to fetch')).message).toBe('通信がつながりませんでした。接続を確かめて、もう一度保存してください。入力した内容はそのまま残っています。')
    expect(describeFolderFailure(new TypeError('Failed to fetch'), 'delete').message).toBe('通信がつながりませんでした。接続を確かめて、もう一度削除してください。')
    expect(describeFolderFailure(new Error(NETWORK_FAILURE_MESSAGE), 'delete').kind).toBe('network')
  })

  it('権限の言葉は画面が本人の役割から選んだ文に差し替えられ、ログイン切れ・本人確認は権限と分ける', () => {
    expect(describeFolderFailure(new ApiError(403, 'x'), 'delete', { forbiddenMessage: '統括の管理者に頼んでください。' }).message).toBe('統括の管理者に頼んでください。')
    expect(describeFolderFailure(new ApiError(401, 'x'), 'delete', { forbiddenMessage: '使わない' })).toEqual({ kind: 'auth', message: 'ログインの状態が切れています。ログインし直してから、もう一度削除してください。' })
    expect(describeFolderFailure(new ApiError(401, 'x', 'STEP_UP_REQUIRED')).kind).toBe('auth')
    expect(describeFolderFailure(new ApiError(400, 'フォルダ名は30文字までです。')).message).toBe('フォルダ名は30文字までです。フォルダ名と色を確かめて、もう一度保存してください。入力した内容はそのまま残っています。')
    expect(describeFolderFailure(new ApiError(400, 'bad request')).message).toBe('入力を受け付けられませんでした。フォルダ名と色を確かめて、もう一度保存してください。入力した内容はそのまま残っています。')
    expect(describeFolderFailure(new ApiError(429, 'x'), 'delete').message).toBe('短い時間に操作が集中しました。少し待ってから、もう一度削除してください。')
  })

  it.each(['FOLDER_NAME_CONFLICT', 'DUPLICATE_FOLDER_NAME', 'FOLDER_NAME_TAKEN', 'DUPLICATE_NAME', 'NAME_CONFLICT', 'name_conflict'])('Worker の同じ名前の符号 %s は名前の欄に出し、内部の符号を見せない', (code) => {
    const failure = describeFolderFailure(new ApiError(409, '同じ名前のフォルダがあります', code))
    expect(failure).toEqual({ kind: 'name', message: '同じ名前のフォルダがあります。別の名前にしてください。', nameError: '同じ名前のフォルダがあります。別の名前にしてください。' })
  })

  it('符号が新しくても、409 で名前の欄の理由が付いていれば同じ名前として扱う', () => {
    const failure = describeFolderFailure(new ApiError(409, 'x', 'SOMETHING_NEW', undefined, undefined, undefined, { name: '同じ名前のフォルダがあります' }))
    expect(failure.kind).toBe('name')
    expect(failure.message).not.toContain('SOMETHING_NEW')
  })

  it('読めない理由は状態番号・符号・追跡番号を添え、時間をおいてやり直すか管理者に伝える', () => {
    expect(describeFolderFailure(new ApiError(500, 'x', 'UNAVAILABLE')).message).toBe('フォルダを保存できませんでした（状態 500・UNAVAILABLE）。時間をおいて、もう一度保存してください。入力した内容はそのまま残っています。続くときは管理者に知らせてください。')
    expect(describeFolderFailure(new ApiError(500, 'x', undefined, undefined, 'inc-123'), 'delete').message).toBe('フォルダを削除できませんでした（状態 500）。時間をおいて、もう一度削除してください。続くときは、追跡番号 inc-123 を管理者に伝えてください。')
  })
})

describe('フォルダの窓の知らせの置き方', () => {
  it('知らせは本文の中（名前と色の下）にあり、ボタンの帯より前。ボタンの帯の中には入らない', async () => {
    document.documentElement.dataset.theme = 'v8'
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(<FolderEditorDialog nameError={undefined} open title="フォルダを直す" name="テスト" onNameChange={() => {}} color={null} onColorChange={() => {}}
        error="フォルダを保存できませんでした。（状態 500）" confirmLabel="保存する" cancelLabel="やめる" onCancel={() => {}} onConfirm={() => {}} />)
    })
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    const alert = dialog.querySelector('[data-folder-dialog-error]') as HTMLElement
    const save = [...dialog.querySelectorAll('button')].find((b) => b.textContent === '保存する') as HTMLElement
    expect(alert).not.toBeNull()
    // 名前の欄と同じ本文の箱の中
    expect(alert.parentElement?.querySelector('[data-folder-name-color]')).not.toBeNull()
    // ボタンより前で、ボタンを含む箱の外
    expect(alert.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(save.closest('div')?.contains(alert)).toBe(false)
    // 窓の下の帯の位置にある Dialog の知らせ欄は使わない（二重に出さない）
    expect(dialog.querySelectorAll('[role="alert"]')).toHaveLength(1)
    act(() => root.unmount())
    host.remove()
    delete document.documentElement.dataset.theme
  })

  it('知らせは流れの中に置き、浮かせたり負の余白で下へ食い込ませたりしない', () => {
    const css = readFileSync(join(here, 'folder-editor-dialog.module.css'), 'utf8')
    const rule = css.match(/\.error \{[^}]*\}/)?.[0] ?? ''
    expect(rule).toContain('margin: 0')
    expect(rule).not.toMatch(/position:\s*(absolute|fixed)/)
    expect(rule).not.toMatch(/margin[^;]*-/)
  })
})
