'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { SettingsPage } from '@/components/templates'
import SettingsInnerNav from '@/components/layout/settings-inner-nav'
import { usePageCrumbs, usePageTitle } from '@/components/shell/page-chrome'
import Notice from '@/components/shared/notice'
import { usePermissionLockReason } from '@/components/shared/use-permission-lock-reason'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { accountOfMark, shopifyLinkOf, shopifyOpenOf } from '@/lib/login-return'
import { useAccount } from '@/contexts/account-context'
import { useAccountStyle } from '@/hooks/use-account-style'
import { useBookingMediaStoreSelection } from '../booking-media/use-store-selection'
import BookingSiteConnect from './booking-site-connect'
import { connectionGenres } from './catalog'
import ConnectionList, { type ConnectionState } from './list'
import { useServiceStates } from './use-service-states'
import { useBookingSites, type BookingSite } from './use-booking-sites'
import MailConnect from './mail-connect'
import StoreChoice from './store-choice'
import ShopifyConnect, { ShopifyWaiting } from './shopify-connect'
import StripeConnect from './stripe-connect'
import UberDirectConnect from './uber-direct-connect'
import styles from './connections.module.css'

const siteState = (site: BookingSite): ConnectionState => site.paused ? 'paused' : site.connected ? 'on' : site.started ? 'started' : 'off'
const SITE_CODES = ['tabelog', 'hotpepper', 'gurunavi', 'ikyu', 'retty']

/** 使える店だけに出す行。使えると分かるまで出さない。 */
const WAIT_CODES = ['stripe', 'shopify', 'uber-direct', 'hotpepper-beauty', 'epark', 'google-calendar']

/** 設定 › 連携。つなげるサービスを1つずつ並べ、［連携］からつなぎ始める。 */
export default function ConnectionsScreen() {
  usePageTitle('連携')
  usePageCrumbs([{ label: '設定', href: '/settings/customer-look' }])
  const { accounts, selectedAccountId, setSelectedAccountId } = useAccount()
  const style = useAccountStyle(selectedAccountId)
  const restaurant = style.data?.style === 'restaurant'
  const store = useBookingMediaStoreSelection(restaurant ? selectedAccountId : null)
  const router = useRouter()
  const canManage = canManageRole(useStaffRole())
  const lockedReason = usePermissionLockReason(canManage, 'manager')
  const { sites, failed, refresh } = useBookingSites(selectedAccountId, store.id)
  const services = useServiceStates(selectedAccountId, canManage, style.data?.styleSelected === true ? style.data.style : null)
  const { stripe, shopify, uberDirect } = services
  const search = useSearchParams()
  const returned = search.get('stripe')
  const returnedShop = search.get('shopify')
  const link = shopifyLinkOf(search.toString())
  const [open, setOpen] = useState<string | null>(returned ? 'stripe' : returnedShop || link ? 'shopify' : search.get('open') === 'mail' ? 'mail' : null)
  // Shopify の画面で連携済みのアカウントを開いた時は、そのアカウントに替えてから窓を出す。
  const mark = shopifyOpenOf(search.toString())
  const marked = useRef(false)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (!mark || marked.current || !accounts.length) return
    marked.current = true
    void accountOfMark(mark, accounts.map((account) => account.id)).then((id) => {
      if (!id) { setMissing(true); return }
      setSelectedAccountId(id)
      setOpen('shopify')
    })
  }, [mark, accounts, setSelectedAccountId])
  // 2つ以上のアカウントがある人は、ログインの直後は何も選ばれていない。窓の中で選び直せるように、先頭で始める。
  useEffect(() => {
    if (link && !selectedAccountId && accounts[0]) setSelectedAccountId(accounts[0].id)
  }, [link, selectedAccountId, accounts, setSelectedAccountId])
  const target = sites?.find((site) => site.code === open)
  const siteStates = sites ? Object.fromEntries(sites.map((site) => [site.code, siteState(site)]))
    : Object.fromEntries(SITE_CODES.map((code) => [code, failed || store.status === 'error' ? 'unknown' as const : store.status === 'ready' && !store.id ? 'off' as const : 'loading' as const]))
  const hidden = (key: string) => services.states[key] === 'hidden' || (WAIT_CODES.includes(key) && !services.states[key])
  const states: Record<string, ConnectionState> = {
    ...(canManage ? {} : { claude: 'off', chatgpt: 'off' }),
    ...Object.fromEntries(Object.entries(services.states).filter((entry): entry is [string, ConnectionState] => entry[1] !== 'hidden')),
    ...siteStates,
  }
  const choosingStore = open !== null && SITE_CODES.includes(open) && store.status === 'ready' && !store.id
  const openService = (key: string) => {
    if (!canManage && states[key] !== 'on') return
    if (states[key] === 'paused' && SITE_CODES.includes(key)) router.push('/settings/booking-media')
    else setOpen(key)
  }
  const closeStripe = () => {
    setOpen(null)
    if (returned || returnedShop || link || mark) router.replace('/settings/connections', { scroll: false })
  }
  return (
    <SettingsPage readOnly={!canManage} layout="narrow-nav" title="連携" help="ほかのサービスとつなぎます。［連携］を押すと、つなぎ方を順に案内します。" navigation={<SettingsInnerNav inline />}>
      <div className={styles.body}>{missing ? <Notice tone="warn">このお店と連携しているアカウントが見つかりません。連携した人のログインで開いてください。</Notice> : null}<ConnectionList genres={connectionGenres({ restaurant, ecShop: services.ecShop, hidden })} states={states} onOpen={openService} onReload={() => { refresh(); services.refresh() }} lockedReason={lockedReason} /></div>
      {choosingStore ? <StoreChoice stores={store.stores} onChoose={store.choose} onClose={() => setOpen(null)} /> : null}
      {target && selectedAccountId ? <BookingSiteConnect key={target.code} accountId={selectedAccountId} storeId={store.id} site={target} onRefresh={refresh} onClose={() => setOpen(null)} /> : null}
      {open === 'mail' && selectedAccountId ? <MailConnect key={selectedAccountId} accountId={selectedAccountId} canManage={canManage} lockedReason={lockedReason ?? ''} onChanged={services.refresh} onClose={() => setOpen(null)} /> : null}
      {open === 'stripe' && stripe && selectedAccountId ? <StripeConnect accountId={selectedAccountId} connection={stripe} returned={returned} onChanged={services.refresh} onClose={closeStripe} /> : null}
      {open === 'shopify' && shopify && selectedAccountId ? <ShopifyConnect key={selectedAccountId} accountId={selectedAccountId} accounts={accounts} onAccount={setSelectedAccountId} link={link} canManage={canManage} lockedReason={lockedReason} connection={shopify} returned={returnedShop} onChanged={services.refresh} onClose={closeStripe} />
        : open === 'shopify' && link && selectedAccountId ? <ShopifyWaiting failed={services.states.shopify === 'unknown'} onRetry={services.refresh} onClose={closeStripe} /> : null}
      {open === 'uber-direct' && uberDirect && selectedAccountId ? <UberDirectConnect canManage={canManage} lockedReason={lockedReason ?? ''} accountId={selectedAccountId} connection={uberDirect} onChanged={services.refresh} onClose={() => setOpen(null)} /> : null}
    </SettingsPage>
  )
}
