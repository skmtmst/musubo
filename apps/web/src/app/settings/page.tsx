'use client'

import { usePageTitle, usePageCrumbs } from '@/components/shell/page-chrome'
import FeatureSettingsScreen from '@/v8/settings/features/screen'

export default function SettingsPage() {
  usePageTitle('機能設定')
  usePageCrumbs([{ label: '設定', href: '/settings/customer-look' }])
  return <FeatureSettingsScreen />
}
