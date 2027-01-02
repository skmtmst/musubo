'use client'

import PagePending from '@/components/templates/page-pending'

import Link from '@/components/shared/list-navigation'
import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import {
  Building2,
  MessagesSquare, Handshake,
  LayoutDashboard,
  Megaphone,
  Menu,
  ScrollText,
  ShieldCheck,
  X,
} from 'lucide-react'
import TopBar from '@/components/shared/top-bar'
import { PageChromeProvider, usePageChrome } from '@/components/shell/page-chrome'
import SidebarUserMenu from '@/components/shared/sidebar-user-menu'
import SidebarVersion from '@/components/layout/sidebar-version'
import NewVersionNotice from '@/components/shell/new-version-notice'
import OpsBrand from './ops-brand'
import { SIDEBAR_AUTO_COLLAPSE_BELOW } from '@/components/layout/sidebar-collapse'
import { humanizeErrorText } from '@/components/shared/human-error-text'
import { PageHeading } from '@/components/templates/page-frame'
import { useOverlayFocus } from '@/components/shared/overlay-utils'
import { SIDEBAR_TOGGLE_EVENT } from '@/lib/events'
import { logoutAndGoToLogin } from '@/lib/logout'
import type { OpsMe } from '@/lib/api'
import { useOpsMenuCounts, type OpsMenuCounts } from './use-menu-counts'
import shellStyles from '@/components/app-shell.module.css'
import nav from '@/components/layout/sidebar.module.css'
import styles from './shell.module.css'

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * 運営コンソールの V8 の外枠（絵  ほか運営の板一式）。
 *
 * 統括・店舗と同じ外側（左メニュー 240・上の帯 60・白い板1枚）に、
 * 運営のメニューだけを載せる。見た目は共通の左メニュー・外枠の class を
 * そのまま使い、値は変えない。認証・担当者の取得は呼び元（OpsShell）が持つ。
 */

export const OPS_MENU: Array<{ href: string; label: string; icon: typeof LayoutDashboard; badge?: keyof OpsMenuCounts }> = [
  { href: '/ops/dashboard', label: 'ダッシュボード', icon: LayoutDashboard },
  { href: '/ops/applications', label: '申込アカウント', icon: Building2, badge: 'applications' },
  { href: '/ops/tenants', label: '契約先アカウント', icon: Building2 },
  { href: '/ops/agencies', label: '代理店', icon: Handshake },
  { href: '/ops/support', label: 'お問い合わせ', icon: MessagesSquare, badge: 'support' },
  { href: '/ops/announcements', label: 'お知らせ', icon: Megaphone },
  { href: '/ops/audit', label: '監査ログ', icon: ScrollText },
]

function normalizeOpsPath(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/)[0] ?? ''
  const trimmed = withoutQuery.replace(/\/+$/, '')
  return trimmed || '/'
}

function pathMatches(cleanPath: string, href: string): boolean {
  return cleanPath === href || cleanPath.startsWith(`${href}/`)
}

/** 道から画面名を引く（パンくずの最後の段）。 */
export function opsTitleForPath(pathname: string): string {
  const clean = normalizeOpsPath(pathname)
  if (pathMatches(clean, '/ops/tenants/detail')) return '契約先の詳細'
  if (pathMatches(clean, '/ops/applications/detail')) return '申込アカウント › 詳細'
  const all = [
    ...OPS_MENU,
    // 「代理店」へ転送するだけのページ。移る間も画面名を空にしない。
    { href: '/ops/rates', label: '代理店' },
    { href: '/ops/members', label: 'メンバー管理' },
    { href: '/ops/invite', label: 'メンバーの招待' },
    { href: '/ops/two-factor', label: '二段階認証' },
    // 「申込アカウント」へ転送するだけのページ。
    { href: '/ops/pricing-conditions', label: '申込アカウント' },
  ]
  const hit = all.filter((item) => pathMatches(clean, item.href))
    .sort((a, b) => b.href.length - a.href.length)[0]
  return hit?.label ?? ''
}

type OpsShellProps = {
  me: OpsMe | null
  meError: string
  onRetryMe: () => void
  pathname: string
  /** 代理ログイン中の帯など、板の上に出すもの。 */
  banner?: ReactNode
  children: ReactNode
  /** 運営ではない人の画面で、メニューと呼び名を差し替える。 */
  area?: { name: string; console: string; menu: typeof OPS_MENU; home: string; login: string }
}

/** 中の画面が usePageTitle で渡した名前（記事の題名など）を上の帯のパンくずの最後に出す。 */
export default function OpsShellV8(props: OpsShellProps) {
  return <PageChromeProvider><OpsShellFrame {...props} /></PageChromeProvider>
}

function OpsShellFrame({
  me,
  meError,
  onRetryMe,
  pathname,
  banner,
  children,
  area,
}: OpsShellProps) {
  const pageChrome = usePageChrome()
  const [collapsed, setCollapsed] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const drawerRef = useOverlayFocus<HTMLElement>(drawer, () => setDrawer(false))

  // iPad 横（1024px）ではアイコンだけの列で開く。店の画面の左メニューと同じ幅の決まり。
  useIsoLayoutEffect(() => { if (window.innerWidth < SIDEBAR_AUTO_COLLAPSE_BELOW) setCollapsed(true) }, [])
  // 上の帯の畳むボタン（⌘\）を受ける。共通の左メニューと同じ合図。
  useEffect(() => {
    const onToggle = () => setCollapsed((v) => !v)
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, onToggle)
    return () => window.removeEventListener(SIDEBAR_TOGGLE_EVENT, onToggle)
  }, [])
  useEffect(() => { setDrawer(false) }, [pathname])

  const counts = useOpsMenuCounts(!area && me !== null, pathname)
  const cleanPath = normalizeOpsPath(pathname)
  const areaName = area?.name ?? '運営'
  const entries = area?.menu ?? OPS_MENU
  const loginPath = area?.login ?? '/ops/login'
  const isActive = (href: string) => href === area?.home ? cleanPath === href : pathMatches(cleanPath, href)
  const title = area ? entries.find((item) => isActive(item.href))?.label ?? '' : opsTitleForPath(pathname)
  const subTitle = pageChrome.title?.trim() ?? ''
  const topBarTitle = title
    ? `${areaName} › ${title}${subTitle && subTitle !== title ? ` › ${subTitle}` : ''}`
    : subTitle ? `${areaName} › ${subTitle}` : areaName

  const menu = (
    <>
      <OpsBrand compact={collapsed && !drawer} />
      <nav className={nav.nav} aria-label={`${areaName}メニュー`}>
        <div className={nav.section}>
          <p className={nav.sectionToggle}>
            <span className="min-w-0 flex-1 truncate text-left">{areaName}</span>
          </p>
          {entries.map((item) => {
            const Icon = item.icon
            const active = isActive(item.href)
            const count = item.badge ? counts?.[item.badge] ?? 0 : 0
            const shown = count > 99 ? '99+' : String(count)
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={false}
                title={count > 0 ? `${item.label}（未対応 ${count}件）` : item.label}
                aria-label={count > 0 ? `${item.label}、未対応${count}件` : undefined}
                aria-current={active ? 'page' : undefined}
                className={`${nav.item} ${active ? nav.active : ''}`}
              >
                <Icon aria-hidden="true" />
                <span className={`${nav.itemLabel} min-w-0 flex-1 truncate`}>{item.label}</span>
                {count > 0 ? <span className={nav.badge} aria-hidden="true">{shown}</span> : null}
              </Link>
            )
          })}
        </div>
      </nav>
      {area ? null : <p className={styles.auditMark} title="契約先のデータを扱います。操作はすべて記録されます">
        <ShieldCheck aria-hidden="true" />
        {collapsed && !drawer ? <span className="sr-only">操作は記録されます</span> : <span>操作は記録されます</span>}
      </p>}
      <div className={nav.collapseHide}><SidebarVersion /></div>
      <SidebarUserMenu name={me?.name || '—'} role={areaName} collapsed={collapsed && !drawer} pathname={pathname} items={[
        ...(area ? [] : [{ id: 'members', label: 'メンバー管理', href: '/ops/members' }]),
        ...(area ? [] : [{ id: 'two-factor', label: me?.totpEnabled ? '二段階認証（設定済み）' : '二段階認証の設定', href: '/ops/two-factor' }]),
        { id: 'logout', label: 'ログアウト', tone: 'danger', dividerBefore: true, onSelect: () => void logoutAndGoToLogin(loginPath) },
      ]} />
    </>
  )

  return (
    <div className={shellStyles.shell} data-design-node="CyW0E">
      <div className={styles.mobileBar}>
        <button type="button" aria-expanded={drawer} onClick={() => setDrawer(true)} className={styles.mobileButton}>
          <Menu aria-hidden="true" />
          メニュー
        </button>
        <span className={styles.mobileTitle}>{title}</span>
      </div>
      {drawer ? (
        <>
          <button type="button" aria-label="メニューを閉じる" onClick={() => setDrawer(false)} className={styles.scrim} />
          <aside ref={drawerRef} aria-label={`${areaName}メニュー（開いた形）`} className={styles.drawer}>
            <button type="button" aria-label="メニューを閉じる" onClick={() => setDrawer(false)} className={styles.drawerClose}>
              <X aria-hidden="true" />
            </button>
            {menu}
          </aside>
        </>
      ) : null}
      {banner}
      <div className={shellStyles.workspace}>
        <aside className={nav.desktop} data-collapsed={collapsed ? '' : undefined}>
          {menu}
        </aside>
        <div className={`${shellStyles.side} ${styles.side}`}>
          <div className="hidden xl:block v8-topbar-wrap">
            <TopBar
              title={topBarTitle}
              manualHref={null}
              accounts={[{ id: 'ops', label: area?.console ?? '運営コンソール', mark: 'm' }]}
              selectedAccountId="ops"
              onAccountChange={() => undefined}
              roleLabel={areaName}
              accountScopeLabel={areaName}
              userName={me?.name ?? ''}
              onLogout={() => logoutAndGoToLogin(loginPath)}
              showIdentity={false}
              v8Chrome
              chromeVariant="shell"
              menuCollapsed={collapsed}
            />
          </div>
          <main id="ops-main" tabIndex={-1} className={shellStyles.main}>
            {/* 新しいバージョンの案内と、画面を移った時の自動の再読み込み。店・統括の外枠と同じ部品。 */}
            <NewVersionNotice className={shellStyles.securityNotice} />
            <div className={shellStyles.content} data-content-layout="ops">{!me && meError ? <PagePending title={title || '運営コンソール'} failed description={humanizeErrorText(meError)} onRetry={onRetryMe} /> : children}</div>
          </main>
        </div>
      </div>
    </div>
  )
}

/**
 * 板の中の頭（題・説明・右の操作）と、その下の数の帯。
 * 「操作は記録されます」の注意は左メニューの下の小さな印1つにまとめ、
 * 各画面の帯は出さない。
 */
export function OpsHead({
  title,
  description,
  actions,
  stats,
  band,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
  stats?: ReactNode
  /** 見出しの下に置く数の帯。 */
  band?: ReactNode
}) {
  return (
    <div className={styles.head}>
      <PageHeading title={title} help={description} actions={actions} inset="none" />
      {band}
    </div>
  )
}
