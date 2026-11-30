'use client'

import Button from '@/components/shared/button'
import TargetMissing from '@/components/shared/target-missing'
import { resolveMusuboBillingLoadView, type MusuboBillingScreenKey } from './musubo-billing-load-error'
import styles from './musubo-billing-load-state.module.css'

export default function MusuboBillingLoadState({
  screen,
  error,
  onRetry,
  retrying = false,
}: {
  screen: MusuboBillingScreenKey
  error: unknown
  onRetry: () => void
  retrying?: boolean
}) {
  const view = resolveMusuboBillingLoadView(screen, error)

  if (view.kind === 'unauthenticated') {
    return (
      <div data-musubo-billing-load-state="unauthenticated">
        <TargetMissing
          kind="forbidden"
          title={view.title}
          description={view.description}
          action={<Button href={view.backHref} variant="secondary">{view.backLabel}</Button>}
        />
      </div>
    )
  }

  if (view.kind === 'forbidden') {
    const action = (
      <div className={styles.actions}>
        {view.lockedAction ? (
          <Button type="button" variant="primary" lockedReason={view.lockedAction.reason}>
            {view.lockedAction.label}
          </Button>
        ) : null}
        <Button href={view.backHref} variant="secondary">
          {view.backLabel}
        </Button>
      </div>
    )
    return (
      <div data-musubo-billing-load-state="forbidden">
        <TargetMissing
          kind="forbidden"
          title={view.title}
          description={view.description}
          action={action}
        />
      </div>
    )
  }

  if (view.kind === 'not-found') {
    return (
      <div data-musubo-billing-load-state="not-found">
        <TargetMissing
          kind="not-found"
          title={view.title}
          description={view.description}
          backHref={view.backHref}
          backLabel={view.backLabel}
        />
      </div>
    )
  }

  if (view.kind === 'precondition' || view.kind === 'client-error') {
    return (
      <div data-musubo-billing-load-state={view.kind}>
        <TargetMissing
          kind="unspecified"
          title={view.title}
          description={view.description}
          backHref={view.backHref}
          backLabel={view.backLabel}
        />
      </div>
    )
  }

  return (
    <div data-musubo-billing-load-state={view.kind}>
      <TargetMissing
        kind="error"
        title={view.title}
        description={view.description}
        onRetry={onRetry}
        retrying={retrying}
      />
    </div>
  )
}
