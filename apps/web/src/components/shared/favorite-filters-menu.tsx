'use client'

import { Children, isValidElement, useRef, useState, type ReactNode } from 'react'
import { Bookmark, Check } from 'lucide-react'
import Button from './button'
import ActionMenu from './action-menu'
import type { MenuPortalAlign } from './menu-portal'

export type FavoriteFilterItem = {
  id: string
  label: string
  count?: number | string
  selected: boolean
  /** 条件を足していない項目。画面の初期値やURLは変更しない。 */
  isDefault?: boolean
  disabled?: boolean
  title?: string
  ariaLabel?: string
  description?: string
  onSelect: () => void
}
export type FavoriteFilterGroup = {
  id: string
  heading?: string
  items: FavoriteFilterItem[]
  /** 複数条件など、単一のvalueだけでは表せない場合に明示する。 */
  active?: boolean
}
export type FavoriteFiltersMenuProps = {
  groups: FavoriteFilterGroup[]
  triggerLabel?: ReactNode
  align?: MenuPortalAlign
  /** URLを持つ画面は、既存の一括更新を渡す。個別の更新から合成しない。 */
  onClearAll?: () => void
}

function labelText(node: ReactNode): string {
  return Children.toArray(node).map(child => isValidElement<{ children?: ReactNode }>(child) ? labelText(child.props.children) : String(child)).join('')
}

/** 元の選び直し・無効項目・件数をそのまま共通メニューへ渡す。 */
export function favoriteFilterChoices<T extends string>({ id, label, options, value, defaultValue, onChange, onClear, disabled, active }: {
  id: string; label: string
  options: { value: T; label: ReactNode; count?: number | string; disabled?: boolean; title?: string; ariaLabel?: string; description?: string }[]
  value: T; defaultValue: T; onChange: (value: T) => void; onClear?: () => void; disabled?: boolean; active?: boolean
}): FavoriteFilterGroup {
  return { id, heading: label, active, items: options.map((option, index) => ({
    id: option.value || `option-${index}`, label: labelText(option.label), count: option.count,
    selected: option.value === value, isDefault: option.value === defaultValue,
    disabled: disabled || option.disabled, title: option.title, ariaLabel: option.ariaLabel, description: option.description,
    onSelect: () => { if (option.value === value && onClear) onClear(); else onChange(option.value) },
  })) }
}

export function favoriteFilterActions({ id, label, items }: { id: string; label: string; items: {
  label: ReactNode; count?: number | string; disabled?: boolean; title?: string; current: boolean; isDefault?: boolean; onClick: () => void
}[] }): FavoriteFilterGroup {
  return { id, heading: label, items: items.map((item, index) => ({ id: String(index), label: labelText(item.label), count: item.count, selected: item.current, isDefault: item.isDefault, disabled: item.disabled, title: item.title, onSelect: item.onClick })) }
}

/** 一覧の状態条件はこの1つの口で選ぶ。見た目・焦点・件数の位置は共通で持つ。 */
export default function FavoriteFiltersMenu({ groups, triggerLabel, onClearAll, align = 'end' }: FavoriteFiltersMenuProps) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const visibleGroups = groups.filter(group => group.items.length > 0)
  if (visibleGroups.length === 0) return null
  const selected = visibleGroups.flatMap(group => group.items.filter(item => item.selected && !item.isDefault))
  const active = visibleGroups.some(group => group.active ?? group.items.some(item => item.selected && !item.isDefault))
  const labels = selected.map(item => item.label)
  const name = active ? `よく使う絞り込み：${labels.join('・') || '適用中'}` : 'よく使う絞り込み'
  return <>
    <Button variant="secondary" filterActive={active} data-filter-active={active || undefined}
      aria-label={name} title={name} aria-haspopup="menu" aria-expanded={open} onClick={event => { anchor.current = event.currentTarget; setOpen(value => !value) }} icon={<Bookmark size={16} aria-hidden="true" />}>
      {triggerLabel ?? (active ? labels.length === 1 ? labels[0] : labels.length > 1 ? `絞り込み（${labels.length}件）` : '絞り込み中' : 'よく使う絞り込み')}
    </Button>
    <ActionMenu open={open} onClose={() => setOpen(false)} anchorRef={anchor} align={align} matchAnchorWidth ariaLabel="よく使う絞り込み" choiceHeading={visibleGroups[0]?.heading ?? '条件'} items={[
      ...visibleGroups.flatMap((group, groupIndex) => group.items.map((item, index) => ({
        id: `${group.id}:${item.id}`, label: item.label, count: item.count, disabled: item.disabled, title: item.title,
        'aria-label': item.ariaLabel, 'aria-description': item.selected ? '選択中' : undefined, description: item.description,
        icon: item.selected ? <Check size={16} aria-hidden="true" /> : <span aria-hidden="true" />,
        sectionBefore: index === 0 ? group.heading : undefined, dividerBefore: groupIndex > 0 && index === 0,
        onSelect: item.onSelect,
      }))),
      ...(active && onClearAll ? [{ id: 'clear-all', label: 'すべて外す', dividerBefore: true, onSelect: onClearAll }] : []),
    ]} />
  </>
}
