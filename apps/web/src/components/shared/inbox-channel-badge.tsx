import { Mail, MessageCircle } from 'lucide-react'
import { InstagramMark } from './brand-marks'
import StatusBadge, { type StatusBadgeTone } from './status-badge'

export type InboxChannel = import('@line-crm/shared').InboxChannel
const CHANNEL: Record<InboxChannel, { label: string; tone: StatusBadgeTone }> = {
  line: { label: 'LINE', tone: 'success' },
  instagram: { label: 'Instagram', tone: 'instagram' },
  email: { label: 'メール', tone: 'neutral' },
}
/** 経路の札だけの色を統一する。顧客タグは各タグの設定色を保つ。 */
export default function InboxChannelBadge({ channel }: { channel: InboxChannel }) {
  const { label, tone } = CHANNEL[channel]
  return <StatusBadge tone={tone} dot={false} size="compact" aria-label={`受信経路：${label}`}>
    {channel === 'instagram' ? <InstagramMark size={14} /> : channel === 'email' ? <Mail aria-hidden size={14} /> : <MessageCircle aria-hidden size={14} />}
    {label}
  </StatusBadge>
}
