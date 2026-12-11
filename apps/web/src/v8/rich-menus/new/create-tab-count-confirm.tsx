import ConfirmDialog from '@/components/shared/confirm-dialog'
import { emptyValue } from '@/components/shared/empty-value'
import { type Group, type Page } from './create-types'

/** ①でタブを減らすとき：消えるタブの画像・動きを黙って捨てない。行き先にされているタブは消せない。 */
export function TabCountConfirm({ next, group, pages, tabCount, tabNameAt, removePageBlockers, onApply, onCancel }: {
  /** 減らした後の切替タブの数（0 は「なし」）。null のあいだは出さない。 */
  next: number | null
  group: Group | null
  pages: Page[]
  tabCount: number
  tabNameAt: (index: number) => string
  removePageBlockers: (removed: Page[], remaining: Page[]) => string[]
  onApply: (next: number) => void
  onCancel: () => void
}) {
  const removed = next === null ? [] : group ? pages.slice(next + 1) : []
  const blockers = next === null || !group ? [] : removePageBlockers(removed, pages.slice(0, next + 1))
  const names = next === null
    ? []
    : group
      ? removed.map((p, i) => `タブ${next + 2 + i}「${p.name}」`)
      : Array.from({ length: tabCount - next }, (_, i) => `タブ${next + 2 + i}「${tabNameAt(next + 1 + i)}」`)
  return (
    <ConfirmDialog
      open={next !== null}
      title={blockers.length > 0 ? 'タブの数をいま減らせません' : `タブの数を${next === 0 ? emptyValue('none') : `${(next ?? 0) + 1}つ`}にしますか？`}
      description={
        blockers.length > 0
          ? '消えるタブを行き先にしている切替ボタンがあります。理由を直してから、もう一度お試しください。'
          : `${names.join('・')}の画像と面の動きは消えます。`
      }
      confirmLabel="タブを減らす"
      destructive
      // 減らせないときは押し口ごと出さない。
      onConfirm={blockers.length === 0 && next !== null ? () => onApply(next) : undefined}
      onCancel={onCancel}
    >
      {blockers.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {blockers.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
    </ConfirmDialog>
  )
}
