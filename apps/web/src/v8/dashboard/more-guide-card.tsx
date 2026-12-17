'use client'
import { useEffect, useState } from 'react'
import Card from '@/components/shared/card'
import { SetupStepList, SetupStepRow, SetupStepLabel } from '@/components/shared/setup-step-row'
import TextLink from '@/components/shared/text-link'
import HelpTip from '@/components/shared/help-tip'
import { DisclosureToggle } from '@/components/shared/disclosure'
import { ProgressBar, StepMark } from '@/components/shared/progress'
import { moreGuideSummary, type MoreGuideStep } from '@/v8/onboarding/public/more-guide/index'
import styles from './first-steps.module.css'

/*
 * はじめにやることが全部済んだ後の「もっと使いこなす」（A08・承認済み Pen 1216-a08-more-guide QQMid v02）。
 * はじめにやることと同じ形（進み具合・畳む・各行の［開く］）。吹き出しのガイドは付けない。
 * 済みは店の実際の設定から決まる。全部済んだらカードを出さない。畳んだ状態は店ごとに覚える。
 */

const foldKey = (accountId: string) => `lh:v8:more-guide-folded:${accountId}`

function readFolded(accountId: string): boolean {
  try { return window.localStorage.getItem(foldKey(accountId)) === '1' } catch { return false }
}

export function MoreGuideCard({ accountId, steps }: { accountId: string; steps: readonly MoreGuideStep[] | undefined }) {
  const [folded, setFolded] = useState(false)
  useEffect(() => { setFolded(readFolded(accountId)) }, [accountId])
  const summary = moreGuideSummary(steps)
  if (!summary || !steps) return null
  const next = steps.find(step => !step.done)?.key
  const toggle = () => {
    const value = !folded
    setFolded(value)
    try { window.localStorage.setItem(foldKey(accountId), value ? '1' : '0') } catch { /* 覚えられなくても畳む */ }
  }
  return (
    <Card as="section" id="more-guide" className={styles.card} layout="vertical" contentPadding="var(--step-card-pad-block) var(--step-card-pad-inline)" gap="var(--step-card-gap)" aria-labelledby="more-guide-title">
      <div className={styles.head}>
        <h2 id="more-guide-title" className={styles.title}>もっと使いこなす</h2>
        <HelpTip label="もっと使いこなすについて">チェックは設定の実データで自動判定。全部済むとこのカードは消えます</HelpTip>
        <span className={styles.count}>{`${summary.done} / ${summary.total} 済み`}</span>
        <span className={styles.pips}><ProgressBar appearance="onboarding" value={summary.done} max={summary.total} label="もっと使いこなすの進み" /></span>
        <span className={styles.spacer} />
        <DisclosureToggle open={!folded} controls="more-guide-list" onToggle={toggle} subject="もっと使いこなす" />
      </div>
      <SetupStepList id="more-guide-list" columns={3} hidden={folded}>
        {steps.map((step, index) => (
          <SetupStepRow key={step.key} done={step.done} next={step.key === next}>
            <StepMark done={step.done} />
            <SetupStepLabel title={step.label}>
              <span aria-hidden="true">{index + 1}. </span><span>{step.label}</span>
              <span className="sr-only">{step.done ? '（済み）' : '（まだ）'}</span>
            </SetupStepLabel>
            {step.done ? null : <TextLink tone="action" emphasis="row-step" href={step.href} className={styles.link} aria-label={`${step.label}を開く`}>開く</TextLink>}
          </SetupStepRow>
        ))}
      </SetupStepList>
    </Card>
  )
}
