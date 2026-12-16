// @vitest-environment happy-dom
import React from 'react'
import { readUiSource } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FolderSelect from './folder-select'

const SRC = join(__dirname, '../..')
const read = (path: string) => readUiSource(join(SRC, path), 'utf8')

afterEach(cleanup)

/** 画面 → onCreate を決める権限の値（その値が偽なら作らせない）。 */
const SOURCE_GUARD_SCREENS: Array<[string, RegExp]> = [
  ['v8/tags/create.tsx', /onCreate=\{canEditFolders && selectedAccountId \?/],
  ['v8/tag-edit/edit.tsx', /onCreateGroup=\{canEdit && selectedAccountId \?/],
  ['v8/template-edit/message.tsx', /: canMutate && editorAccountId\s*\?/],
  ['v8/template-edit/rich.tsx', /: canMutate && selectedAccountId\s*\?/],
  ['v8/template-edit/asset.tsx', /: canMutate && selectedAccountId\s*\?/],
  ['v8/templates/question-new.tsx', /: canMutate && folderAccountId\s*\?/],
  ['v8/templates/carousel.tsx', /: canMutate && folderAccountId\s*\?/],
  ['v8/hq-templates/console.tsx', /createFolder: canEdit \? createFolder : undefined/],
  ['v8/hq-templates/message-form.tsx', /onCreate=\{onCreateFolder\}/],
  ['v8/hq/account-dialogs.tsx', /onCreate=\{canCreateFolder\s*\?/],
  ['v8/hq-broadcasts/create.tsx', /onCreate=\{canManage \? createHqFolder : undefined\}/],
  ['v8/webinar-edit/basic-form.tsx', /onCreate=\{onCreateFolder\}/],
  ['v8/webinar-edit/basic.tsx', /onCreateFolder=\{!readOnly && webinar\.accountId/],
  ['v8/friend-add/editor.tsx', /onCreateFolder=\{canEdit && selectedAccountId/],
  ['v8/tags/field-editor.tsx', /onCreate=\{locked \? undefined : onCreateFolder\}/],
  ['v8/tags/field-new.tsx', /onCreateFolder=\{canCreateFolder\s*\?/],
  ['v8/tags/field-edit.tsx', /onCreateFolder=\{canCreateFolder\s*\?/],
  ['v8/scenario-detail/detail.tsx', /onCreate=\{canEdit\s*\?/],
  ['v8/common-vars-edit/edit.tsx', /onCreate=\{canWrite && selectedAccountId\s*\?/],
  ['v8/common-vars-edit/new.tsx', /onCreate=\{canWrite && selectedAccountId\s*\?/],
  ['v8/reminders/basics-form.tsx', /onCreate=\{canCreateFolder\s*\?/],
  ['v8/reminders/new/new.tsx', /onCreate=\{canCreateFolder\s*\?/],
  ['v8/contents/list.tsx', /onCreateFolder=\{canManageMedia\s*\?/],
  ['v8/rich-menus/new/create.tsx', /onCreate=\{!canOperate\s*\?\s*undefined/],
  ['components/broadcasts/broadcast-form.tsx', /onCreate=\{canCreateFolder \? createFolder : undefined\}/],
]

// 実描画へ移した画面も、共通部品・素Select禁止・自作パネル禁止の棚卸しには残す。
const SCREENS: Array<[string, RegExp]> = [
  ...SOURCE_GUARD_SCREENS,
  ['v8/scenarios/create.tsx', /onCreate=\{canEdit && !locked\s*\?/],
]

describe('物のフォルダを選ぶ欄は FolderSelect（dLffh）', () => {
  // 自動応答はwizard-folder、シナリオ作成はcreate-permission-screenで実操作とAPI0を確認する。
  // シナリオは既存選択を残し、＋行だけmanager理由で止める。残る25画面の旧呼出し確認は維持する。
  it.each(SOURCE_GUARD_SCREENS)('%s は権限があるときだけ作る口を渡す', (path, gate) => {
    expect(read(path)).toMatch(gate)
  })

  it.each(SCREENS.filter(([path]) => !/(contents\/list|basic\.tsx|field-new|field-edit|hq-templates\/console)/.test(path)))('%s は FolderSelect を使う（フォルダを選ぶ素の Select を残さない）', (path) => {
    const source = read(path)
    expect(source).toContain('<FolderSelect')
    expect(source).not.toMatch(/<Select[^>]*aria-label="(?:フォルダ|所属フォルダ|入れるフォルダ|置き場（フォルダ）|シナリオのフォルダ|友だち情報欄のフォルダ)"/s)
  })

  it('作る受け口は画面に書かず、共通部品の板で「作って選ぶ」を描画する', () => {
    for (const [path] of SCREENS) {
      expect(read(path)).not.toContain('作って選ぶ')
    }
    render(
      React.createElement(FolderSelect, {
        'aria-label': 'フォルダ',
        folders: [{ value: 'f-1', label: '通常' }],
        value: '',
        onChange: vi.fn(),
        onCreate: vi.fn(async (name: string) => ({ value: 'f-2', label: name })),
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /フォルダ/ }))
    fireEvent.click(screen.getByRole('button', { name: /新しいフォルダを作る/ }))
    expect(screen.getByRole('button', { name: '作って選択する' })).toBeTruthy()
  })
})
