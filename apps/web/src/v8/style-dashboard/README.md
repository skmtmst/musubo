> 文書：style-dashboard のコード案内｜区分：今の説明｜最終確認：2026-10-20（日本時間）

# 業種ダッシュボード（飲食・サロン・面談・教室）の動き：コードの入口

現役の読み込み先を探す案内です。URL・保存・権限・失敗時の条件は下の動きの説明と要件を読み、ここへ複製しません。

## URLから本体へ

- `/` → [app/page.tsx](../../app/page.tsx)

本体：[home.tsx](home.tsx)

## 外に見せる名前（index.ts）

- [index.ts](index.ts)：`HomeDashboard`・`StyleDashboard`
- [public/style-dashboard/index.ts](public/style-dashboard/index.ts)：`StyleDashboard`
- [public/sample-parts/index.ts](public/sample-parts/index.ts)：`STYLE_CONFIG`・`TodayList`・`TodayListColumn`・`SideCard`・`StaffBoard`・`styleMetricLabel`・`StyleBoard`・`StyleRow`・`StyleSideCard`（スタイル体験の見本が同じ部品・言葉で縮めた画面を描くため。ホームを読み込まない）

機能の内部は宣言元を直接読み、外部は明示された公開入口を使います。Nextのpage・layoutとWorkerのroute登録は直接接続します。決まりは [コードの構成と名前](../../../../../docs/code-structure.md)。

- [public/today-check-open/index.ts](public/today-check-open/index.ts)：予約台帳と共有する「今日の確認」の開閉状態。ダッシュボード本体を読み込まない。

## API・保存の実装へ

- [lib/api.ts](../../lib/api.ts)
- [lib/api/helpers/reservation-board.ts](../../lib/api/helpers/reservation-board.ts)
- [lib/api/helpers/styles.ts](../../lib/api/helpers/styles.ts)
- [lib/restaurant-test-api.ts](../../lib/restaurant-test-api.ts)

HTTP契約は [API文書の一覧](../../../../../docs/README.md#api)、失敗の形式は [エラーの共通契約](../../../../../docs/error-codes.md)。公開名や応答を改名しません。

## 動きと試験

- [BEHAVIOR.md](BEHAVIOR.md)
- [date-range.test.ts](date-range.test.ts)
- [home.test.tsx](home.test.tsx)
- [style-dashboard.test.tsx](style-dashboard.test.tsx)

実行：`NEXT_PUBLIC_API_URL=http://127.0.0.1:8788 pnpm --filter web test -- src/v8/style-dashboard`。関連する入口の試験も実行してください。保存・入力保持・権限・別店舗・失敗からの回復を守り、文書の整合だけを動作の合格に数えません。
