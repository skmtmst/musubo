> 文書：booking-bookings のコード案内｜区分：今の説明｜最終確認：2026-12-12（日本時間）

# booking-bookings：コードの入口

現役の読み込み先を探す案内です。URL・保存・権限・失敗時の条件は下の動きの説明と要件を読み、ここへ複製しません。

## URLから本体へ

- `/booking/bookings/detail` → [app/booking/bookings/detail/page.tsx](../../app/booking/bookings/detail/page.tsx)
- `/booking/bookings` → [app/booking/bookings/page.tsx](../../app/booking/bookings/page.tsx)

本体：[day-frame.tsx](day-frame.tsx)、[day-list.tsx](day-list.tsx)、[ledger-body.tsx](ledger-body.tsx)、[ledger-frame.tsx](ledger-frame.tsx)、[month-bar.tsx](month-bar.tsx)、[month-navigation.tsx](month-navigation.tsx)、[visit-actions.tsx](visit-actions.tsx)

## 外に見せる名前（index.ts）

- [index.ts](index.ts)：`usePeopleVisitMarks`・`monthKey`・`monthDifference`・`monthLabel`・`bookingWords`・`PeopleDayList`・`PeopleDayFrame`・`BookingLedgerFrame`・`BookingLedgerBody`・`BookingChipsLabel`・`BookingMonthBar`・`BookingUrlCopy`
- [public/day-frame/index.ts](public/day-frame/index.ts)：`PeopleDayFrame`
- [public/day-list/index.ts](public/day-list/index.ts)：`PeopleDayList`
- [public/ledger-body/index.ts](public/ledger-body/index.ts)：`BookingLedgerBody`
- [public/ledger-frame/index.ts](public/ledger-frame/index.ts)：`BookingLedgerFrame`
- [public/month-bar/index.ts](public/month-bar/index.ts)：`BookingChipsLabel`・`BookingMonthBar`・`BookingUrlCopy`
- [public/month-navigation/index.ts](public/month-navigation/index.ts)：`monthDifference`・`monthKey`・`monthLabel`
- [public/use-visit-marks/index.ts](public/use-visit-marks/index.ts)：`usePeopleVisitMarks`
- [public/words/index.ts](public/words/index.ts)：`bookingWords`

機能の内部は宣言元を直接読み、外部は明示された公開入口を使います。Nextのpage・layoutとWorkerのroute登録は直接接続します。決まりは [コードの構成と名前](../../../../../docs/code-structure.md)。

## API・保存の実装へ

- [lib/api.ts](../../lib/api.ts)

HTTP契約は [API文書の一覧](../../../../../docs/README.md#api)、失敗の形式は [エラーの共通契約](../../../../../docs/error-codes.md)。公開名や応答を改名しません。

## 動きと試験

- 動きの正本：[機能要件の索引](../../../../../docs/v6-requirements/v6-requirements-master-index.md)、[追加要件](../../../../../docs/v8-requirements/README.md)。
- [day-frame.test.tsx](day-frame.test.tsx)
- [day-list.test.tsx](day-list.test.tsx)
- [industry-actions.test.tsx](industry-actions.test.tsx)
- [month-navigation.test.tsx](month-navigation.test.tsx)
- [style-loading.test.tsx](style-loading.test.tsx)

実行：`NEXT_PUBLIC_API_URL=http://127.0.0.1:8788 pnpm --filter web test -- src/v8/booking-bookings`。関連する入口の試験も実行してください。保存・入力保持・権限・別店舗・失敗からの回復を守り、文書の整合だけを動作の合格に数えません。

- 人の予約盤は既存の1行ツールバーを使い、印刷をほかの操作へ集約する。盤内の日付復帰は「本日へ戻る」と表示し、上部の「今日」の表示切替と区別する。期間・取得・印刷内容は変えない。
