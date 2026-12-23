import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { isDeleteConfirmation, normalizeDeleteTitle } from './delete-confirmation'
it.each(['templates/list', 'scenarios/list', 'tags/tags-tab', 'broadcasts/list', 'auto-replies/list', 'forms/list'])('決まり2：%sの削除を確認前に予約実行しない', (file) => {
  const source = readFileSync(`src/v8/${file}.tsx`, 'utf8')
  expect(source).not.toContain('useDeferredDelete')
  expect(source).not.toContain('deferredDelete.schedule')
})


it('単件と一括の削除の題を、対象名と同じ問い方にそろえる', () => {
  expect(normalizeDeleteTitle('フォルダ「週末」を削除する')).toBe('「週末」を削除しますか？')
  expect(normalizeDeleteTitle('3件をまとめて削除しますか？')).toBe('「選択した3件」を削除しますか？')
  expect(normalizeDeleteTitle('予約を取り消しますか？')).toBe('予約を取り消しますか？')
})

it('消す言い方も削除にそろえ、記録の取り消しは削除と扱わない', () => {
  expect(normalizeDeleteTitle('ランク「シルバー」を削除しますか？')).toBe('「シルバー」を削除しますか？')
  expect(isDeleteConfirmation('フォルダを削除する')).toBe(true)
  expect(isDeleteConfirmation('2 人を移して削除する')).toBe(true)
  expect(isDeleteConfirmation('取り消す')).toBe(false)
})

it('削除のあとに続く動きがある文言は、短い「削除する」に縮めない', () => {
  expect(isDeleteConfirmation('下書きを削除して移る')).toBe(false)
  expect(isDeleteConfirmation('削除して開ける')).toBe(false)
})
