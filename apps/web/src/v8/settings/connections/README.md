# 設定 › 連携

つなげるサービスを1つずつ並べ、［連携］からつなぎ始める画面（`/settings/connections`）。

- [catalog.ts](catalog.ts)：出すサービスとジャンル
- [screen.tsx](screen.tsx)：画面。[list.tsx](list.tsx) が行、[store-choice.tsx](store-choice.tsx) がお店を選ぶ窓
- [use-service-states.ts](use-service-states.ts)：予約サイト以外のつなぎ具合。[use-booking-sites.ts](use-booking-sites.ts)：予約サイトのつなぎ具合
- [booking-site-connect.tsx](booking-site-connect.tsx)：予約サイトの窓。[stripe-connect.tsx](stripe-connect.tsx)：Stripe の窓
- 動きの決まり：[BEHAVIOR.md](BEHAVIOR.md)
