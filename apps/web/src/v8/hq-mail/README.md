> 文書：hq-mail のコード案内｜区分：今の説明｜最終確認：2026-12-01（日本時間）

# 統括の共有メール：コードの入口

統括専用の共有メール受信箱（`/hq/mail`）のコード入口です。店舗受信箱（`/chats`）の権限を広げず、統括権限のあるメンバーだけが共有メールの一覧・件数・本文を確認・対応します。

## URLから本体へ

- `/hq/mail` → [app/hq/mail/page.tsx](../../app/hq/mail/page.tsx)

本体：[screen.tsx](screen.tsx)

## API・権限の実装へ

- 権限判定（画面）：[lib/hq-mail-access.ts](../../lib/hq-mail-access.ts)、[components/view-permission-gate.tsx](../../components/view-permission-gate.tsx)
- API（Worker）：`/api/hq/mail`、`/api/hq/mail/counts`、`/api/hq/mail/operators`、`/api/hq/mail/threads/:id`（返信・対応状況・担当・内部メモ・既読）

## 試験

実行：`NEXT_PUBLIC_API_URL=http://127.0.0.1:8788 pnpm --filter web test -- src/v8/hq-mail`
