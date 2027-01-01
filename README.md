> 文書：musubo｜区分：今の説明｜最終確認：2027-01-01（日本時間）

# musubo

musubo は、LINE 公式アカウントのお客さま対応・配信・予約をまとめて管理する CRM です。
管理画面は Next.js、お客さま向け画面は LIFF、API と自動処理は Cloudflare Workers・D1 で動きます。

## 主な機能

- お客さまの情報・タグ・対応履歴の管理、1対1の返信
- 一斉配信・ステップ配信・自動返信・リッチメニュー
- 回答フォーム・予約の受付と管理
- 複数アカウントの管理と配信結果の分析

使える機能は権限・接続・設定によって異なります。外部サービスの利用料や運用費用は、それぞれの契約と利用量によります。

## 開発を始める

Node.js の対応版は [package.json](package.json) の `engines`、pnpm の版は `packageManager` を参照してください。

```sh
pnpm install --frozen-lockfile
pnpm -r --filter './packages/*' build
```

接続設定と起動手順は [開発ガイド](docs/development.md)、作業時の決まりは [AGENTS.md](AGENTS.md) を参照してください。
配備と DB 更新には、それぞれ所定の確認が必要です。

## コードと文書の入口

- 管理画面の入口：`apps/web/src/app/`
- 管理画面の本体：`apps/web/src/v8/`
- 共通の型と部品：`apps/web/src/components/templates/`・`apps/web/src/components/shared/`
- API・自動処理：`apps/worker/`
- DB：`packages/db/`
- [コード構成](docs/code-structure.md)
- [文書の目次](docs/README.md)

## 版と更新履歴

正式な版と変更内容は [反映履歴](docs/release-log/README.md)で管理します。未公開の変更は次回反映予定として分けます。

## ライセンス

無断での利用・複製・改変・配布・販売を禁じます。元にした LINE Harness の部分だけは MIT License です。詳しくは [LICENSE](LICENSE) を参照してください。
