> 文書：musubo サービスサイト（Xserver）｜区分：今の説明｜最終確認：2026-10-19（日本時間）

# musubo サービスサイト（Xserver）

## 目的と配置

`sites/musubo/` はサービスの入口専用の静的サイト。Node.js 20以降でHTML/CSS/JS/SVGを生成し、XserverではNodeやPHPの実行を必要としない。既存のCloudflare管理画面・Worker・DB・メール受信処理とは独立している。Sites等の別ホスティングは使用しない。

- 正式公開用（公開中）：`https://musubo.jp` — 2026-10-05にXserverのapexへ本番反映済み。`/`・`/privacy/`・`/terms/`・`/legal/`・`/contact/` がHTTPS 200、法務ページは施行日 `2026-10-04`、`noindex` はHTML・HTTPヘッダーともに無し、`sitemap.xml` に `<loc>` 5件。
- 確認・検証用：`https://stg.musubo.jp`
- 検証サイトの配置先：Xserverサーバーパネルで設定したstg専用の公開フォルダ（サーバー利用者名・内部の絶対パスは非公開の配備記録で管理）
- 新規登録・ログイン：確認用サイトは検証環境の管理画面 `https://stg-admin.musubo.jp`（2026-10-13に `nen-line-stg-admin.pages.dev` から変更。同じ検証環境の公開ドメイン）、正式公開用は `https://admin.musubo.jp`。アプリのドメインや認証設定はこのサイトからは変更しない。

2026-09-13、Masatoが検証用は `stg.musubo.jp` に分ける方針へ変更し、設置を明示承認。今後の検証配備はapexへ行わない。`previewOrigin` と正式公開用の `origin` は別に管理する。検証用Apache設定はstg以外のHostを拒否し、将来 `musubo.jp/stg.musubo.jp/` から同じ確認版が表示されることも防ぐ。これは一般閲覧を制限する認証ではない（確認用バナー・noindexは維持）。

ブランドは「人と人を、結ぼう」。緑・温かい白・太いゴシック（M PLUS 1）の見出しと、2本の線がつながる幾何学的なmのシンボル。シンボルは独自のSVGで、外部画像・外部フォント・トラッカーは使用しない。商標の利用可否や登録の調査を行ったものではない。

| URL | 内容 |
| --- | --- |
| `/` | サービス紹介（3Dの場面）、業種、できること、料金、FAQ、ニュース |
| `/terms/` | 利用規約（運営者による確認待ち） |
| `/privacy/` | プライバシーポリシー（運営者による確認待ち） |
| `/legal/` | 特定商取引法に基づく表記（取引条件・連絡先の確定待ち） |
| `/contact/` | 公式LINEの準備状況と運営会社 |
| `/mihon/` | 業種のスタイルごとの紹介動画（6本、合計約11MB。見えている動画だけを再生する） |

## 現状確認（2026-09-13）

- 基準：`codex/development` `db26eddb4ea984d973ef17a431df5bc878774b60`。
- LINEの元作業ツリーはクリーン。親の既存作業ツリーにある未追跡 `output/` / `work/` は触らず、専用コピーで実装。
- `DOCTOR_LOCAL=1 bash scripts/codex/doctor.sh`：合格。秘密値は読み取っていない。
- Xserverのapex用領域は、初回監査時点では初期ページ・既存 `.htaccess`・`.user.ini` のみだった。
- 初回は `musubo.jp` の名前解決ができなかった。追加確認でCloudflare管理、apexのA/AAAAは未登録、メールのMXは既存Cloudflare Email Routingを使用していることを確認。
- Masatoの追加依頼：`musubo.jp` を確認用サービスサイトのドメインとしてXserverに配置したい。登録・ログインは既存のCloudflare検証環境へつなぐ想定。DNS変更・配備は影響範囲の説明と承認後の別工程とする。MX、SPF、メール用サブドメインは変更しない。
- 確認済みのXserverに `curl --resolve` で接続したところ、musubo.jpのHTTPSは証明書検証を有効にしたままHTTP200、HTTPはHTTPSへ301転送。これはapexの確認結果であり、stgの証明書は別途必要。
- #32取り込み後の `7566e7854e705aa2fcf9b38edec55e5aa724c102` をJST 17:40にapex用フォルダへ仮配置した（当時はDNS未追加でmusubo.jp直下への接続を中止していた）。その後apexは正式公開へ進み、2026-10-05の本番反映で `deploy-production.mjs` が配信物を入れ替えている。現状は下の「Xserverでの本番配備手順」を正とし、この行は経緯の記録として残す。
- 仮配置前バックアップを取得済み。保存先・取得時刻・ハッシュは非公開の作業記録に保存する。
- stg用フォルダをJST 17:48にXserverサーバーパネルで追加。初期ファイルは `.user.ini`・`default_page.png`・`index.html` の3件、`.htaccess` は無い。初期HTMLのSHA256は `3be3cd528345bb63771b934886d37c3c9011400095f0506ae3e596cea4ff6190`。SSLはCloudflare DNS認証で別途発行する。
- 既存本番設定の `https://nen-line-admin-98712679.pages.dev/register` はHTTP404。勝手に本番管理画面を配備しない。
- 検証の `https://nen-line-stg-admin.pages.dev/register` と `/login` はHTTP200。確認用サイトはこの環境だけにリンクし、全ページに確認用バナーを表示。

## 内容の根拠

機能は現在の `apps/worker/src/routes/` にある `broadcasts.ts`、`scenarios.ts`、`tags.ts`、`chats.ts`、`forms.ts`、`booking.ts`、`rich-menus.ts`、`hq-banners.ts` とWebの統括画面・メンバー管理に基づく。レストラン専用テスト機能は一般提供機能として広告していない。実績数・導入企業・売上効果・認定マークは創作していない。画面図は説明用サンプルであり、スクリーンショットや実顧客のデータではない。

登録・ログインは `docs/hq-signup-and-password-login.md`、トライアル期間は `apps/worker/src/services/billing-plans.ts` の30日を参照。料金はStripeが正本で、同ファイルの9,800 / 29,800 / 59,800円はfallbackのため広告に使用しない。90日の保存は `packages/shared/src/data-retention.json` の `dataRetentionDays` が正本で、サイトの案内文と実際の削除処理（`apps/worker/src/services/tenant-data-purge.ts` を6時間ごとの定期処理から実行）が同じ値を読む。画面案内だけで削除運用が確認できない状態は解消した。

事業者の名称・所在地・代表者は2026-09-13のMasatoからの回答を使用。電話は取得中、公式LINEは作成中。メールアドレスや電話番号を推測していない。

法務文面は現行実装と以下の一次資料を参考にした**確認用草案**。法的有効性や個別事業への適合性を保証しない。古い `musubo-terms-v0.1-draft` はレストラン実証用で課金条件も異なるため、正式規約として転用していない。

- 消費者庁：通信販売の表示事項・申込条件 https://www.no-trouble.caa.go.jp/what/mailorder/
- 個人情報保護委員会：個人情報保護法ガイドライン（通則編） https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/

## ローカル確認

```sh
cd sites/musubo
node --test test/*.test.mjs
node build.mjs
node preview.mjs
```

プレビューは `http://127.0.0.1:4173/`。このPCからだけアクセスできる。`MUSUBO_PREVIEW_PORT` で別ポートを指定可能。確認用成果物は `dist/preview/`（Git管理外）。JavaScript無効時でも本文、CTA、全法務ページ、FAQは読める。使い方の切替とモバイルメニューのみJSを利用。

CSSとJSはブラウザー標準のみで、外部依存・追加の鍵・DB変更は不要。CIは公開リポジトリの標準 `ubuntu-latest` でテストと確認用ビルドのみを行う。自動公開や有料大型ランナー、成果物アップロードは追加しない。既存の必須PRゲートを省略・変更しない。

## 正式公開前の必須確認

`site.config.mjs` に秘密ではない公開情報を確定して記録する。

- [ ] 電話番号と公式LINEのURL、受付時間
- [ ] Stripeの正式な税込料金、プラン上限、追加費用
- [ ] 支払時期・契約期間・更新日・解約期限・解約の適用時期
- [ ] 返金・キャンセル・不具合時の対応
- [ ] 保存期間・削除・バックアップの運用
- [ ] 委託先・国外での取扱いと必要な同意・説明
- [ ] 全法務文面の運営者承認と施行日（必要に応じて専門家の確認）
- [ ] 実際に本番で `/register` と `/login` が開けるHTTPSのorigin
- [ ] 本番提供機能がこのサービス説明と一致していること
- [ ] musubo.jpのDNS・TLS確認、既存Xserver設定の確認
- [ ] 対象コミットと配備内容を提示したうえでMasatoの本番公開承認

`node build.mjs --production` はこれらの設定が未確定の間はエラーとなる。確認用と本番用の出力を混ぜない。テストのproduction fixtureは架空の値によるテンプレート検証だけで、公開に使わない。

2026-10-05にapexへ本番反映した根拠は、保存済みの利用者共通承認 `user-deployment-20260929-v1` と、Googleビジネス審査の対象ページを先に出すという利用者の明示選択「公開サイトだけ先に反映」である。上のチェック項目は運営者本人が記録するものなので、この反映を理由にエージェント側で印を付けない。

## Xserverでの確認版配備手順

このサイト専用の配備手順を、既存EC・Cloudflareの配備スクリプトと区別する。2026-09-13の最新承認は「stg.musubo.jpへの確認版設置、stg用DNS・HTTPS設定、一般閲覧可能・検索対象外」。これは有料サービスの正式公開・法務文面の承認ではない。apexのDNS、MX、SPF、DKIM、r/rsのメール用設定、ネームサーバーは変更しない。

stg配備スクリプト（2026-10-13から初回設置と更新の両方に対応）：`node sites/musubo/deploy-preview.mjs`（dry-run）→ `node sites/musubo/deploy-preview.mjs --apply`。実行時のみ `MUSUBO_XSERVER_USER` と `MUSUBO_XSERVER_HOST` に確認済みの配備先を渡す（`.env`やGitへ保存しない、SSH鍵は既存設定を使う）。初期ページの監査済みハッシュ、3件だけの初期ファイル一覧、クリーン状態、GitHub最新統合版との一致を確認する。既に `.htaccess` や他のファイルが追加されていたら停止する。stg専用の排他ロック、Webルート外へのバックアップ、反映ハッシュ検証を行う。`.user.ini`・初期画像・apexのファイルは変更しない。失敗時は初期HTMLを復元し、追加した `.htaccess` 等は削除せずバックアップ内へ移動する。設置済みのstgでは更新モードで動く。stg直下のファイル一覧・シンボリックリンク・配信中の全ファイルのハッシュを照合し、刷新前（11件）・刷新後（18件）・3Dのトップ（21件）のどれかの構成と完全一致しなければ上書きせず停止する。バックアップ後に入れ替え、失敗時は旧ファイルを戻し、追加分は削除せず退避してハッシュを再照合する。このスクリプトはstg専用で、apexには使えない（配備先ゲートが `previewOrigin` を要求し、初期3ファイル前提の事前条件がapexでは必ず落ちる）。apexへの反映は下の「Xserverでの本番配備手順」を使う。

1. 親・子両リポジトリの状態とGitHub最新版を再確認し、承認済みのクリーンな統合コミットから新規の出力ディレクトリへ確認用成果物を生成・検査する（`--production` は使わない）。
2. 配備担当が同時に1人であることを確認し、Xserver上のstg専用公開フォルダを `.user.ini` を含めてWebルート外へバックアップ。保存先・時刻は非公開の作業記録で管理する。
3. URLは `https://stg.musubo.jp/` 直下。確認用バナー・noindexを維持し、正式公開用の成果物と混同しない。
4. 生成したstg専用のHost制限・HTTPS転送・ヘッダー・DirectoryIndex・Indexes制御がXserverで有効なことを確認する。既存 `.user.ini`・apex・メール・他のサブドメインは変更しない。
5. 転送対象は生成済みのHTML5ページ、`assets/`、`robots.txt`、`sitemap.xml`、確認済み `.htaccess` のみ。dry-runの差分を確認。ソース、設定ファイル、`.git`、テスト用出力は転送しない。`--delete`、広いディレクトリの削除は禁止。
6. 対象と差分に対する承認後、レビュー済みの専用スクリプトで反映。直後に全ページ、登録・ログイン、TLS、ヘッダー、スマートフォン表示を確認し、対象SHAと結果を報告する。
7. 切り戻しは同じ配備対象をバックアップへ戻す。既存EC、DB、CloudflareのWorker/Pages、メール経路は変更しない。

Cloudflareには `A stg → 確認済みのXserver IP`（DNS only）を追加する。SSLのDNS認証が必要な場合はXserverの画面に表示された `_acme-challenge.stg` のTXTだけを追加し、値をコードへ固定しない。SSL発行・反映後は証明書検証ありのHTTPS、全5ページ、HTTP→HTTPS、noindex、stg以外のHost拒否、登録・ログイン先を検査する。

Xserverの公式手順：<https://www.xserver.ne.jp/manual/man_domain_subdomain_setting.php>、<https://www.xserver.ne.jp/manual/man_server_ssl.php>。DNSはCloudflareで管理し、Xserverへネームサーバーを変更する選択肢は使わない。

## Xserverでの本番配備手順

apex（`https://musubo.jp` 直下）への反映は専用スクリプト `sites/musubo/deploy-production.mjs` を使う。確認版の `deploy-preview.mjs` とは配備先・事前条件・HTMLガードが逆なので流用しない。初回の実運用は2026-10-05の法務文面更新で、それ以降もこの手順を正とする。

`node sites/musubo/deploy-production.mjs`（dry-run）→ `node sites/musubo/deploy-production.mjs --apply`。引数は `--apply` だけを受け付ける。実行時のみ `MUSUBO_XSERVER_USER` と `MUSUBO_XSERVER_HOST` を渡し、`.env`やGitへ保存しない。ユーザー名は `/^[a-z][a-z0-9_-]{0,31}$/` のみ許可する。

- 配備先は `/home/<user>/musubo.jp/public_html`。排他ロックは `/home/<user>/.musubo-production-site-deploy.lock`、バックアップはWebルート外の `/home/<user>/musubo-site-backups`。
- `--apply` は `config.origin === "https://musubo.jp"` でなければ停止する。作業ツリーがクリーンで、対象SHAがGitHubの最新統合版と一致することも確認する。
- 配るのは毎回その場で生成した `build({ production: true })` の成果物。`sites/musubo/dist/` はGit管理外で古い可能性があるため、必ず再ビルドする。対象は21ファイル（2026-10-13の刷新で11件から18件、3Dのトップで `assets/home3d/` の3件を追加）：`.htaccess`、`404.html`、`assets/site.css`、`assets/site.js`、`assets/symbol.svg`、`assets/og.png`、`assets/favicon-16.png`、`assets/favicon-32.png`、`assets/apple-touch-icon.png`、`assets/icon-512.png`、`assets/site.webmanifest`、`assets/home3d/home3d.css`、`assets/home3d/home3d.js`、`assets/home3d/logo.png`、`terms/index.html`、`privacy/index.html`、`legal/index.html`、`contact/index.html`、`robots.txt`、`sitemap.xml`、`index.html`。サーバーが11件か18件の構成なら受け付けて、足りないファイルを追加する。この一覧以外は転送せず、`--delete` や広いディレクトリ削除は行わない。
- HTMLガードは本番マーカー向き。`施行日：2026-12-23` と保存期限の記載が**あること**、`noindex`・`確認用サイト`・`stg.musubo.jp` のstgマーカーが**ないこと**を要求する。確認版の文面を本番へ流すと停止する。
- 遠隔の事前確認は、ウェブルート直下に想定外のエントリがないこと、apexに想定外のファイルがないこと、シンボリックリンクが1つもないことの3点。いずれかに該当したら上書きせず停止し、見つかった一覧を報告する。
- 書き込み前に `before.tar.gz` と `BEFORE_SHA256SUMS` をバックアップ先へ作り、作成後に `sha256sum -c` で検証する。`--exclude='./stg.musubo.jp'` でstgは含めない。
- 配信物も `sha256sum -c SHA256SUMS` で検証してから `install -m 644` で設置し、設置後にもう一度ハッシュを照合する。`readlink -f` でパス一致を確認し、`umask` はバックアップ時 077・設置時 022。
- 失敗時はバックアップから元へ戻し、失敗した出力は `failed-output` として残す。リリースIDは `/^\d{14}-[0-9a-f]{12}$/`。
- 配備後の確認：`/`・`/privacy/`・`/terms/`・`/legal/`・`/contact/` がHTTPS 200、法務2ページの施行日、保存期限の記載、HTML・HTTPヘッダーともに `noindex` が無いこと、`sitemap.xml` に `<loc>` 5件。
- apexのDNS、MX、SPF、DKIM、`r`/`rs` のメール用設定、ネームサーバー、`.user.ini`、初期画像は変更しない。Cloudflareは引き続きDNSのみで、公開サイト自体はXserver直（`server: nginx`）。

テストは `sites/musubo/test/deploy-production.test.mjs`。`node --test sites/musubo/test/*.test.mjs` で確認する。

管理画面の登録同意欄にある `NEXT_PUBLIC_TERMS_URL` / `NEXT_PUBLIC_PRIVACY_URL` / `NEXT_PUBLIC_COMMERCE_LAW_URL` の接続は、法務文面の正式承認・公開後に別工程で行う。草案を登録同意先へつながない。
