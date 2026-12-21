> 文書：友だち追加URLの一覧（V8）の動き｜区分：今の説明｜最終確認：2026-12-12（日本時間）

# 友だち追加URLの一覧（V8）の動き

入口：`app/inflow-links/page.tsx`（`?tab` なし／`?tab=links` は `src/v8/inflow-links/list.tsx`。全経路をV8に固定）。
絵：一覧 `xbHxg`・1152 `y1ztx`・閲覧のみ `EMUl9`・QR コードの小窓 `GtI4Y`。

## 受け付ける URL と指定
- `/inflow-links`・`/inflow-links?tab=links`：この一覧。
- `?tab=script`・`?tab=ads`・`?tab=connections`（`&view=history`）：この一覧は出ない。★V8 ではタブを出さない（絵 XjOte・qSTVR にタブが無い。戻るは見出しの「友だち追加URLへ」）。`script` は `site-script.tsx`、`ads` は `ads.tsx`、`connections` は今の [現役の入口・本体](README.md)。
- 一覧そのものは URL の指定を読まない（今の一覧と同じ）。

## 呼ぶ口（今の一覧と同じ）
- 行：`GET /api/entry-routes?account_id=`・`api.entryRouteGenres.list()`・`GET /api/analytics/ref-summary?lineAccountId=`・`api.trackedLinks.list()`
- 補助（行を待たせない）：`api.pools.list`（multi_store_hierarchy が有効のときだけ）・`api.pools.listAccounts`・`api.scenarios.list`・`api.messageTemplates.list`・`api.tags.list`（切られている機能は呼ばない）
- 数の帯の4枚目：`api.adPlatforms.list(accountId)`（有効なものの数と名前）
- 役割：`本人情報の共通読取（useStaffRole / loadStaffIdentity）`（`useStaffRole`）。owner／admin 以外は閲覧のみ。ただし「流入」（`/inflow-links`）を任された staff は、経路の作る・編集・止める／再開ができる（口の `requireEntryRouteManagement` と同じ。監査 WEB034）。フォルダの追加・名前の変更・完全削除は owner／admin だけ
- 受付の停止・再開（行の「…」）・まとめて操作：`api.entryRoutes.update(id, { isActive })`／`{ genre }`
- 作る・直す・未登録 ref の登録：`edit-route-dialog.tsx`（今の `_components/edit-route-modal.tsx` の写し。口・送る形は同じ）
- フォルダの追加・名前の変更：`api.entryRouteGenres.create(name)`／`update(id, name)`
- QR：`/api/qr?size=320x320&data=<URL>`（PNG）・`api.entryRoutes.qrPdf(id)`（印刷用 PDF）
- 保存先（localStorage）は使わない

## 行の作り方（今の一覧と同じ判断。`rows.ts`）
- entry_routes → tracked_links（有効・集計に出るものだけ）→ 集計だけにある ref（未登録）の順に1行へ
- 停止中の entry_route と有効な tracked_link が同じ ref にあれば tracked_link を出す
- アカウントを選んでいるときは、友だち追加がある／Pool 未設定の登録済み／そのアカウントに配るプールの行だけ
- 数の帯・フォルダの件数は、フォルダ・検索・絞り込みの前で数える
- 登録済みで有効・計測記録のない経路は「受付中」と表示し、「計測済」と区別する。集計取得に失敗した場合も受付状態は表示するが、記録なしとは断定しない。

## 今の一覧と違うところ（見せ方だけ）
- タブを出さない。ほかのページへは見出しの「広告とのつなぎ」「サイトスクリプト」から「広告とのつなぎ」を開き、数の帯「広告とつないだ」の文字リンク「広告連携を開く」から広告連携へ行く
- 数の帯「動きが未設定」の「未設定を見る」から、その経路だけに絞れる。集計を取得できていない時と0件の時は絞る操作を出さない（L4・差し戻しJ）
- 「まとめて操作」は表の下の一括バー（止める・再開する・フォルダへ移す）から開く。窓は押した操作を選んだ状態で開く
- 行の右は「コピー」「…」「編集」（未登録 ref は「登録する」、クリック計測だけの行は「—」）。QR は「…」の「QRコードを見る」から
- 最新追加は「9/30 14:12」の形（今の一覧は日付だけ）
- 閲覧のみの人には、作る・フォルダを追加・チェック・編集・登録する・「…」の変える操作を置かずに隠す（2026-10-06 オーナー決定）。「…」は QRコードを見る・URLをコピーだけ残す。作るボタンの場所だけ空けてフォルダの列の並びを保つ
- フォルダの名前の変更は、選んだフォルダの行の「…」から
- QR の小窓は、題「〇〇 の QR コード」→ QR → URL とコピー → 注 → 「印刷用 PDF」「PNG を保存」（停止中も QR・コピー・ダウンロードを残し「停止中」と出す）

# 友だち追加URLの詳細（V8・detail.tsx・板 Q5le3）

入口：`app/inflow-links/detail/page.tsx`（`src/v8/inflow-links/detail.tsx` に固定）。

## 受け付ける URL
- `/inflow-links/detail?id=<経路ID>`。`id` が無ければ `?ref=<refCode>` を一覧から引いて決める。どちらも無ければ「見る流入経路が指定されていません」。404 は「見つかりません」、それ以外の失敗は「読み込めませんでした」＋もう一度。

## 呼ぶ口（今と同じ）
- `api.entryRoutes.list()`・`api.pools.list`（multi_store_hierarchy が有効のときだけ）・`本人情報の共通読取（useStaffRole / loadStaffIdentity）`（完全削除は owner／admin だけ）
- 経路のアカウントで `api.tags.list`・`api.scenarios.list`・`api.templates.list`（別アカウントの同名タグを混ぜない）
- `api.entryRoutes.get(id)`・`api.entryRoutes.funnel(id)`・`GET /api/analytics/ref/:refCode`（来た友だち）
- 注文の明細：`ref-orders.tsx`（[現役の入口・本体](README.md) の写し）→ `GET /api/analytics/ref/:refCode/orders`
- 止める：`api.entryRoutes.update(id, { isActive: false })`／別リンクへ送る：`{ redirectUrl }`（転送先は必ず選ばせる）／削除：`DELETE /api/entry-routes/:id`（名前の入力が一致したときだけ）／再開：`{ isActive: true }`
- 編集：`edit-route-dialog.tsx`、QR：`qr-dialog.tsx`（一覧と同じ窓）

## 今と違うところ（見せ方だけ）
- 受付を止める・別リンクへ送る・削除するは「その後」の段の右上の「…」（今は段の題の右）。帯の「止める」も同じ窓を開く
- 月別内訳は「その後」の段の中に畳んで置く（絵に無い）
- 友だちが1ページに収まるときも「〇人中 1〜〇人」の行を出す（送りの部品は2ページ以上のときだけ）
- 閲覧のみ（owner・admin 以外で「流入」を任されていない人）には、リンクを編集・止める・することを変える・「…」を出さず、閲覧のみの帯を出す。任された staff の「…」には削除を出さない
- QR コードを保存は今と同じく PNG（320×320）を直に落とす。QR コードを表示の小窓からは印刷用 PDF も選べる

# サイトスクリプト（V8・site-script.tsx・板 XjOte）

入口：`app/inflow-links/page.tsx` の `?tab=script`（V8専用で）。写し元：[現役の入口・本体](README.md)（import はしない）。

## 呼ぶ口（今と同じ）
- `api.siteTracking.pages`・`api.siteTracking.summary`・`api.measurementSites.list`（アカウントで絞る）、鍵は `api.siteTracking.trackingKey`（取れないときはコードを出さない）
- サイトの追加・直し：`api.measurementSites.create`／`update`、止める（理由必須）：`stop`、再開：`resume`
- 役割：`本人情報の共通読取（useStaffRole / loadStaffIdentity）`（owner／admin だけ変えられる）

## 今と違うところ（見せ方だけ）
- 成果を数えるサイトの表は板いっぱい。列は サイト・ドメイン・状態・最後に届いた（10/1 21:14）・「…」
- 行の「…」を押すと、表の下の操作の行がそのサイトの「編集・止める・再開する」になる（選んでいないとき・当てはまらない操作は押せない形）
- 「貼りかたが分からないときは」は窓で開く（今は右の列のいちばん下の段）
- 閲覧のみには、サイトを追加する・「…」・操作の行を出さない

# 広告連携（V8・ads.tsx・板 qSTVR・広告費を手で入れる ZxKL5）

入口：`app/inflow-links/page.tsx` の `?tab=ads`（V8専用で）。写し元：[現役の入口・本体](README.md) の `AdMetricsV8`（import はしない）。

## 呼ぶ口
- `api.adPlatforms.list(accountId)`・`api.adCosts.list({ accountId })`・`api.entryRoutes.list(accountId)`・`本人情報の共通読取（useStaffRole / loadStaffIdentity）`
- 費用を手で入れる：`api.adCosts.create`（同じ流入元・同じ日は上書き）／取り消す（理由必須）：`api.adCosts.cancel`
- 広告の状態を再読み込み：`api.adPlatforms.importCost(id)`
- つなぐ：`ad-connection-dialog.tsx`（[現役の入口・本体](README.md) の写し。`api.adPlatforms.create`／`update`）

## 今と違うところ
- 送信履歴の口（`/api/ad-platforms/logs`）はこの画面に出す所が無いので呼ばない（失敗の判定は媒体の口だけ）
- 成果1件あたりは `/api/ad-costs` の `conversionCost` を出す（今は「—」固定）
- 未接続の媒体に「つなぐ」を出す（既存の接続の窓）
- 手で入れた費用は行の「…」で選び、下の操作の行の「取り消す」から窓を開く（今は行の「…」のメニュー）
- 手で入れた費用の4列目は「記録 9/15」（記録した日）。絵は入れた人の名前だが、口が返さない
- 閲覧のみには、費用を手で入れる・つなぐ・再読み込み・「…」・操作の行を出さない

# 広告とのつなぎ（V8・ad-connections.tsx・板 FDBsG）
入口：`/inflow-links?tab=connections`（page.tsx の V8 の枝）。2026-10-07 src/v8 に一から書いた（今までの V8 は [現役の入口・本体](README.md) の `AdConnectionsV8`）。

## 呼ぶ口
- 数の帯：`GET /api/ad-platforms/logs`（`summary` の 過去30日 送った・待っている・断られた。今と同じ）。やり直して成功の数は口が無いので「—」。
- 対応表（F-21）：`GET /api/ad-platforms/mappings?account_id=`。口は成果地点ごとに Google・Meta の2行を返すので、画面で1行にまとめる。
- 結びつける（F-21）：`PUT /api/ad-platforms/mappings/:pointId`（`account_id`・`provider`・`mode`・`expectedVersion`）。版が合わないと 409（ほかの担当者が先に更新）→ 赤い一言を出して読み直す。

## 動き
- 名前の欄：返している（結びつけないでなく名前がある）ときは名前。結びつけないで、口が自動の名前を出せるとき（owner・admin だけ）は選ぶ欄（結びつけない／自動で返す（名前））。それ以外は「—」。
- 状態：どちらかの媒体へ返していれば「返している」、どちらも返していなければ「返していない」。
- 閲覧のみ（owner・admin 以外）：選ぶ欄を置かない。閲覧のみの帯を出す。
- 足りない口：手で名前を入れる（`mode: manual`）・Google の変換アクション ID・返している対応を外す操作はこの画面に置いていない（口はあるが絵に場所が無い）。

# 広告への送信履歴（V8・ad-history.tsx・板 p0kA3）
入口：`/inflow-links?tab=connections&view=history`。2026-10-07 src/v8 に一から書いた（今までの V8 は `AdHistoryV8`）。

## 呼ぶ口
- 一覧：`GET /api/ad-platforms/logs`（`page`・`limit=20`・`status`・`query`。今と同じ）。媒体：`GET /api/ad-platforms`。
- やり直す（F-22）：`POST /api/ad-platforms/logs/:id/retry`（owner だけ）。送れたら知らせ、また断られたら赤い一言。終わったら読み直す。
- CSV で書き出す：今と同じ列（日時・成果・クリックの種類・状態）を、いま見えている行だけ。

## 今と違うところ
- 状態の言い方は絵どおり（待っている・送れた・断られた・送っていない）。
- 媒体の絞り込みは口に無いので、読めたページの中で絞る。件数は「全体 件中 見えている 件」。
- 流入元・次の予定は口が返さないので「—」（待っているものは「送信待ち」）。断られた理由は札の title と、下の注（そのページで最初の断られた理由）に出す。
- 行を開いて理由を見る段（「理由を閉じる」）はやめた。

- WEB-034（2026-10-09 オーナー決定）：流入経路の編集権限を持つ運用スタッフにも、作成・編集を出す。フォルダ管理の権限は別に判断する。

- 保存時の入力不足（Lark c615fc48・案A）：入力不足だけでは保存ボタンを無効にしない。共通 Button の `missingInput` で、押した後に「保存できません。〜」を表示し、既存の欄チェックで赤枠と最初の不足欄への移動を行う。入力を直すと赤枠と不足の表示を消す。権限・保存中・読み込み失敗・競合の制限と、自動保存の条件は維持する。
