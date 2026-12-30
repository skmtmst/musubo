'use client'

import { Suspense, useSyncExternalStore } from 'react'
import { useSearchParams } from 'next/navigation'
import { ArrowRight } from 'lucide-react'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import Card from '@/components/shared/card'
import { usePageTitle } from '@/components/shell/page-chrome'
import { PageContent, PageFrame, PageHeading } from '@/components/templates/page-frame'
import { readPermissionSessionSnapshot, SESSION_SNAPSHOT_CHANGED } from '@/lib/session-snapshot'
import { canAdministerRole, canManageRole, useStaffRole } from '@/lib/staff-role'
import styles from './register.module.css'

const title = '利用開始の準備'
const subscribeSession = (listener: () => void) => {
  window.addEventListener(SESSION_SNAPSHOT_CHANGED, listener)
  return () => window.removeEventListener(SESSION_SNAPSHOT_CHANGED, listener)
}
const serverSession = () => null

export default function LineRegistrationResume() {
  usePageTitle(title)

  return <Suspense fallback={<ResumeFrame href="/accounts/new" allowed={false} locked={false} need="manager" />}>
    <ResumeDestination />
  </Suspense>
}

function ResumeDestination() {
  const pricing = useSearchParams().get('resume') === 'pricing'
  const role = useStaffRole()
  const session = useSyncExternalStore(subscribeSession, readPermissionSessionSnapshot, serverSession)
  const readingImpersonation = session?.impersonation?.mode === 'read'
  const permittedRole = pricing ? canAdministerRole(role) : canManageRole(role)
  const allowed = role !== null && permittedRole && !readingImpersonation
  const locked = role !== null && !allowed
  return <ResumeFrame
    href={pricing ? '/hq/onboarding/pricing' : '/accounts/new'}
    allowed={allowed}
    locked={locked}
    need={pricing ? 'tenantWide' : 'manager'}
  />
}

function ResumeFrame({ href, allowed, locked, need }: {
  href: string
  allowed: boolean
  locked: boolean
  need: 'tenantWide' | 'manager'
}) {
  return <PageFrame kind="wizard" boardId="DxvU8">
    <PageHeading title={title} readOnlyBand={locked ? 'hq' : undefined} readOnlyNeed={need} />
    <PageContent>
      <div className={styles.precheckColumn}>
        <Card layout="vertical" contentPadding="var(--line-resume-card-padding) var(--line-resume-card-padding)" className={styles.lineResumeCard}>
          <PermissionGatedButton allowed={allowed} need={need} href={href} variant="primary" className={styles.lineResumeButton}>
            LINE登録を再開する<ArrowRight size={16} aria-hidden="true" />
          </PermissionGatedButton>
        </Card>
      </div>
    </PageContent>
  </PageFrame>
}
