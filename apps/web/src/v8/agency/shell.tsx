'use client'

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { Building2, Wallet } from 'lucide-react'
import Button from '@/components/shared/button'
import ListState from '@/components/shared/list-state'
import { captureAdminSessionHandoff } from '@/lib/admin-session'
import { logoutAndGoToLogin } from '@/lib/logout'
import type { OpsMe } from '@/lib/api'
import { ApiError } from '@/lib/api/transport/errors'
import { fetchApi } from '@/lib/api/transport/request'
import { OpsShellV8 } from '@/v8/ops/public/shell/index'
import styles from './agency.module.css'

const LOGIN = '/agency/login'
const MENU = [
  { href: '/agency', label: '報酬', icon: Wallet },
  { href: '/agency/referrals', label: '紹介した契約先', icon: Building2 },
]

/** 代理店の画面の外枠。運営と同じ形で、メニューは2つだけ。本人の代理店を確かめてから中を出す。 */
export default function AgencyShell({ pathname, children }: { pathname: string; children: ReactNode }) {
  const router = useRouter()
  const [me, setMe] = useState<OpsMe | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'failed' | 'denied'>('loading')

  const load = useCallback(async () => {
    setState('loading')
    try {
      captureAdminSessionHandoff()
      const body = await fetchApi<{ data: OpsMe }>('/api/agency/me')
      setMe(body.data)
      setState('ready')
    } catch (caught) {
      const status = caught instanceof ApiError ? caught.status : 0
      if (status === 401) router.replace(LOGIN)
      else setState(status === 403 ? 'denied' : 'failed')
    }
  }, [router])
  useEffect(() => { void load() }, [load])

  if (state !== 'ready') return <div className={styles.gate}>
    {state === 'loading' ? <ListState kind="loading" title="読み込んでいます" />
      : state === 'failed' ? <ListState kind="error" title="画面を表示できませんでした" onRetry={() => void load()} />
      : <><ListState kind="error" title="代理店の画面は使えません" description="代理店のアカウントでログインし直してください。" action={null} />
        <Button onClick={() => void logoutAndGoToLogin(LOGIN)}>ログインし直す</Button></>}
  </div>
  return <OpsShellV8 me={me} meError="" onRetryMe={() => void load()} pathname={pathname}
    area={{ name: '代理店', console: '代理店の画面', menu: MENU, home: '/agency', login: LOGIN }}>{children}</OpsShellV8>
}
