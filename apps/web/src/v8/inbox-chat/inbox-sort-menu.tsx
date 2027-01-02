'use client'
import { useRef, useState } from 'react'
import { ArrowUpDown } from 'lucide-react'
import ActionMenu from '@/components/shared/action-menu'
import IconButton from '@/components/shared/icon-button'
import { INBOX_SORT_OPTIONS, type InboxSort } from './inbox-model'

/** 題の横の印から並びを選ぶ。選んだ並びは吹き出しとメニューの ✓ で分かる。 */
export function InboxSortMenu({ value, onChange }: { value: InboxSort; onChange: (next: InboxSort) => void }) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const label = INBOX_SORT_OPTIONS.find((option) => option.value === value)?.label ?? INBOX_SORT_OPTIONS[0].label
  return <>
    <IconButton variant="plain" ref={anchorRef} aria-label="並び順" title={`並び順：${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
      <ArrowUpDown aria-hidden size={16} />
    </IconButton>
    <ActionMenu
      open={open}
      anchorRef={anchorRef}
      ariaLabel="並び順"
      onClose={() => setOpen(false)}
      items={INBOX_SORT_OPTIONS.map((option) => ({
        id: option.value,
        label: option.value === value ? `✓ ${option.label}` : option.label,
        'aria-label': option.value === value ? `${option.label}（選択中）` : option.label,
        icon: null,
        onSelect: () => { setOpen(false); onChange(option.value) },
      }))}
    />
  </>
}
