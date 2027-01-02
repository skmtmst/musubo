// Public information only. Never put credentials or customer data in this file.
import { readFileSync } from "node:fs";

// 保存期間の日数は packages/shared/src/data-retention.json だけに書く。
// 実際に削除するWorkerの処理も同じファイルを読むので、案内文と運用の日数がずれない。
// このサイトはpnpmワークスペースの外にあるためTypeScriptを読み込めず、JSONを直接読む。
const DATA_RETENTION_DAYS = JSON.parse(
  readFileSync(new URL("../../packages/shared/src/data-retention.json", import.meta.url), "utf8"),
).dataRetentionDays;

export default {
  origin: "https://musubo.jp",
  previewOrigin: "https://stg.musubo.jp",
  // お問い合わせのフォームを送る先（apps/worker の WORKER_URL と同じ）。
  productionApiOrigin: "https://api.musubo.jp",
  stagingApiOrigin: "https://stg-api.musubo.jp",
  // 検証環境の管理画面の公開ドメイン（apps/worker/wrangler.staging.toml の ADMIN_PUBLIC_URL と同じ）。
  stagingAppOrigin: "https://stg-admin.musubo.jp",
  // Set only after the production /register AND /login pages have been verified.
  // Verified 2026-10-02: /register, /login and / all returned HTTP 200 with the
  // real sign-up and sign-in pages (not a fallback or error page).
  productionAppOrigin: "https://admin.musubo.jp",
  operator: {
    name: "Shed Products株式会社",
    representative: "代表取締役 山本 恭平",
    address: "東京都世田谷区上野毛４丁目２２番２号カヤカミノゲ１Ｆ",
    /** 電気通信事業の届出番号（2026-11-09 届出、2026-11-19 総務省の通知）。 */
    telecomFilingNumber: "A-08-24668",
    phone: "お問い合わせフォームからご請求いただいた場合、遅滞なく電話番号を開示します。",
    /** BOT対策（Cloudflare Turnstile）の公開してよい鍵（管理画面の登録ページと同じ部品）。空の間はフォームを送れない。秘密の鍵は Worker にだけ置く。 */
    turnstileSiteKey: "0x4AAAAAAEx6DL_Jxv5kxx5o",
    supportHours:
      "フォームは24時間受付。返信は平日10:00〜18:00（土日祝・年末年始を除く）。",
  },
  // 単価の正本は packages/shared/src/musubo-pricing.ts（DEFAULT_MUSUBO_PRICE_SCHEDULE）。
  // 無料期間は musubo-condition.ts（30日）。数字を変えるときは、ここも合わせる。
  commercial: {
    prices:
      "月額の料金は、つなぐLINE公式アカウントの数で決まります（すべて税込）。1個目：5,900円／2〜5個目：1個につき7,900円／6〜10個目：1個につき6,900円。LINE公式アカウントが2個以上のときは、統括の料金5,500円が加わります。追加の料金：友だちの数が基準（1個：3,000人、2〜5個：15,000人、6〜10個：50,000人。ブロックした人を除く）を超えたとき、1万人ごとに月1,100円。GoogleビジネスプロフィールとInstagramは、LINE1個につきそれぞれ1個まで料金に含み、2個目からは多いほうの数で1個につき月3,300円。年払いは、LINEの料金だけ10%引きになります。統括の料金と追加の料金は、年払いでも毎月ご請求します。LINE公式アカウント、Googleビジネスプロフィール、Instagramのいずれかが11個以上のときは、個別にお見積もりします。お申込み画面に表示される金額が、お客様の正式な料金です。",
    paymentTiming:
      "お支払いはクレジットカードのみです。最初のLINE公式アカウントをつないだ日から30日間は無料です。無料の間は、カードを登録しても請求されません。カードの登録だけで無料期間が始まることもありません。お申込みのときに料金とカードへの請求に同意いただき、無料期間が終わった翌日に、最初の料金を登録のカードへ自動でご請求します。無料期間が終わった後にカードを登録された場合は、登録の翌日に最初の料金をご請求します。その後は、月払いは毎月、年払いは毎年、自動でご請求します。無料期間のうちに利用を終了された場合、料金はかかりません。",
    cancellation:
      "契約は、利用を終了されるまで自動で更新します。終了のお手続きは、管理画面の「請求」からいつでもできます。次の更新日に終了するか、今すぐ終了するかを選べます。更新日に終了する場合は、その前日まで使えます。今すぐ終了する場合は、接続と配信がすぐに止まります。",
    refunds:
      "サービスの性質上、ご利用期間中の日割りでの返金は行いません。今すぐ終了された場合も、お支払い済みの料金は返金しません。当社の責めに帰すべき不具合によりご利用いただけなかった場合は、お問い合わせフォームからご連絡いただいたうえで個別に対応します。",
  },
  legal: {
    approved: true,
    effectiveDate: "2026-12-25",
    retentionDays: DATA_RETENTION_DAYS,
    retention: `解約または無料体験の終了から${DATA_RETENTION_DAYS}日間はお客様のデータを保存し、その後に削除します。${DATA_RETENTION_DAYS}日の間にご連絡いただければ、それより早い削除にも対応します。`,
    overseasProcessing:
      "サイトの配信は日本国内のサーバー（エックスサーバー）で行います。お問い合わせの受け付けとメールの送受信、データの保管（Cloudflare）、LINEの配信（LINEヤフー）、Googleビジネスプロフィールとの連携（Google）、Instagramへの投稿（Meta）、決済（Stripe）、文章の生成（OpenAI）では、各社の設備の所在地により日本国外で処理される場合があります。委託先の一覧はプライバシーポリシーに記載しています。",
  },
};
