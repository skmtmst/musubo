> 文書：崩れの見張り｜区分：今の説明｜最終確認：2026-12-13（日本時間）

# 崩れの見張り

`layout-defects.mjs <baseUrl> [out.json]` は1024・1152・1440・1920の実画面を測ります。開けない画面、予期しない転送、画面のエラー、文字の切れ・重なり、箱のはみ出し、入力エラーの理由不足は失敗します。`layout-overflow.mjs` は横送り・右端越え・省略時の全文確認・24px より細くつぶれた表の列・切れた警告と失敗の文を同じ4幅で調べます。

固定の枚数・px・色・文言・旧ノードの一致や、画面ごとの許可表は使いません。`--compare-url` は同じ検出器・画面幅・経路（クエリを含む）で統合先を測ります。`presentation-audit.mjs` も同じ比較器を使います。

合格するのは従来の完全一致、または次の条件をすべて満たす指摘だけです。

- 画面＋幅＋規則＋測っている対象の意味から作った鍵が、本線・変更後それぞれで一意である。
- 見出し操作列は見出しの全文、表の切れた名前は省略前の全文、箱は既存の `data-testid` またはアクセシブル名（役割とタグを含む）で識別する。生成IDやDOMの道筋を新しい鍵にしない。
- 検出した指摘だけでなく、描画されている正常な同名要素も含めて重複を確かめる。切り抜きは切り抜く側も識別する。窓自身を包む `role="presentation"` は一意な窓の名前に結び付ける。
- 下表の全項目が有限の非負数で、同じ項目だけを持ち、一つも悪化していない。説明など計測以外の内容も一致する。

| 規則 | 「悪くなっていない」の定義 |
|---|---|
| `shadow-clip` / `scroll-window-clip` | `left`・`right`・`top`・`bottom` の各切れ量が同じか小さい |
| `boxclip` | `excess`（下端のはみ出し量）が同じか小さい |
| `card-control-overflow` | `left`・`right` の各はみ出し量が同じか小さい |
| `heading-primary-count` / `heading-secondary-count` | `count`（見出しの操作数）が同じか少ない |
| `table-unused-space` | `spare`（文字が切れているのに他の列へ配れる未使用幅）が同じか小さい |
| 定義のない規則 | 従来の対象・計測値・その他の情報の完全一致のみ |

従来の完全一致を先に照合するため、同名の行が複数あっても対象・計測値が同じなら既存のままです。新しい鍵を使う比較では、新規、悪化、別の対象、重複する鍵は失敗します。鍵が作れない場合や鍵を保存していない古いJSONでは、従来の完全一致だけを使い、移動や計測値の変更は推測で通しません。同じ種類の未一致の対は要確認にまとめ、本線側を添えて失敗にします。比較先を測れない場合も失敗です。比較なしの単独検査はすべての崩れを失敗にします。`V8_GUARD_NEW_ONLY=0` は全件失敗へ戻します。

検出閾値と許可範囲は変更していません。許可表・基準ファイル・temporary-allowances は接続せず、`--record-allow` は引き続き拒否します。空白量だけの合否は `blank-gap.mjs` の診断へ切り離しています。

比較器の試験は `pnpm exec vitest run scripts/visual-qa/finding-comparison.test.ts`、DOMからの識別は `browser-host.mjs --test finding-identity.test.mjs` で確認します。後者は `layout-defects.test.mjs` からも実行されます。

`browser-host.mjs --test --test-concurrency=1 layout-defects.test.mjs layout-overflow.test.mjs owner-rules.test.mjs pendec2-rules.test.mjs b244-rules.test.mjs` で検出器の正常・故障・復旧を確認できます（このフォルダからの相対名）。`--fixtures <JSON>` は名前→HTMLの故障対照、`--fixture <HTML>` は単体の対照です。故障時はCLIも終了1になります。

操作の遮断・選択状態・必須/任意・入力理由・未保存の入力保持の試験は継続します。実画面を使う試験は、先に同じ作業場所の本番形式ビルドと見本API・静的配信を準備してください。CIの必須ジョブへの接続変更はG02が担当します。

印＋文字（＋右の文字・ボタン）の行は `row-centering-browser.mjs` が測ります。印・見える文字・ボタンの上下の真ん中が 1px を超えてずれると失敗です（共通の行 `components/shared/icon-row.tsx` と、横並びの手書きの行の両方）。故障対照は `owner-rules.test.mjs` にあります。
