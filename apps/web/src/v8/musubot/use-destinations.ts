import { useCallback } from 'react'
import { useRouter } from 'next/navigation'
import type { StaffMember } from '@line-crm/shared'
import { menuItemForPath } from '@/components/view-permission-gate'
import { canEditFeature, canViewFeature } from '@/lib/staff-capability'
import { effectiveStaffRole } from '@/lib/staff-identity-state'
import { requestUnsavedAction } from '@/lib/unsaved-action'
import { stageInquiry } from './inquiry'
import type { ChatDestinations } from './use-musubot-chat'

const INQUIRY_PAGE = '/hq/support'

/**
 * 押しても「権限がありません」になる画面へは案内しない。
 * 見せるかどうかの番は画面の入口（ViewPermissionGate）がするので、ここで迷う物は案内しない側に倒す。
 */
function canReach(href: string, identity: StaffMember | null): boolean {
  const { pathname, search } = new URL(href, 'https://musubo.invalid')
  if (/^\/(?:hq|accounts)(?:\/|$)/.test(pathname)) return identity?.accountScope === 'all'
  const role = effectiveStaffRole(identity)
  if (role !== 'staff' && role !== 'viewer') return role !== null
  const item = menuItemForPath(pathname, search.slice(1))
  if (!item || item.href === '/staff') return false
  const key = item.permissionKey ?? item.href
  return (item.required === true && !item.staffPermissionApplies) || canEditFeature(key, role) || canViewFeature(key, role)
}

/** 会話からほかの画面へ進む口。書きかけがある画面では、その画面が先に確かめる。 */
export function useDestinations({ screen, phone, identity, onMoved, onHanded }: {
  screen: string
  phone: boolean
  identity: StaffMember | null
  onMoved: () => void
  onHanded: () => void
}): ChatDestinations {
  const router = useRouter()
  const seesHeadquarters = identity?.accountScope === 'all'
  const go = useCallback((href: string) => {
    requestUnsavedAction(() => {
      router.push(href)
      onMoved()
    })
  }, [onMoved, router])
  const openInquiry = useCallback((draft: { subject: string; body: string }, onLeave: (handed: boolean) => void) => {
    const hand = () => {
      const handed = stageInquiry(draft)
      if (handed) onHanded()
      onLeave(handed)
      return handed
    }
    // もう開いている時は移らない。書きかけを捨てる確認も出さず、後ろへ書き足すだけにする。
    if (screen === INQUIRY_PAGE) hand()
    else requestUnsavedAction(() => { if (hand()) router.push(INQUIRY_PAGE) })
  }, [onHanded, router, screen])
  const canOpen = useCallback((href: string) => canReach(href, identity), [identity])
  return {
    // 閲覧だけの人は、ページは開けても送れない。
    canOpenInquiry: seesHeadquarters && effectiveStaffRole(identity) !== 'viewer',
    openInquiry, canOpen, go, phone,
  }
}
