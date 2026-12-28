'use client'

import { useState } from 'react'
import Dialog from '@/components/shared/dialog'
import RadioCard, { RadioCardGroup } from '@/components/shared/radio-card'

/** お店が2つ以上ある時だけ、どのお店の予約をつなぐかを先に選ぶ。 */
export default function StoreChoice({ stores, onChoose, onClose }: { stores: { id: string; name: string }[]; onChoose: (id: string) => void; onClose: () => void }) {
  const [picked, setPicked] = useState('')
  return (
    <Dialog open title="どのお店をつなぎますか？" description="予約サイトは、お店ごとにつなぎます。" designWidth={480} footerAlign="center" confirmLabel="次へ" confirmDisabled={!picked} onConfirm={() => onChoose(picked)} onCancel={onClose}>
      <RadioCardGroup legend="お店">
        {stores.map((store) => <RadioCard key={store.id} name="connect-store" value={store.id} checked={picked === store.id} onChange={(id: string) => setPicked(id)} title={store.name} variant="form" />)}
      </RadioCardGroup>
    </Dialog>
  )
}
