'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { Eye } from 'lucide-react'
import Button from '@/components/shared/button'
import Dialog, { DialogActions } from '@/components/shared/dialog'

/** 右欄を畳む画面でも同じ見本を確認できる、作成の型の入口。 */
export default function PreviewLauncher({ children, title = 'LINEの見え方', label = 'LINEの見え方を確認', onOpened, footer }: { children: ReactNode; title?: string; label?: string; onOpened?: () => void; footer?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <>
    <Button type="button" onClick={() => setOpen(true)}><Eye size={16} aria-hidden />{label}</Button>
    <Dialog open={open} title={title} footer={footer != null ? <DialogActions>{footer}</DialogActions> : undefined} onCancel={() => setOpen(false)}>{children ? <OpenedPreview onOpened={onOpened}>{children}</OpenedPreview> : null}</Dialog>
  </>
}

function OpenedPreview({ children, onOpened }: { children: ReactNode; onOpened?: () => void }) {
  useEffect(() => { onOpened?.() }, [onOpened])
  return <>{children}</>
}
