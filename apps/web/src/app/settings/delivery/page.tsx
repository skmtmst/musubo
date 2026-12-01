'use client'

import EnvironmentFeatureGate from '@/components/shared/environment-feature-gate'
import StyleGate, { DELIVERY_SETTINGS_ROUTE } from '@/components/shared/style-gate'
import DeliverySettingsPage from '@/v8/settings/delivery/delivery'

/* ★V8-B デリバリー連携（承認案 DL-1 `dF4Ov`／DL-2 `OIY4Z`／DL-3 `kJLks`／DL-4 `X5d8UF`、2026-10-12 利用者承認）。
   新しい画面なので V8 だけで出す。画面は src/v8/settings/delivery。
   飲食店向け（テスト）が使えない環境では、店のスタイルを読みに行く前に共通の案内を出す。飲食店以外の店にも共通の案内を出す。 */
export default function Page() {
  return <EnvironmentFeatureGate feature="デリバリー連携"><StyleGate route={DELIVERY_SETTINGS_ROUTE}><DeliverySettingsPage /></StyleGate></EnvironmentFeatureGate>
}
