> 用途：統括メディア完全削除の設計変更案（司令塔のQ1〜Q3判断への回答）。要件の正本ではない。確認日：2026-12-18（日本時間）。
> **設計案・確認待ち。ここに書いた変更は未実装。実装内容はf55a266fe1のまま、既定OFFを維持する。**

# 統括の非公開メディアの完全削除：対象を限定する案

## 1. 今回の決定と境界

API確定版58f53bf5a0と815は変更しない。purge枝へはdc049149baで取り込み済み。816は未適用のため、この枝の実装時にだけ整理する。後で適用された816を再生成・変更する仕組みは作らない。今回の設計書の更新ではSQL・Worker・CIを変更しない。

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
| hq_media_deliveries | hq_media_id, media_id, line_account_id | hq_mediaのtenantで絞る。独立コピーのID/鍵を確認し、原本を直接使う記録なら保護。独立コピーの受領票の扱いは§7で確認。店の実体・コピー行は消さない | hq-media-delivery.ts・hq-media-library.ts、813の配布trigger |
| banner_images | id, tenant_id, media_id, generation_id, parent_image_id, deleted_at | 有効な共有原本は保護。別原本の派生がparent_image_idで対象バナーを参照する場合も保護。自分と同じ原本の削除対象群だけは所有記録として扱う | packages/db/src/banner-generation.ts、banner-jobs.ts、hq-media-upload.ts、hq-banners.tsの複製 |
| banner_generations | tenant_id, id, status, reference_image_id, reference_images | 待機・生成中の参照は保護。完了済みscalar FKは同じ確定batchでNULLへ。JSONの参照・壊れたJSONは保護 | packages/db/src/banner-generation.ts、hq-banners.ts、banner-jobs.ts |
| banner_image_deliveries | banner_image_id, line_account_id, media_id | banner_imagesのtenantで絞り、店コピーへの独立した配布受領票か、原本に依存する記録かを確認。扱いは§7で確認。店コピーのIDを原本と取り違えない | hq-media-delivery.ts、packages/db/src/banner-generation.ts |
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

**実装前の照合事項**：表の各欄のうち、現在はprivate原本を受け付けない経路（hq-templatesの素材namespace等）は、除外する理由と拒否する試験を持たせる。単に「見つからなかった」として除外せず、実装時のコード検査で書き込み先を確定する。フォームの版の書き込みはpackages/db/src/forms/versions.ts:82にあり、その保存関数も検査へ接続する。

## 3. 漏れをコード側で検知する試験

型付きの参照計画（仮称hq-media-reference-plan.ts）に、表/列、tenantのjoin、所有行の除外条件、SQLの最終確認、書き込み先の分類、R2定義prefixを一緒に定義する。**現在のbootstrap全表・全列と一致させる台帳にはしない。**

TypeScript Compiler APIで製品のapps/worker/src・packages/db/srcを解析する。試験やfixtureは対象外。固定のファイル名を全文字列比較する試験、rgの結果だけで漏れなしとする試験にはしない。

1. 入口を自動で発見する。HQ media/banner/templateのHTTP登録、対応するcron/Workflow、private接頭辞の生成/検証、hq_mediaや非店mediaを読むSQL、HqMediaRow等の契約型の利用を種にする。新しいファイル・import alias・ラッパー・ルートにも追随する。
2. TypeCheckerのsymbolを使い、import/re-export・呼び出すhelper・callback・SQL planの生成をたどる。呼び出し先の保存処理は保守的に全て拾い、高度な値レベルの汚染解析だけに依存しない。取得した参照を使う関数の呼び出し元も逆向きにたどり、SQLで読んだ参照元の表に書く別の関数も保存先索引から拾う。入口から届くINSERT/UPDATE/UPSERT、D1 prepare/batch、`{sql,bindings}`、R2 put/copyとcustomMetadata、JSON.stringifyを抽出する。`.bind`の引数、SQL planのbindings、オブジェクトの引き渡し先を含む保存経路を照合する。HTTPから受けるHQ定義JSONも種に含め、リテラルのprivate鍵が無いだけで無関係にしない。
3. 書き込みを「参照」「原本の所有/予約」「新しい独立コピーへの変換」「参照ではない運用値」に分類する。参照は表・列と最終読取条件、独立コピーは新しいID/鍵へ変換する関数と試験、その他は型/namespace/保存値からの根拠を要求する。未登録の書き込み先・列・R2定義先を検知したら試験を落とす。
4. 動的SQLの対象表・列、generic helperの行オブジェクト、R2 key式を有限の候補へ解決できない場合は「解析できたこと」にせず試験を落とす。`any`/文字列連結/別helperへ逃がしても未登録を通さない。コメントでの一括ignoreや全表許可は付けない。解決の難しい実経路が残れば、その点を報告して実装を止める。
5. 813/815の既存の関連triggerによるhq_media・配布/読み取り専用台帳への書き込みも、コードからの派生先として明示する。ただし全migrationを再生成する検査にはしない。新しい無関係なCREATE TABLEやADD COLUMNには計画の更新を求めない。関連する書き込みを増やす場合にだけ、参照計画とwriter fenceの追加を同じ変更で求める。
6. 負の対照で、別ファイルへ移した新しいSQL書き込み先、既存表の新しい参照列、generic `{sql,bindings}`、R2本文/metadataの新しい定義先、別名import/helper経由、解析不能な動的SQLを足すと失敗し、戻すと成功することを確かめる。単に表/列を足すだけの無関係な817相当のfixtureでは成功し、816のファイルのbytesが変わらないことも確かめる。

静的解析だけで任意のJavaScriptの全データフローを証明できるとは扱わない。対応した構文・保存経路を明示して、未知を失敗にする。実際のHQ upload/generate/duplicate/publish/deliver/template/form保存を合成のD1/R2で通し、privateのID・鍵を識別できるmarkerを入れたときのSQL/R2の保存先が計画内であることも確認する。静的検査と動作試験の両方で漏れを検知する。

## 4. 全表trigger・dirtyをやめる実装案

- 816から約2300本の生成triggerを取り除く。生成scriptと、reference-schema.jsonのbootstrap一致/816再生成一致のCI手順を撤去する。適用済みmigrationの再生成や、DB全体の表数に依存する比較は残さない。
- **dirty台帳も生成triggerも使わない案を推奨する。** 初期確認は上記の表・列だけをtenantで絞り、必要なら25行ずつ続きの位置を保存する。破壊開始のbatchと最終確定batchでは、同じ明示された列に対するEXISTSをSQLで再確認する。走査した後の書き込みを「読んでいない」と取りこぼさない。
- 確定SQLは表ごとの小さなstatementへ分け、同じdb.batchに入れる。JSONの解析失敗、D1の30秒制限、読取不可、解析不能な定義は保留する。表が増えたからといって文字列を全列へ展開しない。大きな統括でこの最終確認が30秒以内に収まることはON前の測定条件とする。収まらなければ、この案のままONにせず報告する。
- 参照を作るwriterは、対象原本の存在・同じ統括・deleting/manual開始済みでないことを、書き込みと同じD1 batchの共通fenceで確認する。新しい書き込み先もコード検査でこのfenceへの接続を要求する。店への独立コピーは、コピー確定時の原本/所属検査を維持する。既存の原本/版/バナーに限る凍結trigger・処理中索引は残すが、任意の新表へtriggerを付ける方式にはしない。
- 原本の保持条件、公開なし、共有参照、鍵の取り直し、N1のscalar FK解除、DB確定のロールバック試験、R2後の失敗の通知/3回でmanual、予算Proxy、リース、索引、完了行GC、P5の容量計算、専用cronと既定OFFは残す。

## 5. R2定義の再確認（Q3）

初期読取で定義のmanifest（keyとetag、本文が定義ならcontentType、定義として使うcustomMetadataのhash）を保存する。自統括の定義だけを対象とし、バイナリの画像/動画を全件getする方式にはしない。metadataだけの変更はbodyのetagが同じ可能性があるため、定義metadataのhashも比べる。

R2削除へ入る直前と、台帳を確定する直前に同じ定義prefixをlistし直し、keyの集合とetag/hashを比較する。既存keyのheadだけでは新しい定義を見落とすため、追加・削除も確認する。変化/列挙失敗/不明は未使用にせず、R2前なら保留、R2後ならP3の通知とmanual上限へ進む。予算に収まらなければ削除へ着手しない。

この再比較をR2とD1の原子的なtransactionの証明とはしない。認可された定義writerが新しいprivate参照を作る場合は、原本の存在/削除中検査を共通fenceへ接続する。DBに何も残さずR2だけへprivate参照を書き込める実経路がある場合は、単なるetag比較では並行操作のすり抜けを証明できないため、下の未決定へ報告する。

## 6. ON前の条件とQ2の測定

専用cron `3-58/5 * * * *`、Paid400/Free20、R2操作の上限、`HQ_MEDIA_PURGE_ENABLED="false"` とD1_PLAN="free"は維持する。本設計で実装し直すまで、前の「Paid415queries」等の結果を新方式の性能の証拠には使わない。

ON前に、対象統括の原本/版・バナー・定義/版・フォームが本番相当の量のときに、(a)1件が完了するまでの期間と起動数、(b)入力の増加件数と処理済み件数/日、保留の回数/滞留、(c)HQ定義・バナー等の保存のp50/p95/最大の遅れ、(d)最終batchのSQL/全体時間とD1/R2回数、(e)書き込み競合とR2再比較の再試行を測る。既存の保持期限処理への影響も確認する。

全表dirtyの増加件数・全統括の送信履歴へのtrigger負荷の測定は、今回dirtyを撤去するため不要になる。代わりに残す限定的なfence/凍結triggerの負荷を測る。期間中ずっと保存が続いても消してよい対象を処理しきれるか、最終確認が時間切れで永久に保留にならないかを確認し、別系統レビューと司令塔の採用判断が済むまでONにしない。

## 7. 未決定・確認が必要な点

- **保存途中の予約の実体**：新しい指示の「原本と旧版だけ」に合わせ、reservationジョブのR2完全削除は今回の対象から外す案。実体なしが確認できる予約行の解放とP5は維持する。private側に実体が残るPURGE_DEFERRED予約は容量に数えたままになる。以前の保存途中の掃除も残すかは未決定。おすすめは今回から外して別件とし、容量が戻らない残骸があることを明記する。
- **R2だけの定義writerの並行制御**：現在の主なputは画像/動画本体や独立コピーで、正本の定義はhq_template_versions.definition_jsonに保存している。R2だけのprivate参照writerが実在する場合、その入口を特定する必要がある。もし存在すれば、既存の配布のstaged/Workflow担当権で保護できるか、限定的な書込担当権を足すかを決めてから実装する。既存担当権を使えるならそれをおすすめとする。新しい汎用の全表見張りは作らない。

- **配布済みコピーの受領票**：A＝以前の承認済み方針どおり、店側の新しいID/鍵へ確定済みで原本に依存しないコピーは使用中には数えず、実体・コピー行・読み取り専用の印を保つ。B＝配布受領票が残る限り原本を保護する。今回は「配布の表も確認」とあるが、A/Bの意味は明示されていない。おすすめはA。Bでは配布済みの原本はほぼ容量を戻せなくなるため、勝手に切り替えない。どちらも読取計画には配布表を含める。

この3点を確認する前に、削除対象やR2並行制御を勝手に増やさない。本設計の表・列/コード検査の実装も、司令塔へ案を報告してから進める。
