> 文書：friend-add のコード案内｜区分：今の説明｜最終確認：2027-01-01（日本時間）

# 友だち追加URLの決まり（V8）の動き：コードの入口

現役の読み込み先を探す案内です。URL・保存・権限・失敗時の条件は下の動きの説明と要件を読み、ここへ複製しません。

## URLから本体へ

- `/inflow-links/common` → [app/inflow-links/common/page.tsx](../../app/inflow-links/common/page.tsx)
- `/inflow-links/common/rules` → [app/inflow-links/common/rules/page.tsx](../../app/inflow-links/common/rules/page.tsx)

本体：[common.tsx](common.tsx)、[editor.tsx](editor.tsx)、[entry-rules-section.tsx](entry-rules-section.tsx)、[list.tsx](list.tsx)

## 外に見せる名前（index.ts）

- [index.ts](index.ts)：`FriendAddListV8`・`FriendAddEditorV8`・`resendSuppressionText`・`describeFriendAddFailure`・`MESSAGE_TYPE_LABEL`・`useCursorStack`
- [public/entry-rules/index.ts](public/entry-rules/index.ts)：`EntryRulesSection`・`useEntryRules`・`ENTRY_KINDS`・`deliveryLines`・`entryMessageText`・`entrySelections`・`ruleMessage`・`shownRules`
- [public/failure/index.ts](public/failure/index.ts)：`describeFriendAddFailure`
- [public/flow/index.ts](public/flow/index.ts)：`MESSAGE_TYPE_LABEL`
- [public/stop/index.ts](public/stop/index.ts)：`friendAddStopOf`・`OverlapNotice`・`overlapNotesFor`
- [public/text/index.ts](public/text/index.ts)：`resendSuppressionText`
- [public/use-cursor-stack/index.ts](public/use-cursor-stack/index.ts)：`useCursorStack`

機能の内部は宣言元を直接読み、外部は明示された公開入口を使います。Nextのpage・layoutとWorkerのroute登録は直接接続します。決まりは [コードの構成と名前](../../../../../docs/code-structure.md)。

## API・保存の実装へ

- [lib/api.ts](../../lib/api.ts)

HTTP契約は [API文書の一覧](../../../../../docs/README.md#api)、失敗の形式は [エラーの共通契約](../../../../../docs/error-codes.md)。公開名や応答を改名しません。

## 動きと試験

- [BEHAVIOR.md](BEHAVIOR.md)
- [entry-rules.test.ts](entry-rules.test.ts)
- [entry-rules-section.test.tsx](entry-rules-section.test.tsx)
- [list.test.tsx](list.test.tsx)
- [use-cursor-stack.test.tsx](use-cursor-stack.test.tsx)

実行：`NEXT_PUBLIC_API_URL=http://127.0.0.1:8788 pnpm --filter web test -- src/v8/friend-add`。関連する入口の試験も実行してください。保存・入力保持・権限・別店舗・失敗からの回復を守り、文書の整合だけを動作の合格に数えません。
