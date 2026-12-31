import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../build.mjs";
import { DEFAULT_MUSUBO_PRICE_SCHEDULE, friendAllowanceForLineCount, musuboPrice } from "../../../packages/shared/src/musubo-pricing.ts";
import config from "../site.config.mjs";
import { jobs, kinds, videos } from "../src/content.mjs";
import {
  escapeHtml,
  isHttpsOrigin,
  publicationIssues,
} from "../src/shared.mjs";

const dir = await mkdtemp(join(tmpdir(), "musubo-site-test-"));
const preview = await build({ output: join(dir, "preview") });
const page = (route, output = preview.output) =>
  readFile(join(output, route, "index.html"), "utf8");

test("6ページに日本語の題・主領域・登録とログインの入口を出す", async () => {
  assert.deepEqual(preview.paths, [
    "/",
    "/terms/",
    "/privacy/",
    "/legal/",
    "/contact/",
    "/mihon/",
  ]);
  for (const route of preview.paths) {
    const html = await page(route);
    assert.match(html, /<html lang="ja">/);
    assert.equal([...html.matchAll(/<h1[ >]/g)].length, 1, route);
    assert.match(html, /<title>[^<]+musubo|<title>musubo/);
    assert.match(html, /<main id="main">/);
    assert.match(html, /<meta name="description" content="[^"]+">/);
    assert.ok(html.includes(`${config.stagingAppOrigin}/register`));
    assert.ok(html.includes(`${config.stagingAppOrigin}/login`));
  }
});

test("生成した全ページの内部リンク・画像・ページ内リンクに行き止まりを作らない", async () => {
  for (const route of preview.paths) {
    const html = await page(route);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, new Set(ids).size, `${route}: duplicate IDs`);
    for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (link.startsWith("https://")) {
        assert.ok(
          link.startsWith(config.stagingAppOrigin),
          `Unexpected network destination: ${link}`,
        );
        continue;
      }
      const target = new URL(link, `https://preview.invalid${route}`);
      const file = join(preview.output, target.pathname);
      const info = await stat(file);
      if (target.hash) {
        const targetHtml = await readFile(
          info.isDirectory() ? join(file, "index.html") : file,
          "utf8",
        );
        assert.ok(
          targetHtml.includes(`id="${target.hash.slice(1)}"`),
          `${route}: ${link}`,
        );
      }
    }
  }
});

test("確認用サイトを検索対象にせず、未承認の本番出力を拒む", async () => {
  for (const route of preview.paths) {
    const html = await page(route);
    assert.match(html, /確認用サイト/);
    assert.match(html, /name="robots" content="noindex,nofollow"/);
    assert.doesNotMatch(html, /rel="canonical"/);
  }
  assert.match(
    await readFile(join(preview.output, ".htaccess"), "utf8"),
    /X-Robots-Tag "noindex, nofollow"/,
  );
  assert.match(
    await readFile(join(preview.output, "robots.txt"), "utf8"),
    /Disallow: \//,
  );
  await assert.rejects(
    build({
      production: true,
      settings: { ...config, legal: { ...config.legal, approved: false } },
      output: join(dir, "blocked"),
    }),
    /正式公開を停止/,
  );
  await assert.rejects(stat(join(dir, "blocked")), { code: "ENOENT" });
});

test("確認用の住所を本番と分け、本番側の別経路を拒む", async () => {
  assert.equal(config.previewOrigin, "https://stg.musubo.jp");
  assert.equal(config.origin, "https://musubo.jp");
  const htaccess = await readFile(join(preview.output, ".htaccess"), "utf8");
  assert.ok(htaccess.includes("!^stg\\.musubo\\.jp(?::80|:443)?$ [NC]"));
  assert.ok(htaccess.includes("RewriteRule ^ - [F,L]"));
  assert.ok(
    htaccess.includes(
      "RewriteRule ^ https://stg.musubo.jp%{REQUEST_URI} [R=301,L]",
    ),
  );
  for (const previewOrigin of [
    config.origin,
    "http://stg.musubo.jp",
    "https://stg.musubo.jp/path",
    "",
  ]) {
    await assert.rejects(
      build({
        settings: { ...config, previewOrigin },
        output: join(dir, "invalid-host"),
      }),
      /本番と異なるHTTPS/,
    );
  }
});

test("会社情報は設定から出し、決まっていない料金を作らない", async () => {
  const commerce = await page("/legal/");
  for (const field of [
    "name",
    "representative",
    "address",
    "phone",
    "supportHours",
  ])
    assert.ok(commerce.includes(escapeHtml(config.operator[field])), field);
  assert.match(commerce, /<a href="\/contact\/">お問い合わせフォーム<\/a>/);
  assert.doesNotMatch(commerce, /電話番号を取得中|公式LINE窓口/);
  assert.doesNotMatch(commerce, /mailto:|href="tel:|9,800|29,800|59,800/);
  assert.match(await page("/terms/"), /正式な契約条件ではありません/);
  assert.match(await page("/privacy/"), /AI画像生成では/);
});

test("公開前に商取引・法律上の必須条件をすべて確かめる", () => {
  assert.deepEqual(publicationIssues(config), []);
  const cases = {
    本番登録: { productionAppOrigin: "" },
    電話番号: { operator: { ...config.operator, phone: "" } },
    受付時間: { operator: { ...config.operator, supportHours: "" } },
    税込料金: { commercial: { ...config.commercial, prices: "" } },
    支払時期: { commercial: { ...config.commercial, paymentTiming: "" } },
    解約: { commercial: { ...config.commercial, cancellation: "" } },
    返金: { commercial: { ...config.commercial, refunds: "" } },
    承認: { legal: { ...config.legal, approved: false } },
    施行日: { legal: { ...config.legal, effectiveDate: "2026-9-13" } },
    保存: { legal: { ...config.legal, retention: "" } },
    国外: { legal: { ...config.legal, overseasProcessing: "" } },
  };
  for (const [term, patch] of Object.entries(cases)) {
    const issues = publicationIssues({ ...config, ...patch });
    assert.ok(
      issues.some((issue) => issue.includes(term)),
      `missing gate: ${term}`,
    );
  }
});

test("危険なURL・認証情報付きURLを拒む", () => {
  for (const url of [
    "",
    "http://example.com",
    "https://u:p@example.com",
    "https://example.com/register",
    "javascript:alert(1)",
  ])
    assert.equal(isHttpsOrigin(url), false);
  assert.equal(isHttpsOrigin("https://example.com"), true);
});

test("設定に含まれるHTMLを実行せず文字として出す", async () => {
  const settings = structuredClone(config);
  settings.operator.name = '<script>alert("x")</script>';
  const escaped = await build({ settings, output: join(dir, "escaped") });
  const html = await page("/legal/", escaped.output);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.equal(escapeHtml("&<>\"'"), "&amp;&lt;&gt;&quot;&#39;");
});

test("承認済みの設定で本番用URLを出し、草案を残さない", async () => {
  // Synthetic fixture ONLY. It is never written back to site.config.mjs or deployed.
  const settings = structuredClone(config);
  settings.productionAppOrigin = "https://app.example.com";
  Object.assign(settings.operator, {
    phone: "テスト値",
    supportHours: "テスト受付時間",
  });
  Object.assign(settings.commercial, {
    prices: "テスト料金",
    paymentTiming: "テスト支払時期",
    cancellation: "テスト解約条件",
    refunds: "テスト返金条件",
  });
  Object.assign(settings.legal, {
    approved: true,
    effectiveDate: "2026-09-13",
    retention: "テスト保存方針",
    overseasProcessing: "テスト取扱い方針",
  });
  assert.deepEqual(publicationIssues(settings), []);
  const production = await build({
    production: true,
    settings,
    output: join(dir, "production-fixture"),
  });
  for (const route of production.paths) {
    const html = await page(route, production.output);
    assert.doesNotMatch(
      html,
      /確認用サイト|草案|正式公開前に確定|窓口の準備中|文面作成日/,
    );
    assert.ok(!html.includes(settings.stagingAppOrigin));
    assert.match(html, /content="index,follow"/);
    assert.ok(html.includes(`href="${settings.origin}${route}"`));
  }
  assert.match(
    await readFile(join(production.output, "sitemap.xml"), "utf8"),
    /https:\/\/musubo.jp\/legal\//,
  );
  assert.doesNotMatch(
    await readFile(join(production.output, ".htaccess"), "utf8"),
    /stg\\\.musubo|HTTP_HOST/,
  );
  settings.productionAppOrigin = settings.stagingAppOrigin;
  assert.ok(
    publicationIssues(settings).some((issue) => issue.includes("本番登録")),
  );
});

test("情報収集・追跡・外部スクリプトを静的サイトへ持ち込まない", async () => {
  const js = await readFile(
    new URL("../public/assets/site.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(
    js,
    /fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document.cookie|eval\(/,
  );
  for (const route of preview.paths) {
    const html = await page(route);
    assert.doesNotMatch(
      html,
      route === "/contact/" ? /<iframe\b|<script[^>]+src="https?:|<link[^>]+href="https?:[^>]+stylesheet/ : /<form\b|<iframe\b|<script[^>]+src="https?:|<link[^>]+href="https?:[^>]+stylesheet/,
    );
  }
  const htaccess = await readFile(join(preview.output, ".htaccess"), "utf8");
  assert.match(htaccess, /Options -Indexes/);
  assert.match(htaccess, /connect-src 'none'/);
  assert.doesNotMatch(htaccess, /cloudflare|stg-api/);
  // 外と通信できるのは、お問い合わせのページだけ。送り先は、その環境の API の1つだけ。
  const contact = await readFile(join(preview.output, "contact", ".htaccess"), "utf8");
  assert.match(contact, /connect-src https:\/\/stg-api\.musubo\.jp;/);
  assert.match(contact, /script-src 'self' https:\/\/challenges\.cloudflare\.com;/);
  assert.match(contact, /frame-ancestors 'none'/);
  assert.ok((await page("/contact/")).includes(`data-api="${config.stagingApiOrigin}"`));
  assert.match(htaccess, /frame-ancestors 'none'/);
});

test("トップは3Dなしでも読め、よくある質問・お知らせ・動きを減らす指定を保つ", async () => {
  const html = await page("/");
  // 文はHTMLに入っている。3Dやスクリプトが動かない端末でも、見出しと説明が読める。
  assert.match(html, /<h1>結ぶたび、<br>また会える。<\/h1>/);
  assert.match(html, /「おかえりなさい」に。/);
  assert.match(html, /届ける。知る。話す。<br>また、つながる。/);
  // FAQ is native <details>, so it works without JavaScript.
  const { faqData, newsData } = await import("../src/content.mjs");
  assert.ok(faqData.length >= 5);
  assert.equal([...html.matchAll(/<details class="faq-item">/g)].length, faqData.length);
  assert.match(html, /<section class="blk" id="faq"/);
  // ニュースは content.mjs の newsData から出す。
  assert.ok(newsData.length >= 1);
  assert.equal([...html.matchAll(/<a class="news-row" href="#news-\d+"[^>]*><time datetime="\d{4}-\d{2}-\d{2}">/g)].length, newsData.length);
  // 行を押すと中身が開く。中身はHTMLに入っているので、スクリプトなしでも読める。
  assert.equal([...html.matchAll(/<article class="news-full" id="news-\d+"/g)].length, newsData.length);
  for (const n of newsData) for (const p of n.body) assert.ok(html.includes(escapeHtml(p)), n.title);
  assert.match(html, /<dialog id="news-dialog" aria-labelledby="nd-title">/);
  assert.match(html, /<section class="blk" id="news"/);
  const css = await readFile(
    new URL("../public/assets/home3d/home3d.css", import.meta.url),
    "utf8",
  );
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /focus-visible/);
  assert.match(css, /\[hidden\]/);
  const entry = await readFile(new URL("../home3d/entry.js", import.meta.url), "utf8");
  assert.match(entry, /prefers-reduced-motion: reduce/);
  const siteCss = await readFile(new URL("../public/assets/site.css", import.meta.url), "utf8");
  assert.match(siteCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(siteCss, /focus-visible/);
  assert.match(siteCss, /\[hidden\]/);
});

test("配布物に公開用の静的出力以外のソースと設定を含めない", async () => {
  const files = await readdir(preview.output);
  assert.deepEqual(files.sort(), [
    ".htaccess",
    "404.html",
    "assets",
    "contact",
    "index.html",
    "legal",
    "mihon",
    "privacy",
    "robots.txt",
    "sitemap.xml",
    "terms",
  ]);
});

test("保存期間の案内を削除処理と同じ日数にする", async () => {
  // 案内文の日数は packages/shared/src/data-retention.json が唯一の出どころ。
  // Workerの削除処理も同じファイルを読むので、ここが一致していれば案内と運用がずれない。
  const spec = JSON.parse(
    await readFile(
      new URL("../../../packages/shared/src/data-retention.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(config.legal.retentionDays, spec.dataRetentionDays);
  assert.match(config.legal.retention, new RegExp(`${spec.dataRetentionDays}日`));
  // 保存期間を書いているのは利用規約とプライバシーポリシーの2ページ。
  for (const route of ["terms", "privacy"]) {
    const html = await page(route);
    assert.match(html, new RegExp(`${spec.dataRetentionDays}日`));
  }
});

test("厳しい配信制限で消えるインライン指定と外部フォントを入れない", async () => {
  const css = await readFile(join(preview.output, "assets", "site.css"), "utf8");
  for (const route of preview.paths) {
    const html = await page(route);
    assert.doesNotMatch(html, /\sstyle="/, `${route}: style attribute is blocked by style-src 'self'`);
    assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/);
    // スクリプトは自分のサイトの物だけ。
    assert.doesNotMatch(html, /<script(?![^>]*(?:src="\/assets\/(?:site|nav|videos)\.js"|src="\/assets\/home3d\/home3d\.js"|src="\/assets\/contact\.js"|type="application\/(?:ld\+)?json"))[^>]*>/);
    for (const [, name] of html.matchAll(/class="[^"]*\b(s-[0-9a-f]{10})\b/g))
      assert.ok(css.includes(`.${name}{`), `${route}: missing generated rule ${name}`);
  }
  const js = await readFile(new URL("../public/assets/site.js", import.meta.url), "utf8");
  assert.doesNotMatch(js, /setAttribute\(\s*["']style/);
  // トップの3Dの元ソースと、メニュー・動画のスクリプトも、情報を集めたり外へ送ったりしない。
  for (const file of ["home3d/entry.js", "home3d/app.js", "home3d/copy.js", "home3d/plain.js", "home3d/ink.js", "home3d/buddy.js", "home3d/acts.js", "home3d/signs.js", "home3d/team.js", "public/assets/nav.js", "public/assets/videos.js"]) {
    const src = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /setAttribute\(\s*["']style/, file);
    assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document\.cookie|eval\(|https?:\/\/(?!www\.w3\.org\/2000\/svg")/, file);
  }
});

test("トップのリンクを送った時の題は、大見出しの言葉にする", async () => {
  const html = await page("/");
  for (const name of ['property="og:title"', 'name="twitter:title"'])
    assert.ok(html.includes(`<meta ${name} content="musubo｜結ぶたび、また会える。">`));
  assert.match(html, /<title>お店とお客さまを結ぶLINE運用ツール \| musubo<\/title>/);
});

test("GoogleとInstagramへの投稿は内容を確かめて実行すると、プライバシーポリシーで案内する", async () => {
  const html = await page("/privacy/");
  assert.match(html, /GoogleとInstagramへ同時に投稿/);
  assert.match(html, /あなたが内容を確かめて実行したときだけ/);
  assert.match(html, /自動で送ることはありません/);
});

test("正式公開の題・説明・共有画像・アイコン・構造化データと404をそろえる", async () => {
  const production = await build({ production: true, output: join(dir, "production-meta") });
  for (const route of production.paths) {
    const html = await page(route, production.output);
    const title = html.match(/<title>([^<]+)<\/title>/)[1];
    assert.match(title, / \| musubo$/, `${route}: title is "内容 | サイト名"`);
    const description = html.match(/<meta name="description" content="([^"]+)">/)[1];
    assert.ok(description.length >= 140 && description.length <= 300, `${route}: description ${description.length}字`);
    const url = `${config.origin}${route}`;
    assert.ok(html.includes(`<link rel="canonical" href="${url}">`));
    assert.ok(html.includes(`<meta property="og:url" content="${url}">`));
    assert.ok(html.includes(`<meta property="og:image" content="${config.origin}/assets/og.png">`));
    assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
    assert.match(html, /rel="apple-touch-icon"/);
    assert.match(html, /rel="manifest" href="\/assets\/site\.webmanifest"/);
    assert.match(html, /<meta name="theme-color" content="#143e34">/);
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    const types = ld["@graph"].map((node) => node["@type"]);
    assert.ok(types.includes("Organization") && types.includes("WebSite"));
    assert.equal(types.includes("BreadcrumbList"), route !== "/");
    assert.match(html, new RegExp(`© \\d{4} ${config.operator.name}`));
  }
  const manifest = JSON.parse(await readFile(join(production.output, "assets", "site.webmanifest"), "utf8"));
  for (const icon of manifest.icons) await stat(join(production.output, icon.src));
  for (const file of ["og.png", "favicon-16.png", "favicon-32.png", "apple-touch-icon.png", "icon-512.png"])
    await stat(join(production.output, "assets", file));
  const htaccess = await readFile(join(production.output, ".htaccess"), "utf8");
  assert.match(htaccess, /RewriteCond %\{HTTPS\} !on\nRewriteRule \^ https:\/\/musubo\.jp%\{REQUEST_URI\} \[R=301,L\]/);
  assert.match(htaccess, /ErrorDocument 404 \/404\.html/);
  const notFound = await readFile(join(production.output, "404.html"), "utf8");
  assert.match(notFound, /content="noindex,nofollow"/);
  assert.match(notFound, /<h1>ページが見つかりません<\/h1>/);
  assert.match(notFound, /href="\/"/);
  assert.doesNotMatch(await readFile(join(production.output, "sitemap.xml"), "utf8"), /404/);
});

test("トップの料金を、特定商取引法に基づく表記とお申し込みの計算にそろえる", async () => {
  const html = await page("/");
  const section = html.match(/<section class="blk price" id="price"[\s\S]*?<\/section>/)[0];
  const yen = (value) => `${value.toLocaleString("ja-JP")}円`;
  const plan = DEFAULT_MUSUBO_PRICE_SCHEDULE;
  const shown = [...section.matchAll(/[\d,]+円/g)].map((m) => m[0]);
  const three = musuboPrice({ lineCount: 3, friendCountExcludingBlocked: 0, interval: "month" }).monthlyTotalYen;
  assert.deepEqual(new Set(shown), new Set([
    "0円",
    yen(plan.firstLineYen),
    yen(plan.secondToFifthLineYen),
    yen(plan.secondToFifthLineYen * 2),
    yen(plan.sixthToTenthLineYen),
    yen(plan.headquartersYen),
    yen(plan.extraFriendBlockYen),
    yen(three),
  ]));
  const friends = `${friendAllowanceForLineCount(1, plan).toLocaleString("ja-JP")}人`;
  assert.ok(section.includes(`友だち${friends}まで`));
  // 表記のページの文にも、同じ金額がある（2個の合計と3店舗の合計は計算した値なので除く）。
  for (const value of [plan.firstLineYen, plan.secondToFifthLineYen, plan.sixthToTenthLineYen, plan.headquartersYen, plan.extraFriendBlockYen])
    assert.ok(config.commercial.prices.includes(yen(value)), yen(value));
  assert.ok(config.commercial.prices.includes(`1個：${friends}`));
});

test("全ページの頭に、同じメニューと、押して開ける案内を出す", async () => {
  for (const route of preview.paths) {
    const html = await page(route);
    const header = html.match(/<header[\s\S]*?<\/header>/)[0];
    for (const title of ["業種で選ぶ", "できること", "料金", "よくある質問", "ニュース", "相談する", "ログイン"])
      assert.equal(header.split(`>${title}<`).length - 1, 2, `${route}: ${title} はパソコンとスマートフォンの両方に1つずつ`);
    for (const [, id] of header.matchAll(/aria-controls="([^"]+)"/g)) assert.ok(header.includes(`id="${id}"`), `${route}: ${id}`);
    // スクリプトが動かない端末でも開けるように、スマートフォンのメニューは details で作る。
    assert.match(header, /<details class="hsp"><summary aria-label="メニュー">/);
    assert.equal(header.includes('href="/#price"'), route !== "/", route);
  }
});

test("準備中の業種を、いま選べるように見せない", async () => {
  const html = await page("/");
  const buttons = [...html.matchAll(/<button type="button" data-go="[\d.]+" aria-pressed="false"><b>([^<]+)<\/b><small>([^<]+)<\/small>/g)];
  assert.deepEqual(
    buttons.map(([, name, note]) => [name, note]),
    kinds.map((kind) => [kind.name, kind.ready ? "いま選べます" : "準備中"]),
  );
  assert.deepEqual(kinds.filter((kind) => kind.ready).map((kind) => kind.name), ["飲食店"]);
});

test("動画のページは、置いてある動画と再生前の絵だけを、押す前に読みこまずに出す", async () => {
  const html = await page("/mihon/");
  const tags = [...html.matchAll(/<video [^>]+>/g)].map((m) => m[0]);
  assert.equal(tags.length, videos.length);
  for (const tag of tags) {
    for (const [, path] of tag.matchAll(/(?:src|poster)="([^"]+)"/g)) assert.ok((await stat(join(preview.output, path))).size > 1000, path);
    assert.match(tag, /preload="none"/);
    assert.match(tag, /controls/);
  }
  // いま選べない業種の動画には、準備中と添える。
  const heads = [...html.matchAll(/<h2>([^<]+)(<small>準備中<\/small>)?<\/h2><video/g)];
  const open = heads.filter((m) => !m[2]).map((m) => m[1]);
  assert.equal(heads.length, videos.length);
  assert.deepEqual(open, ["標準", ...kinds.filter((kind) => kind.ready).map((kind) => kind.name)]);
  assert.ok(html.includes(`いま選べるのは、${open.join("・")}です。`));
  const files = (await readdir(join(preview.output, "mihon"))).sort();
  assert.deepEqual(files, ["index.html", ...videos.flatMap(({ file }) => [`${file}.jpg`, `${file}.mp4`])].sort());
});

test("1つずつ入れかわる段も、全部の文と行き先がHTMLに入っている", async () => {
  const html = await page("/");
  const plain = (part) => part.replace(/<[^>]*>/g, "");
  const trio = html.match(/<section class="copy trio"[\s\S]*?<\/section>/)[0];
  const troubles = [...trio.matchAll(/<span><b>([\s\S]*?)<\/b><small>([^<]+)<\/small><\/span>/g)];
  assert.deepEqual(troubles.map((m) => plain(m[1])), ["配信は、三回で止まった。", "返信は、いつも閉店のあと。", "あの常連さんの名前が、出てこない。"]);
  assert.equal(new Set(troubles.map((m) => m[2])).size, 3);
  assert.equal(trio.match(/<p class="tri" aria-hidden="true">(.*?)<\/p>/)[1], "<i></i>".repeat(troubles.length));
  const items = [...html.matchAll(/<section class="copy duo"[\s\S]*?<\/section>/g)].flatMap(([section]) =>
    [...section.matchAll(/<li id="go-[\d.]+" tabindex="-1"><b><button type="button" data-go="([\d.]+)">([^<]+)<\/button><\/b><span>(.*?)<\/span><small>([^<]+)<\/small><\/li>/g)]);
  assert.deepEqual(items.map((m) => [m[2], Number(m[1])]), jobs.map((job) => [job.name, job.at]));
  for (const item of items) assert.ok(plain(item[3]).endsWith("。"), item[2]);
});
