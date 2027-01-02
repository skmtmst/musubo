import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { restaurantOpenBudget } from "./scripts/liff-open-budget.js";

// Worker LIFFは入口でLINEのSDKを1回だけ取得する。共用の認証・実行モジュールで
// npm版を読み直さず、既に使っているSDKを参照する。独立したLIFFビルドは従来のまま。
function embeddedLiffSdk(): Plugin {
  const adapter = fileURLToPath(new URL('../liff/src/lib/liff-embedded-sdk.ts', import.meta.url));
  return {
    name: 'embedded-liff-sdk',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === '@line/liff' && /\/liff\/src\/lib\/liff-(?:auth|runtime)\.ts$/.test(importer ?? '')) return adapter;
    },
  };
}

// 飲食店の初期画面に共通して必要な部品だけまとめる。小さいファイルごとに
// Workerと通信する回数を減らす。フォーム・メニュー等の画面は遅延読み込みのまま。
function liffClientChunk(id: string): string | undefined {
  if (/\/liff\/src\/lib\/(?:user-message|api|liff-auth|liff-runtime|liff-embedded-sdk)\.ts$/.test(id)) return 'liff-booking-ui';
  // どの画面も使う小さい決まり（記録・二重送信の鍵・都道府県・日本時間・円）は一つにまとめる。Reactを使わない回答フォームも読むので、画面の部品とは分ける。
  if (/\/packages\/shared\/dist\/(?:client-logger|form-submit-idempotency|prefectures|jst-datetime|yen)\.js$/.test(id)) return 'shared-basics';
  // 席予約の最初の画面と、後から読む確認・予約の一覧の両方で使う物は一つにまとめる（後から読む側が最初の画面の本体を指さない）。
  if (/\/liff\/src\/(?:lib\/(?:seat-reserve|allergy-choice|deferred-load)\.ts|components\/deferred-sheet\.tsx)$/.test(id) || /\/packages\/shared\/dist\/(?:phone|restaurant-reservation-form|restaurant-reservation-allergies|restaurant-customer-booking)\.js$/.test(id)) return 'seat-shared';
  if (/\/liff\/src\/components\/(?:ui\/(?:FieldError|field-error|card|badge|bottom-bar|confirm-dialog|privacy-note|liff-header|status-view|segmented-control|Stepper|action-group|Button|button(?:\/index)?|icon|spinner)|forms\/controls|loading-view|load-error-view|liff-look-scope|menu-choice-card)(?:\.module\.css|\.tsx)$/.test(id)) return 'liff-booking-ui';
}

// 共通パッケージの管理画面向けの表（機能・権限・メニュー・料金・統括の差し込みなど）は、一番上の行で表を組み立てるため、
// 使わない画面にも残る。お客さまの画面では使わないので、使う所が無ければ読み込まない。
const adminOnlySharedTables = /\/packages\/shared\/dist\/(?:staff-permissions|feature-catalog|menu-catalog|restaurant-guide-menu|analytics-report-reasons|musubo-condition|musubo-pricing|hq-common-interpolations)\.js$/;

// React + Tailwind は salon-booking ページ (?page=salon-book) でのみ使う。
// main.ts から動的 import するので React チャンクは別ファイルに分離され、
// 既存の form / Google Calendar booking 利用者には load されない。
export default defineConfig({
  plugins: [cloudflare(), react(), tailwindcss(), embeddedLiffSdk(), restaurantOpenBudget()],
  environments: { client: { build: { rollupOptions: { treeshake: { moduleSideEffects: (id) => !adminOnlySharedTables.test(id) }, output: { manualChunks: liffClientChunk, onlyExplicitManualChunks: true } } } } },
});
