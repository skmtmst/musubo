'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { ArrowRight } from 'lucide-react'
import Button from '@/components/shared/button'
import Card from '@/components/shared/card'
import { usePageTitle } from '@/components/shell/page-chrome'
import { PageContent, PageFrame, PageHeading } from '@/components/templates/page-frame'
import styles from './register.module.css'

const title = '利用開始の準備'

export default function LineRegistrationResume() {
  usePageTitle(title)

  return <PageFrame kind="wizard" boardId="DxvU8">
    <PageHeading title={title} />
    <PageContent>
      <div className={styles.precheckColumn}>
        <Card layout="vertical" contentPadding="var(--line-resume-card-padding) var(--line-resume-card-padding)" className={styles.lineResumeCard}>
          <Suspense fallback={<ResumeLink href="/accounts/new" />}><ResumeDestination /></Suspense>
        </Card>
      </div>
    </PageContent>
  </PageFrame>
}


function ResumeDestination() {
  const pricing = useSearchParams().get('resume') === 'pricing'
  return <ResumeLink href={pricing ? '/hq/onboarding/pricing' : '/accounts/new'} />
}

function ResumeLink({ href }: { href: string }) {
  return <Button href={href} variant="primary" className={styles.lineResumeButton}>
    LINE登録を再開する<ArrowRight size={16} aria-hidden="true" />
  </Button>
}
