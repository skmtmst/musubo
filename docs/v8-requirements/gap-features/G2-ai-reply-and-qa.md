> 文書：G2 AI の要約・返信案 → 登録 Q&A の自動応答｜区分：今の正本｜最終確認：2026-11-30（日本時間）

# G2 AI の要約・返信案 → 登録 Q&A の自動応答

> **現在の決定（B-354・B-355、2026-10-16。Google口コミ返信案は2026-10-29更新）**：提供側の会話 AI は見送り。受信箱の要約・返信案、Q&A のタブと自動応答、AI が答えた記録の入口は出さず、コードは残す。下の画面・オンにする手順は将来要件として保持する。キーワード自動応答と MCP（G9）は残す。バナー生成は別機能として初期オフで残す。Google の口コミ返信案はボタン押下だけで生成する（[段2 §1](../cleanup-stage2-contract.md#order)）。

- 書いた日：2026-10-16 03:40（日本時間・B-340）。担当：配信・受信箱・CRM・分析・連携・統括の系。
- 元：PROPOSAL-SCREENS-1015 G2（板 G2-1〜G2-3）・GAP-SUMMARY 順 3。
- 正本の決定：**B-308 追記 2 ①（AI は最初は要約と返信案＝人が確かめて送る だけ。登録 Q&A の自動応答は店ごとにオン・初期オフ。先に要件 02 の「承認なしの自動返信はしない」を書き換える）**・**Q-18（自動で返すのは店がオンにした登録 Q&A だけ。お金・予約の変更・苦情・個人情報の質問は人へ）**・Q-04（保存期間 ⚖）・Q-11（夜）・Q-37（役割）・B-334 追記（運用者向けの AI の案内とは別の機能）。
- 点検の取り込み（findings-D）：上位 2 y4nixm（［自動で答える］が確かめの窓なしで切り替わる・閲覧のみの扱いが無い）・上位 5 LPkKH（AI が送った答えの文が見られない→行を押すと 質問・答え・元の Q&A）・l1i3v（要約と会話の食い違い・［使わない］・AI の 4 状態・入力欄の固定）・横断（AI 初期オフの店の見え方・閲覧のみの版）・RtAwB（人と AI を分ける＝G3）。
- 前提：要件 02 §14 は 2026-10-16 に「決定 B-337（Q-18）：自動で返すのは店がオンにした登録 Q&A だけ（初めはオフ）。AI の文は返信案で人が送る」に書き換え済み（作業場所 lh-claude-f・未コミット）。この文書はその書き換え後を前提にする。
- 共通：[要件 02](../../v6-requirements/v6-02-inbox-requirements-draft.md)・[要件 08 自動応答](../../v6-requirements/v6-08-auto-reply-requirements-draft.md)・[behavior/02](../behavior/02-inbox.md)・[behavior/08](../behavior/08-auto-reply.md)・共通基盤 §8 PII・Audit・[U1](U1-unsend-and-send-confirm.md)。

## 1. 目的・効く目標・ライバルとの差

- 目的：担当が会話をすぐ掴めて（要約）、返事を早く正しく書ける（返信案）。よくある質問は店が登録した答えで夜でも返せる（Q&A の自動応答）。
- 効く目標：② 直感的（読む量が減る）・③ 作り込める（店の Q&A を育てる）・① 引き継ぎ（AI が何をしたか全部記録に残る）。
- ライバルとの差：LINE 本体の AI チャットボット（2025-11・有料）は根拠が見えない。Lステップ・チャネルトーク・Zendesk にも AI の返信はある。musubo は ①返信案に**元にした Q&A と過去の返事を必ず出す** ②AI の文は送らない（人が送る）③自動で返すのは店が登録・公開した答えそのものだけ ④お金・予約の変更・苦情・個人情報・自信が低い物は必ず人へ。

## 2. 要件

### 2-1. 画面（板 ID）

| 板 | 場所 | 足す物 |
|---|---|---|
| l1i3v（G2-1） | 受信箱の会話（`M0393` の写し） | 会話の頭の下に「要約」（3 行・畳める・［作り直す］・作った時刻「10:12 時点」）。入力欄の上に「返信案」カード：案の文・元にした物の札（Q&A 2 件・過去の返事 1 件）・［入力欄に入れる］［作り直す］［使わない］。入力欄は下に固定（カードが出ても入力欄の位置は動かさない） |
| y4nixm（G2-2） | 自動応答のタブ「Q&A」（`uE9gf`） | 平らな表：質問・答えの頭・使われた回数・状態（下書き／公開／止めた）。見出しの右に［Q&A を追加］・［取り込む（PDF・Web）］。上に「AI の使い方」の帯：今の段（使っていない／返信案だけ／Q&A で自動で答える）と［変える］ |
| LPkKH（G2-3） | 自動応答 Q&A の「AI が答えた記録」 | 表：日時・お客さま・質問・したこと（答えた／人へ回した／お客さまが「人と話したい」）・元の Q&A。**行を押すと引き出し：質問・送った答えの全文・元の Q&A・そのあとの会話へのリンク**。行末「…」で［Q&A に追加］［この答えを止める］ |

### 2-2. AI の 4 つの状態（店ごと・l1i3v の「AI の 4 状態」）

| 状態 | 受信箱 | 自動応答 Q&A タブ |
|---|---|---|
| 使っていない（初期） | 要約・返信案の場所に何も出さない（空の枠も出さない）。会話の右上の「…」に［AI の返信案を使う］（管理者以上） | 帯「AI を使っていません」と説明（「？」）・［使ってみる］ |
| 返信案だけ | 要約・返信案が出る | Q&A を作れる（返信案の元になる）。自動では答えない |
| Q&A で自動で答える | 同上＋会話に「自動で答えた」の吹き出しの印・「AI が人へ回した」の札 | 記録が増える |
| 止まっている（提供元の障害・月の上限） | 「AI が使えません（混んでいます）」の小さな帯。入力欄はふつうに使える | 帯「自動で答えるのを止めています。届いた質問は人へ回しています」 |

- 店がオンにする時（使っていない→返信案だけ／→自動で答える）は、共通の窓（U1 の自動で答える版）で確かめる。自動で答えるをオンにする窓には「公開中の Q&A 18 件で答えます」「お金・予約の変更・苦情・個人情報の質問は人へ回します」「自動で送った答えは取り消せません」と［テストの質問で試す］を置く。

### 2-3. 自動で答える範囲（Q-18）

- 答えるのは、公開中の Q&A の答えの**文そのまま**（AI は「どの Q&A に当たるか」を選ぶだけ。文を作り変えない）。
- 人へ回す（答えない）：自信が 0.8 未満／お金（返金・料金の交渉・支払いの失敗）／予約の変更・取り消し／苦情・怒り／個人情報（住所・電話・カード・健康）を含む／画像・スタンプだけ／同じ人に 30 分で 3 回答えた後。
- 人へ回した会話は未対応に戻し、担当（G3 の割り当て）に知らせる。お客さまには「担当者からご返信します（営業時間：○〜○）」を 1 回だけ返す（店が直せる・オフにできる）。
- 夜の静かな時間でも自動の答えは返す（お客さまが今した質問への返事＝Q-11 の例外）。
- 1 対 1 の担当が会話を開いて入力中（同時返信の止め 1 分＝Q-38）のときは自動で答えない。
- 自動の答えには `X-Line-Harness-Source: manual` を付けない（自動送信）。担当が返信案を使って送る物は manual を付ける。

### 2-4. AI に渡す物（個人情報）

- 渡す：その会話の直近 20 通（最大 4,000 字）・公開中の Q&A・その店の過去の返事（似た物 3 件まで）。
- 渡さない・伏せる：電話番号・メール・住所・カード番号らしい並びは送る前に「〔電話〕」等に置き換える。名前は「お客さま」。友だちの情報欄・タグ・購入履歴は渡さない（最初の版）。
- 提供元：今の `services/openai-text.ts`（OpenAI・既定 gpt-5-mini）。提供元に学習させない設定の口を使う。⚖ 個人情報を外へ渡すことの説明（プライバシーポリシー）は仮・専門家に確かめる。
- 要約は保存しない（開くたびに作る。同じ会話で新しい受信が無ければ 1 時間は控えを使う＝費用の節約）。返信案も保存しない。**自動の答えの記録は残す**（下の表）。

### 2-5. 決めること・既定値

| 項目 | 既定値 | 決定 |
|---|---|---|
| AI の初期 | 使っていない | B-308 追記 2 ① |
| 自動で答える | 店ごとにオン・初期オフ | B-308 追記 2 ①・Q-18 |
| 自信の線 | 0.8 | 決定：おすすめ |
| 人へ回すときの一言 | 「担当者からご返信します（営業時間：○〜○）」。営業時間は予約の受付時間から（Q-71） | 決定：おすすめ |
| 同じ人への自動の答え | 30 分で 3 回まで | 決定：おすすめ |
| 取り込み（PDF・Web） | 案は下書きで入る。人が公開。1 回 20 件・PDF 10MB・Web は 1 ページ | 決定：おすすめ |
| 記録の保存期間 | 1 年（⚖ 仮・専門家に確かめる。Q-04 と同じ扱い） | 仮・専門家に確かめる |
| 月の上限 | 店ごとに要約・返信案 3,000 回／自動の答え 3,000 回。8 割で知らせ、超えたら「止まっている」 | 決定：おすすめ |
| 費用 | 料金の扱いは別に決める（今は運営の負担・上限で守る） | 決定：おすすめ（値段は B-337 の対象外・オーナーの判断） |

### 2-6. 権限

| 役割 | 要約・返信案 | Q&A の作成・公開 | AI の段を変える（自動で答えるのオン） | 記録 |
|---|---|---|---|---|
| オーナー | 使える | できる | できる（窓で確かめ・本人確認） | 見る・書き出し |
| 管理者 | 使える | できる | 返信案だけ／止める はできる。**自動で答えるのオンはオーナーだけ** | 見る |
| スタッフ | 見える会話で使える | 下書きまで（公開は管理者以上） | 出さない | 見える会話の分だけ |
| 閲覧のみ | 要約は見える。返信案のカード・［入れる］は隠す | 表を見るだけ。［追加］［取り込む］［変える］を隠す。帯「閲覧のみで見ています」 | 隠す | 見るだけ |
| 統括 | 店の画面で（統括に Q&A のひな形は次の段） | — | — | — |
| 代理ログイン | 要約は見える（伏せた形）。返信案は出さない | 見るだけ | 止めることだけできる（緊急停止＝Q-01）。オンにはできない | 見るだけ |

### 2-7. 言葉

- 「要約」「返信案」「元にした Q&A」「自動で答える」「人へ回した」「AI が使えません」。使わない：「ボット」「生成」「プロンプト」「信頼度」（「？」の中では「当たっている見込み」）。
- 要約と会話の食い違い（l1i3v）：要約は「10:12 時点」を必ず付け、その後に受信があれば「新しいメッセージがあります［作り直す］」。

### 2-8. MCP が作った一斉配信の承認（2026-11-30 設計案・実装未承認）

G2 の会話 AI 見送りは維持し、MCP が作る一斉配信の下書きだけを別に扱う。AI は承認や直接送信を行えない。対象店舗で操作権限のあるオーナー・管理者（`owner` / `admin`・`access_level='full'`）が、既存の重要操作の本人確認（step-up）をして承認する。依頼から24時間固定とし、未承認のまま予約時刻を過ぎた依頼は承認できない状態にして送らず再依頼する。宛先は承認時に固定し、送信時は同意取消などによる減少だけを許す。AI 接続の停止・期限切れ後は未送信分を止める。

次の2つは認めない。

- **結果が分からないものを自動で送り直すこと**（送信結果が不明な宛先は自動再送しない）
- **予約時刻を過ぎた依頼を自動で送ること**（未承認のまま予約時刻を過ぎた依頼は自動で送らず停止する）

運用上の4点は既存の権限・通知・保存期限・配備ゲートと照合して次の案で確定する。

1. **結果が分からないものの判断者**：承認できる人と同じ、対象店舗の有効なオーナー・管理者（`owner` / `admin`・`access_level='full'`）に限る。送信台帳の証拠を見て人が照合・判断する（根拠：`packages/db/src/broadcast-send-claims.ts`・`apps/worker/src/services/mcp-broadcast-request.ts`・`apps/worker/src/routes/broadcasts-lifecycle.ts`・`docs/v8-requirements/behavior/06-broadcast.md`）。
2. **予約時刻を過ぎて止めたときの知らせ方と承認者限定配信**：定期処理の条件付き更新で停止（`expired`）を確定した際に管理画面通知へ1回だけ記録することを正本とし、Push は本人の設定・有効購読があるときのみ補助送信する。現行の `notifications` は店舗共有・`staff_notification_reads` は既読分離のみで、`notifyBroadcastApproval` が既存の `broadcast.approval.*`（MCP と通常配信の両方）を店舗共有で書き込んでいるため、**既存の承認通知は今すでにある露出**である。承認通知は宛先区分（`audience_scope`：`account_all`／`mcp_broadcast_approvers`〔MCP 用〕／`broadcast_approvers`〔通常配信用〕／`quarantined_unknown_approval`〔出どころ不明の隔離〕、または専用テーブル分離）を持たせて保存する。検証・本番の Worker 配備は `wrangler deploy` による100%一括切替（gradual rollout なし）のため、①新 Worker は承認系通知を共有の形では書かず、新規承認通知の環境フラグオフのまま読み口防御入りで配備（切替間の既存露出も止める場合は通知行を消さず、退避コピーと `line_account_id = NULL` 化を同一 D1 `batch` で確定して古い Worker の全読み口から隠す。切替数秒間の旧 Worker 書き込みは既存露出と同等だが、それすら止める場合は承認操作と定期処理を一時停止する保守時間の案を採る）→ ②新 Worker 100% 配備を確認後、冪等なバックフィルで `metadata.broadcastId` を `broadcast_execution_contexts`・`mcp_call_logs` と突き合わせ、MCP 由来（`created_via = 'mcp'` 等）は `mcp_broadcast_approvers`、通常配信と明示確認できた行（`broadcast_execution_contexts` が存在し `created_via = 'manual'` かつ `mcp_call_logs` なし）は `broadcast_approvers`、実行記録が無い既存行（現行の通常配信作成 `createBroadcast` は元々 `broadcast_execution_contexts` を作らない）や判別不能行はすべてどちらの宛先にも出さず隔離（人が確認）へ仕分け、切替前から動いていた古い処理が終わりきるまで（Worker 1回の処理上限＋承認系 cron `*/5 * * * *` 間隔基準）待ってから共有側残存 0 件を最終照合するとともに、新 Worker の定期処理（`apps/worker/src/cron/scheduled.ts`）で次の数回の cron のあいだ承認系の共有行を見張って同じ仕分けで回収する（復元時は通知 ID・既読 ID・既読日時・件数を全件照合）→ ③最終照合で残存 0 を確認してからフラグを有効化する。一覧・件数・既読・Web Push のすべてで取得・送信時点の現在権限を区分ごと（MCP は対象店舗で有効な `owner` / `admin`・`access_level='full'`、通常配信は `owner` / `admin` または個別権限キー `broadcast.approve` を持つ有効な `staff`、隔離・未設定は全非表示）にサーバーで再確認し、権限変更後は即座に非表示とし、ほかの担当者の一覧・件数・既読・Web Push には一切出さない。承認できる人が0人のときは **(a) に決定（2026-11-30 理人さん決定）**：送信を止め、承認者限定（`mcp_broadcast_approvers`）で1回記録して店舗に有効な承認者が戻ったあとに見られるようにし、一般のスタッフには出さない。承認期限の2時間前・期限切れの通知も同じ仕組みで重複なく行う（**設計のみ・送信機能の実装・有効化・DB（migration）の適用は未承認**。根拠：`packages/shared/src/staff-permissions.ts`・`packages/db/schema.sql`・`packages/db/src/notifications.ts`・`apps/worker/src/routes/notification-center.ts`・`apps/worker/src/routes/notifications.ts`・`apps/worker/src/routes/broadcast-approvals.ts`・`apps/worker/src/features/broadcasts/broadcast-approval.ts`・`apps/worker/src/features/broadcasts/broadcast.ts`・`apps/worker/src/cron/scheduled.ts`・`apps/worker/src/services/operator-push.ts`・`apps/worker/src/services/mcp-broadcast-request.ts`・`apps/worker/src/services/mcp-broadcast-drafts.ts`・`apps/worker/src/features/broadcasts/broadcast-simulation.ts`・`apps/worker/src/routes/broadcasts-preflight.ts`・`packages/db/src/broadcasts/index.ts`・`packages/db/migrations/725_broadcast_execution_contexts.sql`・`apps/worker/wrangler.staging.toml`・`apps/worker/wrangler.toml`・`.github/workflows/deploy-cloudflare-staging.yml`・`.github/workflows/deploy-cloudflare-production.yml`・`.github/workflows/deploy-cloudflare-worker.yml`・`scripts/deploy/production/publish.ts`・`docs/DEPLOY-GATE.md`）。
3. **監査と宛先固定の記録の保存期間と削除時期**：監査記録は **1年（365日）残す案を今は仮の案**とし、通常の自動削除対象外（`retain`）として保持する（自動削除は専門家・運営の確認後に別途実装）。宛先固定の記録は `purge` 区分とし、通常運用中は既定365日を上限目安（未完了・結果不明ありは照合完了まで保護）、顧客個人削除／ブロック後期限切れ時（`personal-data-retention.ts`、既定365日）、統括退会・体験終了後90日（`DATA_RETENTION_DAYS = 90`）、未送信のまま期限切れ・取消・却下された分は猶予90日後に定期処理で削除する（根拠：`packages/db/src/data-retention-tables.json`・`packages/shared/src/data-retention.json`・`packages/db/src/tenant-data-retention.ts`・`apps/worker/src/services/personal-data-retention.ts`・`apps/worker/src/services/customer-data-relations.json`・`docs/security/step-up-and-retention.md`）。
4. **環境フラグの運用手順**：実装は既定オフ（`DEPLOY_ENV` と `'true'` 一致のみ許可のフェイルクローズ）とし、検証は登録済みのテスト送信先（`test_recipients`）だけに限定する。フラグ変更は運営管理者が `apps/worker/wrangler.staging.toml` / `wrangler.toml` を PR で変更し、`scripts/security/deployment-safety.ts` と共通 GitHub Actions（検証は `codex/development` の `dry-run` → `apply`、本番は `main` で `skmtmst` 明示承認＋承認記録 URL）を経て配備・記録する（根拠：`apps/worker/src/lib/environment-features.ts`・`apps/worker/wrangler.staging.toml`・`apps/worker/wrangler.toml`・`scripts/security/deployment-safety.ts`・`docs/DEPLOY-GATE.md`）。

細かな権限・通知・保存・配備手順・試験と根拠の詳細は [G9 §2-3-A](G9-mcp-connect.md) を正とする。**これは設計案の整理であり、実装・migration・検証送信・本番有効化は未承認。**

#### 移行前の読み取り調査と隔離通知の戻し手順（2026-12-01 理人さん指示・実装・移行前ゲート）

承認者が0人のときの方針 (a) と、出どころ不明の既存承認通知を隔離する方針は 2026-12-01 に理人さんの了承を得た。実装・移行の前に、**読み取りだけの調査**で隔離件数・影響利用者数・照合復元手順を確定する。

- **検証と本番の切り分け・工程の分離（2026-12-01 理人さん決定）**：
  - **検証 DB（`nen-line-stg`）の件数を、本番への影響の件数として扱わない。**
  - **本番で移行する前には、本番 DB（`nen-line`）で、別に読み取りだけで件数と影響の範囲を確かめる**（読み取り専用トークン・手動起動 `workflow_dispatch`・任意入力なしの固定 SQL・オーナー／共同開発者 `skmtmst` の事前承認取得・保護された `environment: production` 実行）。
  - 件数を数える読み取り専用の workflow は **別の PR で作る**。**「作ること（workflow PR の作成・レビュー・統合）」と「動かすこと（手動起動による実測・記録）」は別工程**とする。
- **読み取り専用 SQL（件数のみ・個人情報なし）**：`notifications`・`broadcasts`・`broadcast_execution_contexts`・`mcp_call_logs`・`staff_notification_reads`・`staff_members`・`line_accounts`・`staff_account_scopes`・`tenants` を対象に、①区分別件数（`mcp_broadcast_approvers`・`broadcast_approvers`・`quarantined_unknown_approval` の理由別内訳と関連既読件数）、②隔離行を現在見られる担当者数（店舗ごと・役割ごと `owner`/`admin`/`staff`・`access_level`・`broadcast.approve` 有無別）を数える。SQL 全文と検証・本番それぞれの流し方は [G9 §2-3-B](G9-mcp-connect.md) に置く。
- **照らし合わせて戻す手順**：隔離された行を人が `broadcasts`・`broadcast_approval_events`・`mcp_call_logs`・`broadcast_execution_contexts` と照合し、`mcp_broadcast_approvers` または `broadcast_approvers` へ戻すか隔離維持かを判定する。更新前の控えと D1 Time Travel ブックマークを取ったうえで、`id`・`line_account_id`・`audience_scope = 'quarantined_unknown_approval'` を条件にした `UPDATE` で戻し（行は削除せず `ON DELETE CASCADE` を発火させない、`account_all` へは戻さない）、戻し後に区分別件数・共有側 0 件・`staff_notification_reads` の全件一致（`(notification_id, staff_id, read_at)` と件数）を確認する（詳細手順は [G9 §2-3-B](G9-mcp-connect.md)）。
- **事前調査結果（現時点：検証・本番ともに「未調査」）**：

| 項目 | 検証 DB（`nen-line-stg`） | 本番 DB（`nen-line`・移行前に別調査） |
|---|---|---|
| 調査状態／日時（JST）／実行 run URL | 未調査 | 未調査 |
| `mcp_broadcast_approvers` 該当件数 | 未調査 | 未調査 |
| `broadcast_approvers` 該当件数 | 未調査 | 未調査 |
| `quarantined_unknown_approval`（隔離）件数／関連既読件数 | 未調査 | 未調査 |
| 隔離行を現在見られる担当者数（店別・役割別・`broadcast.approve` 有無別の内訳は G9 表 2・表 3） | 未調査 | 未調査 |

## 3. データと API の形（案・Codex）

- 表（マイグレーション）：
  - `qa_entries`：`id`・`account_id`・`questions_json`（言い方の配列）・`answer_messages_json`（テキスト・画像など。自動応答のメッセージと同じ形）・`tags_json`・`status`（draft/published/stopped）・`source`（manual/import_pdf/import_web/from_log）・`version`・`use_count`・`created_by`・`updated_at`。
  - `ai_settings`（店ごと）：`account_id`・`mode`（off/draft_only/auto_qa/suspended）・`confidence_threshold`・`handoff_message`・`handoff_message_enabled`・`monthly_limit_*`・`updated_by`・`version`。
  - `ai_answer_logs`：`id`・`account_id`・`chat_id`・`friend_id`・`question_text`（伏せた形）・`action`（answered/handed_off/customer_asked_human）・`handoff_reason`（low_confidence/money/booking_change/complaint/pii/media/rate/typing/suspended）・`qa_entry_id`・`qa_version`・`answer_snapshot_json`（送った答えの全文）・`line_message_id`・`created_at`。
  - 自動応答（`auto_replies`）に種類「Q&A で答える」を足すのでなく、受信の処理の中で キーワードの自動応答 → Q&A の順に見る（キーワードが当たれば Q&A は動かない）。
- 口：
  - `POST /api/chats/:id/ai/summary` → `{ lines[3], generatedAt, basedOnMessageId }`。
  - `POST /api/chats/:id/ai/draft` → `{ text, sources: [{type:'qa'|'past_reply', id, title}], generatedAt }`。
  - `GET/POST/PUT/DELETE /api/qa-entries`（`expectedVersion`）・`POST /api/qa-entries/:id/publish`・`/stop`。
  - `POST /api/qa-entries/import`（PDF は R2 に上げてから・Web は URL）→ 裏の仕事、できたら知らせ（共通 §15）。
  - `PUT /api/ai-settings`（mode を auto_qa にするのはオーナー＋本人確認）。
  - `POST /api/ai-settings/test`（テストの質問 → 当たる Q&A・人へ回す理由。送らない）。
  - `GET /api/ai-answer-logs?action&from&to&cursor`・`GET /api/ai-answer-logs/:id`。
- 受信（Webhook）の流れ：受信 → 保存 → キーワード自動応答 → `ai_settings.mode=auto_qa` なら判定 → 答える or 人へ回す → 記録。判定は Webhook の応答を待たせない（裏の仕事・30 秒以内に返す）。

## 4. 操作と挙動（受け入れ）

| ID | 前提 | 操作手順 | こうなれば良い | だめ | 確かめ方 |
|---|---|---|---|---|---|
| AI-01 | AI 使っていない店 | 1 受信箱で会話を開く | 要約・返信案の場所は出ない（空の枠も無い）。「…」に［AI の返信案を使う］（管理者以上） | 空の枠・押せないボタンが出る | 画面の試験（ai-off-inbox） |
| AI-02 | オーナー | 1 Q&A タブの帯［変える］2「返信案だけ」3 窓で確かめ | 段が「返信案だけ」。受信箱に要約・返信案が出る | 窓なしで切り替わる | 画面の試験／Worker（ai-settings） |
| AI-03 | 返信案だけ・Q&A「営業時間」公開 | 1 お客さま「何時まで開いてますか」2 担当が会話を開く | 要約 3 行（時点つき）。返信案に答えの案と札「Q&A：営業時間」。送られていない | 案が自動で送られる／元の札が無い | Worker（ai/draft の sources）／画面の試験 |
| AI-04 | AI-03 | 1［入力欄に入れる］2 直して［送る］ | 入力欄に入り、直した文が送られる。`X-Line-Harness-Source: manual` が付く。記録に「返信案を使った」 | 入れただけで送られる／manual が無い | Worker（ヘッダ）／画面の試験 |
| AI-05 | AI-03 | 1［使わない］ | カードが畳まれ、その会話では新しい受信まで出ない | 消しても何度も出る | 画面の試験 |
| AI-06 | 要約を作った後に新しい受信 | 1 会話を見る | 「新しいメッセージがあります［作り直す］」 | 古い要約を今の要約として出す | 画面の試験 |
| AI-07 | オーナー・Q&A 公開 18 件 | 1［変える］→「Q&A で自動で答える」2 窓で［テストの質問で試す］3 本人確認 4 オンにする | 窓に「公開中の Q&A 18 件」「人へ回す物」「取り消せません」。テストは送られない。本人確認の後にオン | 窓なし・本人確認なしでオン（y4nixm の指摘） | 画面の試験／Worker（step-up） |
| AI-08 | 管理者 | 1 自動で答えるをオンにしようとする | 選べる段に出ない（「オーナーだけが変えられます」）。API は 403 | 管理者がオンにできる | Worker（403）／画面の試験 |
| AI-09 | 自動で答える・Q&A「駐車場」 | 1 お客さま「駐車場ありますか」 | Q&A の答えの文そのまま返る（30 秒以内）。記録「答えた・元の Q&A」。受信箱に「自動で答えた」の印・未対応にしない | AI が文を作り変える／manual が付く | Worker（ai-auto-qa）／検証環境で手で（試しチャネル） |
| AI-10 | 自動で答える | 1 お客さま「昨日の支払いを返金してほしい」 | 答えず人へ回す（理由：お金）。未対応に戻り担当へ知らせ。お客さまへ「担当者からご返信します」1 回 | お金の質問に自動で答える | Worker（handoff money） |
| AI-11 | 自動で答える | 1「明日の予約を 15 時に変えたい」 | 人へ回す（予約の変更） | 自動で答える | Worker |
| AI-12 | 自動で答える | 1 怒りの文・苦情 | 人へ回す（苦情） | 自動で答える | Worker（分類の試験・見本 20 文） |
| AI-13 | 自動で答える | 1 電話番号を含む質問 | 人へ回す（個人情報）。AI に渡す文は番号が「〔電話〕」 | 番号のまま提供元へ送る | Worker（マスクの試験） |
| AI-14 | 自動で答える・当たる Q&A が無い | 1 お客さま「犬は入れますか」 | 人へ回す（当たる答えが無い）。記録から［Q&A に追加］で下書きが作れる | 当て推量で答える | Worker／画面の試験 |
| AI-15 | 担当が会話に入力中 | 1 お客さまが質問 | 自動で答えない（担当が書いている） | 担当と AI が両方返す | Worker（typing lock） |
| AI-16 | 同じ人に 30 分で 3 回答えた | 1 4 回目の質問 | 人へ回す（理由：回数） | 何度も自動で返す | Worker |
| AI-17 | キーワード自動応答「営業時間」もある | 1「営業時間」と送る | キーワードの自動応答だけ返る（Q&A は動かない） | 2 通返る | Worker（順序） |
| AI-18 | 記録 | 1 行を押す | 引き出しに質問・送った答えの全文・元の Q&A（その時の版）・会話へ | 答えの文が見られない（LPkKH） | 画面の試験 |
| AI-19 | Q&A を直した後 | 1 古い記録を開く | 送った時の答え（控え）を出す。今の Q&A と違えば「今の答えと違います」 | 今の答えで上書きして見せる | Worker（answer_snapshot） |
| AI-20 | 閲覧のみ | 1 受信箱・Q&A タブ・記録を開く | 要約は見える。返信案・［追加］［取り込む］［変える］は隠す。帯 | 押せない形で並ぶ | 画面の試験（viewer-hides-actions） |
| AI-21 | スタッフ | 1 Q&A を作り［公開］ | 下書き保存はできる。公開ボタンは出ず「公開は管理者にお願いしてください」 | 公開できる | Worker（403）／画面の試験 |
| AI-22 | 代理ログイン | 1 会話を開く 2 自動で答えるを止める | 1 要約は伏せた形で見える・返信案は出ない 2 止められる（記録に代理・理由） | 代理でオンにできる／個人情報が見える | Worker（impersonation） |
| AI-23 | Q&A 0 件 | 1 Q&A タブ | 「まだ Q&A がありません」［Q&A を追加］［取り込む］。自動で答えるの段は「Q&A を 1 件以上公開すると選べます」 | 0 件でオンにできる | 画面の試験 |
| AI-24 | Q&A 500 件 | 1 一覧 2 検索 | 20 件ずつ・全部から検索 | 今のページだけ | 画面の試験 |
| AI-25 | PDF 取り込み | 1 PDF を選ぶ 2 途中で窓を閉じる | 裏で続き、できたら知らせ。案は下書きで入る（公開されない） | 閉じると消える／公開で入る | Worker（import job）／画面の試験 |
| AI-26 | 取り込み | 1 同じ PDF をもう一度 | 「同じ内容の Q&A があります（12 件）」と重なりを除く案 | 二重に入る | Worker |
| AI-27 | 同じ Q&A を 2 人が編集 | 1 A が保存 2 B が古い画面で保存 | B に 409 と差 | A の変更が消える | Worker（expectedVersion） |
| AI-28 | ［作り直す］を連打 | 1 5 回押す | 前の依頼が終わるまで押せない。回数を数える | 5 回呼んで上限を食う | 画面の試験 |
| AI-29 | 提供元が 429・時間切れ | 1 返信案を開く | 「AI が混んでいます。少し待ってから［作り直す］」。入力欄は使える | 画面が固まる・英語の失敗 | Worker（OpenAITextError rate_limit/timeout）／画面の試験 |
| AI-30 | 提供元の鍵が無効（auth） | 1 自動で答える中に質問 | 答えず人へ回す（理由：止まっている）。店に「AI が使えません」・運営へ知らせ（Q-34） | 黙って答えない（人にも回らない） | Worker（auth→suspended） |
| AI-31 | 月の上限の 8 割 | 1 使い続ける | オーナーに知らせ。超えたら「止まっている」と人へ回す | 上限を超えて使い続ける | Worker |
| AI-32 | 自動で答えた直後・LINE の送信が失敗 | 1 判定→送る | 記録「答えようとしたが送れなかった」・人へ回す | 答えたことになる | Worker |
| AI-33 | お客さまが「人と話したい」 | 1 自動の答えのあとにボタン／文 | 人へ回す（理由：お客さまが希望）。以後 24 時間その人には自動で答えない | 自動で答え続ける | Worker |

## 5. 連携とエラーが出そうな所

| 相手 | 起きうること | 画面の出し方 | 復旧 |
|---|---|---|---|
| OpenAI（`openai-text.ts`） | auth・rate_limit・invalid・server・timeout・empty | 返信案：「AI が混んでいます」等。自動：人へ回す | 鍵の問題は運営（運用状態の要対応・Q-34）。混雑は 1 分後に戻す |
| OpenAI | 応答が遅い（Webhook の時間内に終わらない） | — | 受信は先に保存・判定は裏の仕事 |
| LINE（reply/push） | 自動の答えが送れない | 記録「送れなかった」 | 人へ回す（AI-32） |
| R2（PDF） | 上げの失敗・大きすぎ | 「10MB までです」 | やり直し |
| Web 取り込み | ページが読めない・ログインが要る | 「このページは読めませんでした」 | URL を直す |

## 6. 決まっていない所（B-337 おすすめ）

1. 人へ回すときの一言はオン（初期）・店が止められる。→ 決定：おすすめ。
2. 自動の答えにお客さまへの「AI が答えています」の印：答えの最後に小さく「（自動でお答えしています）」を付ける（初期オン・店が外せる）。→ 決定：おすすめ。⚖ 表示の要否は仮・専門家に確かめる。
3. 統括の Q&A のひな形（本部で作って配る）：次の段（Q-33 の配り直しの決まりに乗せる）。→ 決定：おすすめ。
4. 要約・返信案に友だちの情報欄・購入履歴を使う：次の段（個人情報の範囲を広げる判断が要る）。→ 決定：おすすめ。

## 7. 実装の順番と分担

1. 先に：要件 02 §14 の書き換えをコミットに含める（済み・司令塔がまとめる）。
2. 最小：要約・返信案（返信案だけ）＋Q&A の CRUD。API＝Codex（`ai/summary`・`ai/draft`・`qa-entries`・`ai-settings`・マスク）。画面＝Claude（`v8/inbox-chat` の要約・返信案カード、`v8/auto-replies` の Q&A タブ）。
3. 次：自動で答える（受信の流れ・人へ回す・記録・窓・テスト）＋記録の画面（LPkKH）。
4. あと：取り込み（PDF・Web）・統括のひな形。
- Pen：y4nixm に共通の窓と閲覧のみの版、l1i3v に時点と［使わない］・4 状態、LPkKH に行を押した引き出しを描いてから実装。
