> 用途：統括メディア完全削除の設計（司令塔のQ1〜Q3判断と3点の回答を反映）。要件の正本ではない。確認日：2026-12-19（日本時間）。
> **今回の実装を記載。既定OFFを維持し、本番相当の測定と別系統レビューの採用判断まではONにしない。**

# 統括の非公開メディアの完全削除：対象を限定する方式

## 1. 今回の決定と境界

APIのR1/S1/S2修正版b5752a3d8bをpurge枝へa1c1024e88で取り込み済み（R1初回mergeはcb62bbbfbb）。815はAPIと差分なし。816は未適用のため、この枝の実装時にだけ整理する。後で適用された816を再生成・変更する仕組みは作らない。全表を再生成するSQL/CIを撤去し、下記の限定した参照とfenceへ変更する。

完全削除は、自統括の `private/hq-media/<tenant>/` にある、一度も公開していない原本・旧版だけ。原本は全バナー参照元が削除されてゴミ箱から30日、旧版は90日以上を守る。`hq_media_publications` にactive/withdrawnを問わず記録がある物は保護し、原本のpublic_urlが空でない物も保護する。旧 `banner/`・`hq-media/`、店の `media/`、`hq-media-published/`、hq-templatesの素材は完全削除の対象外。

非公開の中身を読む `/api/hq/media/:id/content` は存在するが、統括の認可が必要で、公開URLではない。今回の判断に従い、一般の店の本文・送信履歴などへの自由な文字列を全検索する方式はやめる。統括の認可で原本のID・鍵を取得して永続化する経路を、下記のコード検査で把握する。これと異なる実経路が見つかったら、その実装へ進まず報告する。

`media_versions.published_at` はアップロード時にも設定される内部の版の確定日時であり、外部への公開の判定には使わない。実際の公開は公開台帳とpublic_urlで判定する。公開取消・再公開・店のAPI・店の掃除は今回の変更対象にしない。

## 2. 確認する表・列の一覧

この一覧は「読んで使う参照」「保護条件」「原本の所有台帳」を区別する。表名だけを許可して全列を読む方式にはしない。JSONは列を限定したうえで、ネストしたID・鍵・認可付き原本URLを照合する。アーカイブや旧版は読み飛ばさない。

| 表・置き場 | 読む列 | 所属と扱い | 現在の主な書き込み元 |
| --- | --- | --- | --- |
| media | id, line_account_id, r2_key, public_url | hq_mediaのtenantで所有を確認。同じ統括の別原本が同じ鍵を持てば保護。自分の原本行は所有台帳 | hq-media-upload.ts、banner-jobs.ts、packages/db/src/media/definitions-writes.ts |
| media_versions | id, media_id, r2_key, created_at, version_no | hq_mediaへjoin。同じ統括の別原本・別の保持対象版による同じ鍵の参照を保護。自分の削除対象だけを除く | 上記2経路、packages/db/src/media/definitions-writes.ts・uploads.ts |
| hq_media | id, tenant_id, media_id, source, archived_at | 所有と全別名を確認。存在しない仮のhq_media_versions表は作らず、版はmedia_versionsを使う | hq-media-upload.ts、hq-media-library.ts、813のバナー登録trigger |
| hq_media_publications | tenant_id, media_id, r2_key, source_key, state | 記録が1件でもあれば対象外。withdrawnも除外しない | hq-media-content.ts・hq-media-lifecycle.ts |
| hq_media_deliveries | hq_media_id, media_id, line_account_id | hq_mediaのtenantで絞る。独立コピーのID/鍵・初版・所属・読み取り専用の印を確認し、原本を直接使う/壊れている/欠けている記録なら保護。正しい独立コピーの受領票は使用中に数えない。店の実体・コピー行は消さない | hq-media-delivery.ts・hq-media-library.ts、813の配布trigger |
| banner_images | id, tenant_id, media_id, generation_id, parent_image_id, deleted_at | 有効な共有原本は保護。別原本の派生がparent_image_idで対象バナーを参照する場合も保護。自分と同じ原本の削除対象群だけは所有記録として扱う | packages/db/src/banner-generation.ts、banner-jobs.ts、hq-media-upload.ts、hq-banners.tsの複製 |
| banner_generations | tenant_id, id, status, reference_image_id, reference_images | 待機・生成中の参照は保護。完了済みscalar FKは同じ確定batchでNULLへ。JSONの参照・壊れたJSONは保護 | packages/db/src/banner-generation.ts、hq-banners.ts、banner-jobs.ts |
| banner_image_deliveries | banner_image_id, line_account_id, media_id | banner_imagesのtenantで絞り、店コピーへの独立した配布受領票か、原本に依存する記録かを確認。正しい独立コピーの受領票は使用中に数えない。店コピーのIDを原本と取り違えない | hq-media-delivery.ts、packages/db/src/banner-generation.ts |
| media_usages | media_id, ref_kind, ref_id | 原本IDで直接照合し、hq_mediaのtenantを確認。種類にかかわらず記録があれば保護 | packages/db/src/media/usage.ts・definitions-reads.ts・replacement.ts、hq-templates/template.ts |
| hq_template_versions | tenant_id, template_id, id, definition_json | 全ての版・フォームを含む全種別を対象にし、参照を持つJSONを読む | hq-templates/distribution.ts、packages/db/src/hq-templates.tsの版保存plan、folders.tsの複製・版復元 |
| hq_template_preflight_resolutions | tenant_id, template_version_id, source_id, target_id, item_kind | media等の参照解決IDを確認。指す版も上の一覧へ含める | hq-templates/distribution.ts、runtime-r2.ts、packages/db/src/hq-templates.ts |
| hq_template_preflights | tenant_id, template_version_id, status, text_override | 指している版と実行中の配布の整合を確認。text_overrideを画像の参照として解釈する経路があればその書き込みを登録し、未分類で通さない | hq-templates/distribution.ts、packages/db/src/hq-templates.ts |
| hq_template_owned_r2_keys | tenant_id, object_key, state, run_id | 共有原本の鍵が残っていれば保護。現行の店向けコピー用namespaceは独立コピーとして分類。staged/cleanup_pendingの配布は使用中として保留 | hq-templates/runtime-r2.ts、packages/db/src/hq-templates.ts |
| forms | id, fields, layout, on_submit_message_type, on_submit_message_content, og_image_url | form_accounts→line_accounts.tenant_idで絞る。統括のフォーム定義・複製元として使われる内容を確認する。回答データは読まない | hq-templates/form.ts・runtime-r2.tsのform plan、packages/dbのフォーム保存経路 |
| form_versions | form_id, fields, layout, on_submit_message_type, on_submit_message_content, og_image_url | 上記formの全版。フォームの版保存経路をコード検査へ含める | packages/db/src/forms/versions.ts |
| workflow_steps | scope_id, process_kind, subject_id, status, input_json, result_json | scope_id='tenant:<tenant>'、banner_generation/banner_quotaと統括テンプレートに関わる処理だけ。実行中や未知の結果は保護。自分の完了生成のimageId等は所有記録 | banner-jobs.ts、packages/db/src/workflow-steps.ts |
| R2の統括テンプレート定義 | key, etag、JSON本文、定義として読むcustomMetadata | hq-templates/<tenant>/の、コード検査で定義保存先と分類した領域。追加・削除・更新も最終manifest比較で検出 | hq-templates/authoring-media.ts・runtime-r2.ts、hq-media.ts・stream helper等のput/copy経路を調査・分類 |

所属を引くために、hq_templates（tenant_id/current_version_id）、banner_projects（tenant_id）、form_accounts（form_id/line_account_id）、line_accounts（id/tenant_id）もjoinする。この4表の全列・全行を文字列検索しない。

hq_media_trash・予約・削除ジョブ・通知は保持条件/進捗の台帳であり、使用先の本文としては検索しない。media_file_scans・audit_events・operation_auditは検査/監査として保持し、画像を使う側の参照には数えない。店のtemplates・messages_log・公開の送信履歴は走査しない。店へ渡す既存経路は新しいmedia/の実体とIDを作るため、原本を直接参照する経路とは分類を分け、コード検査と動作試験でその変換を守る。

**保存経路の分類**：表の各欄のうち、現在はprivate原本を受け付けない経路（hq-templatesの素材namespace等）は、除外する理由と拒否する試験を持たせる。単に「見つからなかった」として除外せず、コード検査で書き込み先を確定する。フォームの版の書き込みはpackages/db/src/forms/versions.ts:82にあり、その保存関数も検査へ接続する。

## 3. 漏れをコード側で検知する最小の見張り

`apps/worker/scripts/hq-media-writer-guard.ts` はTypeScript Compiler APIでINSERT/UPDATEとSQL planを解析し、保存先の **表と列の組の集合** だけを `hq-media-writers.json` と比較する。関数名、関数本文、callback、helperの配置、ソースの指紋、読み取りSQLは比較しない。参照計画16表の参照列と新しい参照らしい列、hq_media系の台帳、private/hq-mediaの鍵、HqMediaRow/HqMediaItem/HqMediaLibraryItem、hqMediaId/hq_media_id、hqm-、getHqMedia/listHqMedia/serializeHqMediaを扱う関数の書き込み先を対象にする。店の一般列・監査/検査の記録などは対象外と理由を明示する。

未知の保存先の表/列が増減した場合、非公開原本の動的な保存先/列が解決できない場合は試験を落とす。静的な配列へpushするUPDATE列候補は集合として読む。SQLの値や条件だけを変更しても一覧は変わらない。JSON定義をR2 putの本文へ渡す経路は、保存先一覧を更新しても拒否する。binary bytes/bodyは付随metadataと区別する。computed/bound putとJSON.stringifyのローカル変数も確認する。

これは任意のJSの全データフローの証明ではない。新しいhelperを使う際は保存先を解析できるSQL planで明示する。静的な対象表/列の試験だけを動作の証拠とせず、HQ登録・生成・配布・テンプレート/フォームの動作試験と、正本の参照により実際に削除が止まる試験を併用する。無関係なmigration/表/列や、店・フォーム・file-scan・feature-enforcementの一般の変更では一覧を更新させない。

**本文URLの境界（R1/S1/S2）**：統括配信・予約・統括ひな形は保存前に認証付き見本URLを公開コピーへ変換し、公開台帳と本文を同じbatchで確定する。店側のLINE保存入口は許可リストのHTTP検査で拒否し、共通parse/buildも拒否する。原本が公開されたら、このpurgeの対象から恒久的に外れる。入口一覧と見張りは `docs/hq-media-message-publication.md` と `scripts/line-message-ingress.test.ts`。エラー報告/問い合わせ/チャットをLINE本文と混同しない。本線の#575（T1）を取り込み、認証済みstaffの `/api/*` を原則として上限付きで確認する方式を維持する。署名付き通知・問い合わせ/チャット・エラー報告・独自上限のアップロード等は理由付き除外で維持し、統括配信/統括テンプレートの保存は公開URLへの変換を通す。それ以外の保存と将来の入口は見本URLを422で拒否し、parse/buildの送信直前の拒否も残す。816の削除中保護・公開履歴による保持・専用cronの予算/OFF判定は、このHTTP確認とは独立して維持する。

## 4. 限定した再確認とtransaction fence

- 816から約2300本の全表triggerとdirty台帳、生成script、reference-schema.jsonの全スキーマ比較と816再生成一致のCIを撤去した。将来の無関係な表/列から816を作り直さない。
- 参照の初期確認は16表の明示した列だけに絞り、最大4表ずつの小さなbatchとして途中の表番号を保存する。値をJSへ持ち出さず、各SQLはtenantで絞ったEXISTSを返す。破壊開始のbatchと最終確定batchの中で、同じ参照条件を全て評価し直す。dirtyの追記はしない。
- 大きな統括の定義/版を検索するSQLがD1の30秒に収まることはON前の条件。JSONの不正、読取不可、時間切れは未使用にせず保留する。途中の表番号を保存しても、最後の確認を飛ばさない。
- 同じ16表の明示した参照列に限り、INSERT/対象列UPDATEのtransaction fenceを32本置く。原本のID/鍵を参照する新しい書き込みは、削除中/開始済みmanualでは同じ書き込みtransactionで拒否する。全ての列/操作を見張らず、dirtyの行も増やさない。既存の原本/版/バナーに対する凍結も残す。
- fence名には対象表と参照列を含め、実行時はその限定したfenceの存在も確かめる。表と列があるだけで「fenceが適用済み」と解釈しない。無関係な追加列では名前は変わらない。参照列を本当に増やす将来の機能では、新しいmigrationで必要なfenceを追加し、適用済み816は変更しない。CIで816を再生成する仕組みはない。
- 完了済み生成のscalar FKは、COMMIT印がある同じbatch内でNULLにしてからバナーを削除する。R2後の失敗は通知し、3回でmanual。通常保留は1/3/10回目に知らせ10回でmanual。予算Proxy・リース・索引・完了行GC・P5・専用cron/既定OFFを維持する。
- 自分のCOMMIT印以外でfenceを迂回しない。fenceを故意に外して参照を増やした負の対照でも、最終batchの再確認が止めて通知へ残る。

## 5. R2は本体と独立コピーだけ

現在の正本のテンプレート/フォーム定義はhq_template_versions.definition_jsonとフォームのDB版である。調べたhq-templatesのputはauthoring-media.ts、runtime-r2.ts、hq-media.ts等の画像/動画本体・そのコピーであり、private原本を参照する定義だけをR2へ保存する実経路は確認されなかった。

司令塔の回答どおり、R2の定義の列挙/get/JSON解析/etag比較を削除した。新しい汎用lockも足さない。R2の本体/コピーの保存と読取の関数は§3の見張りへ含める。今後R2だけへ定義を書く実経路が見つかれば、その実装と採用を止めて報告する。

## 6. ON前の条件とQ2の測定

[Cloudflare D1公式制限](https://developers.cloudflare.com/d1/platform/limits/)（2026-11-30更新を12/18確認）はPaid1000/Free50 queries per invocation。db.batch()はstatement数とは別に1 call=1 queryで、個別SQLとbatch全体は30秒以内。この公式枠の半分以下を採用上限にしている。

専用cron `3-58/5 * * * *`、Paid400/Free20、R2操作の上限、`HQ_MEDIA_PURGE_ENABLED="false"` とD1_PLAN="free"は維持する。前の「Paid415queries」等の結果を新方式の性能の証拠には使わない。新方式の合成試験の回数と実D1の測定は区別する。

ON前に、対象統括の原本/版・バナー・定義/版・フォームが本番相当の量のときに、(a)1件が完了するまでの期間と起動数、(b)入力の増加件数と処理済み件数/日、保留の回数/滞留、(c)HQ定義・バナー等の保存のp50/p95/最大の遅れ、(d)最終batchのSQL/全体時間とD1/R2回数、(e)書き込み競合/失敗と保留の再試行を測る。既存の保持期限処理への影響も確認する。

全表dirtyの増加件数・全統括の送信履歴へのtrigger負荷の測定は、今回dirtyを撤去するため不要になる。代わりに残す限定的なfence/凍結triggerの負荷を測る。期間中ずっと保存が続いても消してよい対象を処理しきれるか、最終確認が時間切れで永久に保留にならないかを確認し、別系統レビューと司令塔の採用判断が済むまでONにしない。

## 7. 3点の決定と後日の別件

- private側の未確定予約は下記§8の回収に追加した。保存失敗時に実体なしをheadで確認できた予約行だけを解放する既存のabandonHqMediaは維持する。店のmedia/の残存コピーはP5どおり台帳/実体を保持し統括容量から除外する。
- **既知の残り：公開コピーの保留予約**。`hq-media-published/` に実体があり `PURGE_DEFERRED` となった予約は、この完全削除でも回収しない。原本ごとの固定公開キーを再利用するため最大1件分で、入力を修正して保存に成功した時は同じ実体を公開台帳へ移して予約を解放する。成功するまで容量に数え続け、不要な公開コピーの回収は後日の別件とする。
- 配布はA。正しい独立コピー（新しいID/鍵・所属・初版とreadonlyの確認）は原本の使用中に数えず、店のコピーとreadonlyの印を残す。ID/鍵が欠ける/不正、原本と同じID/鍵、コピーの所属や初版/readonlyが確認できない行は原本を保護する。
- R2だけの定義保存は実在する経路として示された指摘ではなかった。DBの正本だけを照合し、R2だけの定義を追加しないことを関数の見張りで守る。etag比較や汎用lockは追加しない。

この3点の未決定は解消した。残るのは別系統レビューと、ON前の実D1の期間・増え方・保存の遅れ・最終SQLの時間の測定。店の30日ゴミ箱/90日旧版の自動掃除と、公開済みコピーと公開コピー予約残骸の完全削除は後日の別件のまま。

## 8. privateの未確定予約の回収（2026-12-21）

原因はmaintenanceの発見対象に予約がなく、実行側も予約を一律保留していたこと。816の既存reservationジョブを利用し、新しいmigrationは作らない。

- 対象は予約のtenantと一致する `private/hq-media/<tenant>/` のみ。通常の未確定予約と `PURGE_DEFERRED` を対象とする。不正な鍵・期限不明・公開コピー・店のコピーは回収しない。
- 期限から24時間以上経過した予約を発見し、さらにジョブ作成から24時間待つ。通常予約は作成/延長から24時間有効なので、最短でも作成/延長の48時間後、初回発見がその時なら72時間後となる。旧来の1970年期限の保留にも、初回発見後24時間を保証する。新しいretainの保留は1970年固定にせず、現在時刻から24時間の期限を付ける。
- 有効期限内の保存を進行中として保護する。削除開始の同一batchと最終batchで期限・tenant・鍵・確定済み原本/旧版/公開台帳の不存在・既存の限定参照を再確認する。期限切れの古い保存処理は予約guardで確定できない。
- 再予約が先なら期限が延長され、未着手ジョブがcanceledとなる。削除開始が先なら既存のreserveHqMediaの条件で延長を拒否し、816のキー参照fenceで原本の確定も拒否する。R2着手後はmanualを含めて保護を継続する。R2実体を削除した後、同じ確定batchで予約行を削除し、既存の容量viewのreserved_bytesを戻す。R2失敗では行と容量を保つ。
- 専用cron、既定OFFのHQ_MEDIA_PURGE_ENABLED、1起動1ジョブ、D1 Free20/Paid400、R2 Free10/Paid100、走査と削除の再開位置、リース、失敗通知、3回失敗でmanualの上限を共用する。発見時のnext_attempt_atを24時間後にし、待機中の無用な失敗回数増加を防ぐ。新しい待機ジョブを発見した回も、実行可能な既存ジョブへ枠を渡す。
- 回帰試験は修正前に5件失敗することを確認。旧試験の「永久に対象外」を新しい「発見直後は消さない」に更新し、確定済み/進行中/別組織/公開キーの保護は残す。新しい試験で容量回復、再実行、延長が先と削除が先の双方を確認する。さらに発見後24時間の判定と次回実行時刻の設定を片方ずつ外すと、それぞれ専用試験が失敗することを確認する。

有効化・配備・DB適用は今回行わない。§6の実量測定と司令塔の採用判断を継続して必須とする。
