# トップページの3D（home3d）

`public/assets/home3d/home3d.js` の元になるソースです。配布物（dist）には入りません。

- `entry.js`：入口。見出しを1文字ずつに分け、動きを減らす設定の端末では3Dを止めます
- `app.js`：3Dの場面（three.js 0.160.0）
- `musubon.glb`：むすぼんの形のデータ（`home3d.js` の中に埋め込みます）

## 作り直し方

サイトの配信制限（CSP）は `script-src 'self'`・`connect-src 'none'` です。外の配信元や fetch は使えないので、three.js とむすぼんのデータを1本のファイルにまとめます。

```
cd sites/musubo/home3d
npm install --no-save esbuild three@0.160.0
npx esbuild entry.js --bundle --format=esm --minify --loader:.glb=binary --target=es2020 --legal-comments=none --outfile=../public/assets/home3d/home3d.js
sed -i 's/[ \t]*$//' ../public/assets/home3d/home3d.js   # 行末の空白が残ると、PRの検査（git diff --check）が不合格になる
```

three.js は MIT ライセンスです（Copyright © 2010-2024 three.js authors）。
